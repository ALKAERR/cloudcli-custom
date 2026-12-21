import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  CircleDollarSign,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  SendHorizonal,
  ShieldAlert,
  ShieldCheck,
  Square,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import type { RemoteHost } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { StreamingMarkdown } from '@/modules/chat';
import {
  getRemoteAiWebSocketUrl,
  parseRemoteAiMessage,
  type RemoteAgentEvent,
  type RemoteAiIncomingMessage,
} from '@/modules/remote-hosts/utils/remoteAiSocket';

type RemoteAiPanelProps = {
  host: RemoteHost;
  onEdit: () => void;
  /** Switches the workspace back to the interactive SSH terminal. */
  onSwitchToTerminal: () => void;
  /** Opens the current remote working directory as a first-class sidebar project. */
  onOpenInProject?: (path: string) => void;
  /** Receives the refreshed host after a connection pins its key for the first time. */
  onHostRefreshed?: (host: RemoteHost) => void;
};

type Entry =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'assistant'; text: string }
  | {
      id: string;
      kind: 'tool';
      toolId: string;
      name: string;
      input: string;
      result?: { content: string; isError: boolean };
    }
  | { id: string; kind: 'diagnostic'; text: string }
  | { id: string; kind: 'notice'; tone: 'info' | 'error'; text: string };

type RunPhase = 'idle' | 'starting' | 'running' | 'stopping';
type SocketPhase = 'connecting' | 'open' | 'closed';

type RunSummary = {
  costUsd: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  isError: boolean;
};

let entrySequence = 0;
function nextEntryId(): string {
  entrySequence += 1;
  return `remote-ai-${Date.now().toString(36)}-${entrySequence}`;
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function appendNotice(entries: Entry[], text: string, tone: 'info' | 'error'): Entry[] {
  return [...entries, { id: nextEntryId(), kind: 'notice', tone, text }];
}

function appendAssistantText(entries: Entry[], text: string, replace: boolean): Entry[] {
  const last = entries[entries.length - 1];
  if (last && last.kind === 'assistant') {
    const nextText = replace ? text : last.text + text;
    return [...entries.slice(0, -1), { ...last, text: nextText }];
  }
  return [...entries, { id: nextEntryId(), kind: 'assistant', text }];
}

function attachToolResult(
  entries: Entry[],
  toolUseId: string,
  content: string,
  isError: boolean,
): Entry[] {
  let found = false;
  const next = entries.map((entry) => {
    if (entry.kind !== 'tool' || entry.toolId !== toolUseId) {
      return entry;
    }
    found = true;
    return { ...entry, result: { content, isError } };
  });
  return found ? next : entries;
}

function formatCost(costUsd: number): string {
  if (costUsd === 0) return '$0';
  const fixed = costUsd < 1 ? costUsd.toFixed(4) : costUsd.toFixed(2);
  return `$${fixed.replace(/0+$/, '').replace(/\.$/, '')}`;
}

/**
 * Chat surface for the Claude Code CLI installed on a saved SSH host.
 *
 * Each prompt opens a fresh SSH exec in the CLI's stream-json mode. The panel
 * keeps the remote session id, so follow-up prompts resume the same context
 * until the user starts a new chat.
 */
export default function RemoteAiPanel({
  host,
  onEdit,
  onSwitchToTerminal,
  onOpenInProject,
  onHostRefreshed,
}: RemoteAiPanelProps) {
  const { t } = useTranslation('sidebar');

  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState('');
  const [path, setPath] = useState('~');
  const [pathDraft, setPathDraft] = useState('~');
  const [allowCommands, setAllowCommands] = useState(true);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [remoteCwd, setRemoteCwd] = useState<string | null>(null);
  const [runPhase, setRunPhase] = useState<RunPhase>('idle');
  const [socketPhase, setSocketPhase] = useState<SocketPhase>('connecting');
  const [banner, setBanner] = useState<string | null>(null);
  const [runSummary, setRunSummary] = useState<RunSummary | null>(null);
  /** Incremented by the Reconnect button to rebuild the websocket. */
  const [reconnectKey, setReconnectKey] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const runHadAssistantRef = useRef(false);
  const runResultSeenRef = useRef(false);
  /** Set when New chat is pressed mid-run: output from that run is discarded. */
  const discardRunEventsRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const running = runPhase !== 'idle';

  const scrollTranscriptToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, []);

  /** Keeps the newest rows in view when a tool card is expanded or collapsed. */
  const handleDetailsToggle = useCallback(() => {
    if (!stickToBottomRef.current) return;
    requestAnimationFrame(scrollTranscriptToBottom);
  }, [scrollTranscriptToBottom]);


  const refreshHost = useCallback(() => {
    if (!onHostRefreshed) return;
    void (async () => {
      try {
        const data = await readApiJson<{ host: RemoteHost }>(await api.remoteHosts.get(host.host_id));
        onHostRefreshed(data.host);
      } catch {
        // The fingerprint footer is cosmetic; a run may still be in progress.
      }
    })();
  }, [host.host_id, onHostRefreshed]);

  const handleFrame = useCallback((frame: RemoteAiIncomingMessage) => {
    const requestId = typeof frame.requestId === 'string' ? frame.requestId : '';
    // Late frames from a previous request (for example after Stop) are ignored.
    if (requestId && requestId !== requestIdRef.current) {
      return;
    }

    if (
      discardRunEventsRef.current
      && frame.type !== 'remote_ai.done'
      && frame.type !== 'remote_ai.error'
    ) {
      return;
    }

    switch (frame.type) {
      case 'remote_ai.starting':
        setRunPhase('starting');
        return;

      case 'remote_ai.ready':
        setRunPhase('running');
        refreshHost();
        return;

      case 'remote_ai.stopping':
        setRunPhase('stopping');
        return;

      case 'remote_ai.event': {
        const event = frame.event as RemoteAgentEvent;
        if (event.kind === 'session') {
          if (event.sessionId) {
            sessionIdRef.current = event.sessionId;
            setSessionId(event.sessionId);
          }
          if (event.model) setModel(event.model);
          if (event.cwd) setRemoteCwd(event.cwd);
          return;
        }

        if (event.kind === 'assistant_text') {
          runHadAssistantRef.current = true;
          setEntries((current) => appendAssistantText(current, event.text, event.replace));
          return;
        }

        if (event.kind === 'tool_use') {
          setEntries((current) => [
            ...current,
            {
              id: nextEntryId(),
              kind: 'tool',
              toolId: event.id,
              name: event.name,
              input: event.input,
            },
          ]);
          return;
        }

        if (event.kind === 'tool_result') {
          setEntries((current) => attachToolResult(current, event.toolUseId, event.content, event.isError));
          return;
        }

        if (event.kind === 'result') {
          runResultSeenRef.current = true;
          setRunSummary({
            costUsd: event.costUsd,
            durationMs: event.durationMs,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            isError: event.isError,
          });
          if (event.sessionId) {
            sessionIdRef.current = event.sessionId;
            setSessionId(event.sessionId);
          }
          if (event.isError) {
            setEntries((current) => appendNotice(
              current,
              event.text || tRef.current('remoteHosts.aiRunFailed'),
              'error',
            ));
          }
          return;
        }

        if (event.kind === 'diagnostic') {
          setEntries((current) => [
            ...current,
            { id: nextEntryId(), kind: 'diagnostic', text: event.text },
          ]);
        }
        return;
      }

      case 'remote_ai.done': {
        const { exitCode, aborted } = frame;
        const wasDiscarded = discardRunEventsRef.current;
        discardRunEventsRef.current = false;
        setRunPhase('idle');
        requestIdRef.current = null;
        if (wasDiscarded) {
          return;
        }
        if (aborted) {
          setEntries((current) => appendNotice(current, tRef.current('remoteHosts.aiStopped'), 'info'));
        } else if (!runResultSeenRef.current && typeof exitCode === 'number' && exitCode !== 0) {
          setEntries((current) => appendNotice(
            current,
            tRef.current('remoteHosts.aiExitCode', { code: exitCode }),
            'error',
          ));
        }
        return;
      }

      case 'remote_ai.error': {
        const message = typeof frame.message === 'string' && frame.message
          ? frame.message
          : tRef.current('remoteHosts.aiRunFailed');
        discardRunEventsRef.current = false;
        setRunPhase('idle');
        requestIdRef.current = null;
        setBanner(message);
        setEntries((current) => appendNotice(current, message, 'error'));
        return;
      }

      default:
        return;
    }
  }, [refreshHost]);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const connect = () => {
      if (disposed) return;
      const url = getRemoteAiWebSocketUrl();
      if (!url) {
        setSocketPhase('closed');
        return;
      }

      setSocketPhase('connecting');
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        attempts = 0;
        setSocketPhase('open');
        setBanner(null);
      };

      ws.onmessage = (message) => {
        const frame = parseRemoteAiMessage(String(message.data));
        if (frame) handleFrame(frame);
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        if (disposed) return;
        const hadActiveRun = requestIdRef.current !== null;
        requestIdRef.current = null;
        discardRunEventsRef.current = false;
        setSocketPhase('closed');
        setRunPhase('idle');
        if (hadActiveRun) {
          setEntries((entriesNow) => appendNotice(
            entriesNow,
            tRef.current('remoteHosts.aiConnectionLost'),
            'error',
          ));
        }
        if (attempts < 4) {
          attempts += 1;
          reconnectTimer = window.setTimeout(connect, 700 * attempts);
        }
      };

      ws.onerror = () => {
        // onclose schedules the retry; showing the raw event would not help.
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          ws.send(JSON.stringify({ type: 'remote_ai.abort' }));
        } catch {
          // The socket may already be closing.
        }
        ws.close();
      }
    };
  }, [handleFrame, reconnectKey]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !stickToBottomRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [entries, runPhase]);

  const sendPrompt = useCallback(() => {
    const prompt = draft.trim();
    if (!prompt || running) return;

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setBanner(t('remoteHosts.aiNotConnected'));
      return;
    }

    const requestId = createRequestId();
    requestIdRef.current = requestId;
    runHadAssistantRef.current = false;
    runResultSeenRef.current = false;
    setBanner(null);
    setDraft('');
    setRunSummary(null);
    setEntries((current) => [...current, { id: nextEntryId(), kind: 'user', text: prompt }]);
    setRunPhase('starting');
    stickToBottomRef.current = true;

    ws.send(JSON.stringify({
      type: 'remote_ai.run',
      requestId,
      hostId: host.host_id,
      remotePath: path,
      prompt,
      resumeSessionId: sessionIdRef.current,
      bypassPermissions: allowCommands,
    }));
  }, [allowCommands, draft, host.host_id, path, running, t]);

  const stopRun = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'remote_ai.abort' }));
    setRunPhase('stopping');
  }, []);

  const startNewChat = useCallback(() => {
    if (running) {
      stopRun();
      discardRunEventsRef.current = true;
    }
    setEntries([]);
    setRunSummary(null);
    setSessionId(null);
    sessionIdRef.current = null;
    setRemoteCwd(null);
    setBanner(null);
    setDraft('');
    stickToBottomRef.current = true;
    composerRef.current?.focus();
  }, [running, stopRun]);

  const applyPath = useCallback(() => {
    setPath(pathDraft.trim() || '~');
  }, [pathDraft]);

  const statusLabel = socketPhase === 'closed'
    ? t('remoteHosts.aiOffline')
    : runPhase === 'stopping'
      ? t('remoteHosts.aiStopping')
      : runPhase === 'starting'
        ? t('remoteHosts.aiStarting')
        : runPhase === 'running'
          ? t('remoteHosts.aiWorking')
          : socketPhase === 'connecting'
            ? t('remoteHosts.aiConnecting')
            : t('remoteHosts.aiReady');

  const statusTone = socketPhase === 'closed'
    ? 'border-destructive/25 bg-destructive/10 text-destructive'
    : running
      ? 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300'
      : socketPhase === 'connecting'
        ? 'border-border/70 bg-muted/40 text-muted-foreground'
        : 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';

  const suggestions = [
    t('remoteHosts.aiSuggestion1'),
    t('remoteHosts.aiSuggestion2'),
    t('remoteHosts.aiSuggestion3'),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="border-b border-border/60 bg-gradient-to-b from-muted/25 to-transparent px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-[hsl(262_83%_62%)] text-primary-foreground shadow-md shadow-primary/25">
              <Bot className="h-5 w-5" />
              <span
                className={cn(
                  'absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card',
                  socketPhase === 'closed'
                    ? 'bg-rose-500'
                    : running
                      ? 'bg-amber-400'
                      : socketPhase === 'connecting'
                        ? 'bg-muted-foreground/40'
                        : 'bg-emerald-500',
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
                    statusTone,
                  )}
                >
                  {running ? <Loader2 className="h-3 w-3 animate-spin" /> : socketPhase === 'closed' ? <X className="h-3 w-3" /> : <SparkleDot />}
                  {statusLabel}
                </span>
              </div>
              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {host.username}@{host.hostname}:{host.port}
                {model ? <span className="text-muted-foreground/70"> · {model}</span> : null}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={startNewChat} disabled={entries.length === 0 && !running}>
              <Plus className="h-3.5 w-3.5" />
              {t('remoteHosts.aiNewChat')}
            </Button>
            {onOpenInProject && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenInProject(path)}
                title={t('remoteHosts.openAsProjectHint')}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t('remoteHosts.openAsProject')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onSwitchToTerminal} title={t('remoteHosts.terminalMode')}>
              <TerminalSquare className="h-3.5 w-3.5" />
              {t('remoteHosts.terminalMode')}
            </Button>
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

          <button
            type="button"
            onClick={() => setAllowCommands((current) => !current)}
            className={cn(
              'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition-colors',
              allowCommands
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200'
                : 'border-border/70 bg-muted/30 text-muted-foreground hover:bg-accent',
            )}
            title={allowCommands ? t('remoteHosts.aiAllowCommandsOn') : t('remoteHosts.aiAllowCommandsOff')}
            aria-pressed={allowCommands}
          >
            {allowCommands
              ? <ShieldAlert className="h-3.5 w-3.5" />
              : <ShieldCheck className="h-3.5 w-3.5" />}
            {t('remoteHosts.aiAllowCommands')}
          </button>
        </div>

        {allowCommands && (
          <p className="mt-2 flex items-center gap-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300/90">
            <ShieldAlert className="h-3 w-3 shrink-0" />
            {t('remoteHosts.aiAllowCommandsOn')}
          </p>
        )}
      </div>

      {banner && (
        <div className="mx-5 mt-3 flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded p-0.5 text-destructive/70 hover:bg-destructive/10 hover:text-destructive"
            aria-label={t('remoteHosts.close')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto bg-gradient-to-b from-background/60 to-background px-5 py-4"
      >
        {entries.length === 0 ? (
          <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center py-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-primary/[0.04] text-primary ring-1 ring-primary/10">
              <Bot className="h-7 w-7" />
            </div>
            <h3 className="mt-4 font-serif text-xl font-semibold tracking-[-0.02em] text-foreground">
              {t('remoteHosts.aiEmptyTitle', { host: host.name })}
            </h3>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted-foreground">
              {t('remoteHosts.aiEmptyDescription')}
            </p>
            <div className="mt-5 flex w-full flex-col gap-2">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => {
                    setDraft(suggestion);
                    composerRef.current?.focus();
                  }}
                  className="rounded-xl border border-border/70 bg-card/80 px-4 py-2.5 text-left text-sm text-foreground shadow-sm transition-colors hover:border-primary/30 hover:bg-accent"
                >
                  {suggestion}
                </button>
              ))}
            </div>
            <p className="mt-5 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
              <ShieldCheck className="h-3.5 w-3.5" />
              {t('remoteHosts.aiRequirement')}
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-3.5">
            {entries.map((entry, index) => {
              if (entry.kind === 'user') {
                return (
                  <div key={entry.id} className="flex justify-end">
                    <div className="user-bubble max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm leading-6 shadow-sm">
                      {entry.text}
                    </div>
                  </div>
                );
              }

              if (entry.kind === 'assistant') {
                const isLast = index === entries.length - 1;
                return (
                  <div key={entry.id} className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Bot className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1 rounded-2xl border border-border/50 bg-card/70 px-4 py-3 shadow-sm">
                      <StreamingMarkdown
                        content={entry.text}
                        isStreaming={running && isLast}
                        className="prose prose-sm prose-gray max-w-none font-serif dark:prose-invert"
                      />
                    </div>
                  </div>
                );
              }

              if (entry.kind === 'tool') {
                return (
                  <div
                    key={entry.id}
                    className={cn(
                      'ml-9 overflow-hidden rounded-xl border bg-card/70 text-xs shadow-sm',
                      entry.result?.isError
                        ? 'border-destructive/30'
                        : 'border-border/60',
                    )}
                  >
                    <div className="flex items-center gap-2 px-3 py-2">
                      <span
                        className={cn(
                          'flex h-6 w-6 shrink-0 items-center justify-center rounded-md',
                          entry.result?.isError
                            ? 'bg-destructive/10 text-destructive'
                            : 'bg-primary/10 text-primary',
                        )}
                      >
                        <Wrench className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{entry.name}</span>
                      {!entry.result ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {t('remoteHosts.aiToolRunning')}
                        </span>
                      ) : entry.result.isError ? (
                        <span className="text-[10px] font-bold uppercase tracking-wide text-destructive">
                          {t('remoteHosts.aiToolFailed')}
                        </span>
                      ) : (
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                          {t('remoteHosts.aiToolDone')}
                        </span>
                      )}
                    </div>

                    {entry.input && (
                      <details className="group border-t border-border/50 px-3 py-2" onToggle={handleDetailsToggle}>
                        <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">
                          <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                          {t('remoteHosts.aiToolInput')}
                        </summary>
                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-foreground/90">
                          {entry.input}
                        </pre>
                      </details>
                    )}

                    {entry.result && entry.result.content && (
                      <details className="group border-t border-border/50 px-3 py-2" open={entry.result.isError} onToggle={handleDetailsToggle}>
                        <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">
                          <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                          {t('remoteHosts.aiToolResult')}
                        </summary>
                        <pre
                          className={cn(
                            'mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg p-2.5 font-mono text-[11px] leading-relaxed',
                            entry.result.isError
                              ? 'bg-destructive/[0.06] text-destructive'
                              : 'bg-muted/40 text-foreground/90',
                          )}
                        >
                          {entry.result.content}
                        </pre>
                      </details>
                    )}
                  </div>
                );
              }

              if (entry.kind === 'diagnostic') {
                return (
                  <details
                    key={entry.id}
                    onToggle={handleDetailsToggle}
                    className="group ml-9 rounded-lg border border-border/50 bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground"
                  >
                    <summary className="flex cursor-pointer list-none items-center gap-1 font-medium hover:text-foreground">
                      <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                      {t('remoteHosts.aiDiagnostics')}
                    </summary>
                    <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono leading-relaxed">
                      {entry.text}
                    </pre>
                  </details>
                );
              }

              return (
                <div key={entry.id} className="flex justify-center">
                  <span
                    className={cn(
                      'inline-flex max-w-full items-start gap-1.5 rounded-full border px-3 py-1 text-[11px]',
                      entry.tone === 'error'
                        ? 'border-destructive/25 bg-destructive/[0.06] text-destructive'
                        : 'border-border/60 bg-muted/30 text-muted-foreground',
                    )}
                  >
                    {entry.tone === 'error' ? <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> : null}
                    <span className="min-w-0 truncate">{entry.text}</span>
                  </span>
                </div>
              );
            })}

            {running && (
              <div className="flex items-center gap-2 pl-9 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                {runPhase === 'stopping'
                  ? t('remoteHosts.aiStopping')
                  : runSummary
                    ? t('remoteHosts.aiFinishing')
                    : t('remoteHosts.aiThinking')}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="border-t border-border/60 bg-muted/10 px-4 pb-3 pt-3">
        {runSummary && (
          <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {runSummary.costUsd !== null && (
              <span className="inline-flex items-center gap-1">
                <CircleDollarSign className="h-3 w-3" />
                {formatCost(runSummary.costUsd)}
              </span>
            )}
            {runSummary.durationMs !== null && (
              <span>{t('remoteHosts.aiDuration', { seconds: (runSummary.durationMs / 1000).toFixed(1) })}</span>
            )}
            {runSummary.inputTokens !== null && runSummary.outputTokens !== null && (
              <span>{t('remoteHosts.aiTokens', { input: runSummary.inputTokens, output: runSummary.outputTokens })}</span>
            )}
            {sessionId && (
              <span className="max-w-[16rem] truncate font-mono text-muted-foreground/70" title={sessionId}>
                {t('remoteHosts.aiSession')}: {sessionId.length > 14 ? `${sessionId.slice(0, 14)}…` : sessionId}
              </span>
            )}
            {remoteCwd && <span className="truncate font-mono text-muted-foreground/70">{remoteCwd}</span>}
          </div>
        )}

        <div className="mx-auto max-w-3xl">
          <div className="composer-surface relative overflow-hidden rounded-2xl">
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  sendPrompt();
                }
              }}
              rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 90) || 2))}
              placeholder={t('remoteHosts.aiPromptPlaceholder')}
              className="chat-input-placeholder block max-h-[40vh] w-full resize-none bg-transparent px-4 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus:outline-none"
              spellCheck={false}
              disabled={socketPhase === 'closed'}
            />
            <div className="flex items-center justify-between gap-2 border-t border-border/40 px-3 py-2">
              <span className="truncate text-[11px] text-muted-foreground/80">
                {t('remoteHosts.aiWorkingDirectoryHint', { path })}
              </span>
              {running ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-xl"
                  onClick={stopRun}
                  disabled={runPhase === 'stopping'}
                >
                  <Square className="h-3 w-3 fill-current" />
                  {t('remoteHosts.aiStop')}
                </Button>
              ) : socketPhase === 'closed' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-xl"
                  onClick={() => setReconnectKey((current) => current + 1)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('remoteHosts.aiReconnect')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon"
                  className="h-8 w-8 shrink-0 rounded-xl shadow-[0_10px_22px_-10px_hsl(var(--primary)/0.7)] transition-transform active:scale-95"
                  onClick={sendPrompt}
                  disabled={!draft.trim() || socketPhase !== 'open'}
                  title={t('remoteHosts.aiSend')}
                  aria-label={t('remoteHosts.aiSend')}
                >
                  <SendHorizonal className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/15 px-4 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="truncate font-mono" title={host.host_fingerprint ?? undefined}>
            {host.host_fingerprint || t('remoteHosts.hostKeyUnpinned')}
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground/70">{t('remoteHosts.aiSessionHint')}</span>
      </div>
    </div>
  );
}

/** Small filled dot used in the status pill when the connection is ready. */
function SparkleDot() {
  return <span className="h-1.5 w-1.5 rounded-full bg-current" />;
}
