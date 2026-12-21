import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Skull,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import type { RemoteProcess, RemoteProcessSignal } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

type RemoteProcessesPanelProps = {
  hostId: string;
  hostName: string;
  /** Polls only while the containing tab or dialog is visible. */
  isActive: boolean;
  className?: string;
};

const SIGNALS: RemoteProcessSignal[] = ['TERM', 'KILL', 'INT', 'HUP', 'STOP', 'CONT'];
const POLL_INTERVAL_MS = 5_000;
/** The CLIs whose processes are the agents the sidebar's sessions control. */
const AGENT_PROCESS_PATTERN = /(^|[/\s])(claude|codex|cursor-agent|opencode)([\s/]|$)/i;

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

/** Returns true when a failed signal means the process already ended. */
function isGoneProcessError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such process|not found/i.test(message);
}

/**
 * Live process table for one saved SSH host, with validated signal delivery.
 * Used by the Remote Hosts dialog and by a remote project's Processes tab.
 */
export default function RemoteProcessesPanel({
  hostId,
  hostName,
  isActive,
  className,
}: RemoteProcessesPanelProps) {
  const { t } = useTranslation('sidebar');
  const [processes, setProcesses] = useState<RemoteProcess[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [signal, setSignal] = useState<RemoteProcessSignal>('TERM');
  const [confirmingPid, setConfirmingPid] = useState<number | null>(null);
  const [busyPid, setBusyPid] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const requestInFlightRef = useRef(false);

  const loadProcesses = useCallback(async () => {
    if (requestInFlightRef.current) {
      return;
    }
    requestInFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const data = await readApiJson<{ processes: RemoteProcess[] }>(
        await api.remoteHosts.listProcesses(hostId),
      );
      setProcesses(Array.isArray(data.processes) ? data.processes : []);
      setLastUpdated(new Date());
    } catch (loadError) {
      setError(loadError instanceof Error
        ? loadError.message
        : t('remoteHosts.processes.loadFailed', { defaultValue: 'Could not read the remote process list.' }));
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  }, [hostId, t]);

  useEffect(() => {
    if (!isActive) {
      return;
    }
    void loadProcesses();
    const timer = window.setInterval(() => {
      void loadProcesses();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isActive, loadProcesses]);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => setNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const filteredProcesses = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return processes;
    }
    return processes.filter((process) => (
      String(process.pid).includes(needle)
      || process.user.toLowerCase().includes(needle)
      || process.command.toLowerCase().includes(needle)
    ));
  }, [processes, query]);

  const agentCount = useMemo(
    () => processes.filter((process) => AGENT_PROCESS_PATTERN.test(process.command)).length,
    [processes],
  );

  const sendSignal = async (process: RemoteProcess) => {
    setBusyPid(process.pid);
    setError(null);
    try {
      await readApiJson(await api.remoteHosts.signalProcess(hostId, process.pid, signal));
      setNotice(t('remoteHosts.processes.signalSent', {
        defaultValue: 'Sent {{signal}} to PID {{pid}}.',
        signal,
        pid: process.pid,
      }));
      setConfirmingPid(null);
      await loadProcesses();
    } catch (signalError) {
      if (isGoneProcessError(signalError)) {
        setConfirmingPid(null);
        await loadProcesses();
        return;
      }
      setError(signalError instanceof Error
        ? signalError.message
        : t('remoteHosts.processes.signalFailed', { defaultValue: 'Could not signal the process.' }));
    } finally {
      setBusyPid(null);
    }
  };

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Activity className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-foreground">
              {t('remoteHosts.processes.title', { defaultValue: 'Remote processes' })}
            </h3>
            <p className="truncate text-[11px] text-muted-foreground">
              {hostName}
              {' · '}
              {t('remoteHosts.processes.count', {
                defaultValue: '{{total}} processes, {{agents}} agents',
                total: processes.length,
                agents: agentCount,
              })}
              {lastUpdated ? ` · ${lastUpdated.toLocaleTimeString()}` : ''}
            </p>
          </div>
        </div>

        <div className="relative w-48 max-w-full">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('remoteHosts.processes.searchPlaceholder', { defaultValue: 'Filter PID, user, command' })}
            className="h-8 pl-8 text-xs"
          />
        </div>

        <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          {t('remoteHosts.processes.signal', { defaultValue: 'Signal' })}
          <select
            value={signal}
            onChange={(event) => setSignal(event.target.value as RemoteProcessSignal)}
            className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground"
          >
            {SIGNALS.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>

        <Button
          variant="outline"
          size="sm"
          className="h-8"
          onClick={() => void loadProcesses()}
          disabled={loading}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          {t('remoteHosts.processes.refresh', { defaultValue: 'Refresh' })}
        </Button>
      </div>

      {error && (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="rounded p-0.5 text-destructive/70 hover:bg-destructive/10"
            aria-label={t('remoteHosts.close')}
          >
            ×
          </button>
        </div>
      )}

      {notice && !error && (
        <div className="mx-4 mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
        {loading && processes.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('remoteHosts.processes.loading', { defaultValue: 'Reading the remote process table…' })}
          </div>
        ) : filteredProcesses.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted-foreground">
            {processes.length === 0
              ? t('remoteHosts.processes.empty', { defaultValue: 'No processes were returned.' })
              : t('remoteHosts.processes.noMatches', { defaultValue: 'No process matches this filter.' })}
          </div>
        ) : (
          <table className="w-full min-w-[720px] border-separate border-spacing-0 text-[11px]">
            <thead className="sticky top-0 z-10 bg-background/95 text-left text-[10px] uppercase tracking-[0.08em] text-muted-foreground backdrop-blur">
              <tr>
                <th className="px-2 py-1.5 font-semibold">PID</th>
                <th className="px-2 py-1.5 font-semibold">{t('remoteHosts.processes.user', { defaultValue: 'User' })}</th>
                <th className="px-2 py-1.5 font-semibold">{t('remoteHosts.processes.command', { defaultValue: 'Command' })}</th>
                <th className="px-2 py-1.5 text-right font-semibold">CPU</th>
                <th className="px-2 py-1.5 text-right font-semibold">MEM</th>
                <th className="px-2 py-1.5 font-semibold">STAT</th>
                <th className="px-2 py-1.5 font-semibold">{t('remoteHosts.processes.elapsed', { defaultValue: 'Elapsed' })}</th>
                <th className="px-2 py-1.5 text-right font-semibold">{t('remoteHosts.processes.action', { defaultValue: 'Action' })}</th>
              </tr>
            </thead>
            <tbody>
              {filteredProcesses.map((process) => {
                const isAgent = AGENT_PROCESS_PATTERN.test(process.command);
                const isConfirming = confirmingPid === process.pid;
                const isBusy = busyPid === process.pid;
                return (
                  <tr
                    key={process.pid}
                    className={cn(
                      'border-t border-border/40 transition-colors hover:bg-accent/40',
                      isConfirming && 'bg-destructive/[0.06]',
                    )}
                  >
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-foreground">{process.pid}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{process.user}</td>
                    <td className="max-w-[360px] px-2 py-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isAgent && (
                          <span className="inline-flex shrink-0 items-center rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary">
                            Agent
                          </span>
                        )}
                        <span className="truncate font-mono text-foreground/90" title={process.command}>
                          {process.command || '—'}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-muted-foreground">
                      {formatPercent(process.cpuPercent)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-muted-foreground">
                      {formatPercent(process.memoryPercent)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-muted-foreground">{process.stat}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-muted-foreground">{process.elapsed}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      {isConfirming ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void sendSignal(process)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1 rounded-md bg-destructive px-2 py-1 text-[10px] font-semibold text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                          >
                            {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldAlert className="h-3 w-3" />}
                            {signal}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingPid(null)}
                            disabled={isBusy}
                            className="rounded-md px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent"
                          >
                            {t('remoteHosts.cancel', { defaultValue: 'Cancel' })}
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmingPid(process.pid)}
                          className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:border-destructive/30 hover:bg-destructive/[0.06] hover:text-destructive"
                        >
                          <Skull className="h-3 w-3" />
                          {t('remoteHosts.processes.kill', { defaultValue: 'Signal' })}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
