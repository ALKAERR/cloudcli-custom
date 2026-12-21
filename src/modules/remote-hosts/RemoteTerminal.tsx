import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Loader2,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  TerminalSquare,
  Unplug,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import '@xterm/xterm/css/xterm.css';
import { api, readApiJson } from '@/shared/api';
import type { RemoteHost } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { useRemoteShellRuntime } from '@/modules/remote-hosts/hooks/useRemoteShellRuntime';
import { sendSocketMessage } from '@/modules/shell';

type RemoteTerminalProps = {
  host: RemoteHost;
  onEdit: () => void;
  /** Switches the workspace to the AI chat surface. */
  onSwitchToAi: () => void;
  /** Receives the refreshed host after a connection pins its key for the first time. */
  onHostRefreshed?: (host: RemoteHost) => void;
};

const CLI_SHORTCUTS = [
  { command: 'claude', label: 'Claude' },
  { command: 'codex', label: 'Codex' },
  { command: 'cursor-agent', label: 'Cursor' },
  { command: 'opencode', label: 'OpenCode' },
];

/** Live xterm view of one SSH host, with CLI launch shortcuts and a path picker. */
export default function RemoteTerminal({ host, onEdit, onSwitchToAi, onHostRefreshed }: RemoteTerminalProps) {
  const { t } = useTranslation('sidebar');
  const [path, setPath] = useState('~');
  const [pathDraft, setPathDraft] = useState('~');

  const {
    terminalContainerRef,
    wsRef,
    isConnected,
    isInitialized,
    isConnecting,
    connectToShell,
    disconnectFromShell,
  } = useRemoteShellRuntime({
    hostId: host.host_id,
    remotePath: path,
    autoConnect: true,
  });

  useEffect(() => {
    if (!isConnected) return;
    const timer = window.setTimeout(() => {
      terminalContainerRef.current?.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [isConnected, terminalContainerRef]);

  useEffect(() => {
    if (!isConnected || !onHostRefreshed) return;
    let cancelled = false;
    void (async () => {
      try {
        const data = await readApiJson<{ host: RemoteHost }>(await api.remoteHosts.get(host.host_id));
        if (!cancelled) onHostRefreshed(data.host);
      } catch {
        // A metadata refresh is cosmetic; the terminal itself is already live.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [host.host_id, isConnected, onHostRefreshed]);

  const applyPath = useCallback(() => {
    const nextPath = pathDraft.trim() || '~';
    if (nextPath === path) {
      connectToShell({ forceRestart: true });
      return;
    }
    setPath(nextPath);
  }, [connectToShell, path, pathDraft]);

  const runShortcut = useCallback((command: string) => {
    sendSocketMessage(wsRef.current, { type: 'input', data: `${command}\r` });
    terminalContainerRef.current?.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();
  }, [terminalContainerRef, wsRef]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="border-b border-border/60 bg-gradient-to-b from-muted/25 to-transparent px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-[hsl(262_83%_62%)] text-primary-foreground shadow-md shadow-primary/25">
              <TerminalSquare className="h-5 w-5" />
              <span
                className={cn(
                  'absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card',
                  isConnected ? 'bg-emerald-500' : isConnecting ? 'bg-amber-400' : 'bg-muted-foreground/40',
                )}
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate font-serif text-lg font-semibold tracking-[-0.02em] text-foreground">
                  {host.name}
                </h3>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em]',
                    isConnected
                      ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : isConnecting
                        ? 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-border/70 bg-muted/40 text-muted-foreground',
                  )}
                >
                  {isConnected ? <Wifi className="h-3 w-3" /> : isConnecting ? <Loader2 className="h-3 w-3 animate-spin" /> : <WifiOff className="h-3 w-3" />}
                  {isConnected ? t('remoteHosts.connected') : isConnecting ? t('remoteHosts.connecting') : t('remoteHosts.disconnected')}
                </span>
              </div>
              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {host.username}@{host.hostname}:{host.port}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={onSwitchToAi}
              title={t('remoteHosts.aiSwitchHint')}
              className="border-primary/30 bg-primary/[0.06] text-primary hover:bg-primary/10 hover:text-primary"
            >
              <Bot className="h-3.5 w-3.5" />
              {t('remoteHosts.aiMode')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => connectToShell({ forceRestart: true })}
              disabled={!isInitialized || isConnecting}
              title={t('remoteHosts.restart')}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('remoteHosts.restart')}
            </Button>
            {isConnected ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => disconnectFromShell({ suppressAutoConnect: true })}
                title={t('remoteHosts.disconnect')}
              >
                <Unplug className="h-3.5 w-3.5" />
                {t('remoteHosts.disconnect')}
              </Button>
            ) : (
              <Button
                variant="default"
                size="sm"
                onClick={() => connectToShell()}
                disabled={!isInitialized || isConnecting}
              >
                <Play className="h-3.5 w-3.5" />
                {t('remoteHosts.connect')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onEdit} title={t('remoteHosts.editServer')}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="flex min-w-[240px] flex-1 items-center gap-2">
            <Input
              value={pathDraft}
              onChange={(event) => setPathDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyPath();
                }
              }}
              placeholder={t('remoteHosts.workingDirectoryPlaceholder')}
              className="h-8 font-mono text-xs"
              spellCheck={false}
              aria-label={t('remoteHosts.workingDirectory')}
            />
            <Button variant="outline" size="sm" className="h-8" onClick={applyPath}>
              {t('remoteHosts.applyPath')}
            </Button>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {CLI_SHORTCUTS.map((shortcut) => (
              <button
                key={shortcut.command}
                type="button"
                onClick={() => runShortcut(shortcut.command)}
                disabled={!isConnected}
                className="rounded-full border border-border/70 bg-card/80 px-2.5 py-1 text-[11px] font-semibold text-foreground transition-colors hover:border-primary/30 hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
              >
                {shortcut.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 bg-background p-2">
        <div ref={terminalContainerRef} className="h-full w-full focus:outline-none" style={{ outline: 'none' }} />

        {!isConnected && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/80 p-6 backdrop-blur-[2px]">
            <div className="max-w-sm rounded-2xl border border-border/60 bg-card/95 px-6 py-5 text-center shadow-2xl">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                {isConnecting ? <Loader2 className="h-5 w-5 animate-spin" /> : <WifiOff className="h-5 w-5" />}
              </div>
              <p className="mt-3 text-sm font-semibold text-foreground">
                {isConnecting ? t('remoteHosts.connectingTo', { host: host.name }) : t('remoteHosts.notConnected')}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {isConnecting ? t('remoteHosts.connectingHint') : t('remoteHosts.notConnectedHint')}
              </p>
              {!isConnecting && (
                <Button
                  size="sm"
                  className="mt-4"
                  onClick={() => connectToShell()}
                  disabled={!isInitialized}
                >
                  <Play className="h-3.5 w-3.5" />
                  {t('remoteHosts.reconnect')}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/15 px-4 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="truncate font-mono" title={host.host_fingerprint ?? undefined}>
            {host.host_fingerprint || t('remoteHosts.hostKeyUnpinned')}
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground/70">{t('remoteHosts.terminalHint')}</span>
      </div>
    </div>
  );
}
