import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  FolderOpen,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Server,
  ServerCog,
  Terminal,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import {
  REMOTE_HOSTS_CHANGED_EVENT,
  REMOTE_SESSIONS_SYNCED_EVENT,
  REMOTE_WORKSPACE_OPEN_EVENT,
} from '@/shared/constants';
import type { RemoteHost, RemoteSessionSyncResult } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import RemoteHostForm from '@/modules/remote-hosts/RemoteHostForm';
import RemoteAiPanel from '@/modules/remote-hosts/RemoteAiPanel';
import RemoteProcessesPanel from '@/modules/remote-hosts/RemoteProcessesPanel';
import RemoteTerminal from '@/modules/remote-hosts/RemoteTerminal';

type RemoteHostsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type ViewMode = 'terminal' | 'create' | 'edit';
type WorkspaceMode = 'terminal' | 'ai' | 'processes';
type OpenWorkspaceAction = 'project' | 'session' | null;

function hostMonogram(host: RemoteHost): string {
  return (host.name.trim()[0] || host.hostname.trim()[0] || '?').toUpperCase();
}

/**
 * Full Remote Hosts surface: saved server list on the left, an SSH terminal or
 * the host form on the right. All credentials stay inside the form's request
 * bodies; this component only receives host metadata.
 */
export default function RemoteHostsDialog({ open, onOpenChange }: RemoteHostsDialogProps) {
  const { t } = useTranslation('sidebar');
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>('terminal');
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('terminal');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openWorkspaceError, setOpenWorkspaceError] = useState<string | null>(null);
  const [openingWorkspace, setOpeningWorkspace] = useState<OpenWorkspaceAction>(null);
  const [syncingHostId, setSyncingHostId] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<RemoteSessionSyncResult | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  /** Hosts already scanned during this dialog session, so opening it does not rescan repeatedly. */
  const syncedHostsRef = useRef<Set<string>>(new Set());

  const loadHosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readApiJson<{ hosts: RemoteHost[] }>(await api.remoteHosts.list());
      setHosts(data.hosts);
      setSelectedHostId((current) => (
        current && data.hosts.some((host) => host.host_id === current)
          ? current
          : data.hosts[0]?.host_id ?? null
      ));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t('remoteHosts.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    setView('terminal');
    setWorkspaceMode('terminal');
    setOpenWorkspaceError(null);
    setOpeningWorkspace(null);
    setSyncNotice(null);
    setSyncError(null);
    syncedHostsRef.current.clear();
    void loadHosts();
  }, [loadHosts, open]);

  /**
   * Mirrors the host's existing Claude projects/sessions into the local DB.
   * Runs once per host when it is selected (and on save); the backend also
   * coalesces concurrent scans and applies a short cooldown.
   */
  const syncHost = useCallback(async (hostId: string, force = false) => {
    setSyncingHostId(hostId);
    setSyncError(null);
    try {
      const result = await readApiJson<RemoteSessionSyncResult>(
        await api.remoteHosts.sync(hostId, force),
      );
      setSyncNotice(result);
      window.dispatchEvent(new CustomEvent(REMOTE_SESSIONS_SYNCED_EVENT, { detail: result }));
    } catch (syncFailure) {
      setSyncError(syncFailure instanceof Error
        ? syncFailure.message
        : t('remoteHosts.syncFailed', { defaultValue: 'Could not sync remote sessions.' }));
    } finally {
      setSyncingHostId(null);
    }
  }, [t]);

  useEffect(() => {
    if (!open || view !== 'terminal' || !selectedHostId) {
      return;
    }
    if (syncedHostsRef.current.has(selectedHostId)) {
      return;
    }
    syncedHostsRef.current.add(selectedHostId);
    void syncHost(selectedHostId);
  }, [open, selectedHostId, syncHost, view]);

  const filteredHosts = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return hosts;
    return hosts.filter((host) => (
      host.name.toLowerCase().includes(query)
      || host.hostname.toLowerCase().includes(query)
      || host.username.toLowerCase().includes(query)
    ));
  }, [hosts, search]);

  const selectedHost = hosts.find((host) => host.host_id === selectedHostId) ?? null;

  function selectHost(hostId: string) {
    setSelectedHostId(hostId);
    setWorkspaceMode('terminal');
    setView('terminal');
    setSyncNotice(null);
    setSyncError(null);
  }

  function handleSaved(savedHost: RemoteHost) {
    setHosts((current) => {
      const exists = current.some((host) => host.host_id === savedHost.host_id);
      const next = exists
        ? current.map((host) => (host.host_id === savedHost.host_id ? savedHost : host))
        : [...current, savedHost];
      return next.sort((a, b) => a.name.localeCompare(b.name));
    });
    setSelectedHostId(savedHost.host_id);
    setWorkspaceMode('terminal');
    setView('terminal');
    window.dispatchEvent(new CustomEvent(REMOTE_HOSTS_CHANGED_EVENT));
    // A freshly saved host is connected next; import its existing sessions.
    syncedHostsRef.current.delete(savedHost.host_id);
    void syncHost(savedHost.host_id, true);
  }

  function handleDeleted(hostId: string) {
    setHosts((current) => {
      const next = current.filter((host) => host.host_id !== hostId);
      setSelectedHostId((selected) => (selected === hostId ? next[0]?.host_id ?? null : selected));
      return next;
    });
    setWorkspaceMode('terminal');
    setView('terminal');
    window.dispatchEvent(new CustomEvent(REMOTE_HOSTS_CHANGED_EVENT));
  }

  const handleHostUpdated = useCallback((updatedHost: RemoteHost) => {
    setHosts((current) => current.map((host) => (
      host.host_id === updatedHost.host_id ? updatedHost : host
    )));
  }, []);

  /**
   * Registers the selected remote directory as a first-class sidebar project
   * and hands navigation to the workspace, which owns project state. Starting
   * a session here is what puts the remote agent in the normal sidebar/session
   * list instead of only inside this dialog.
   */
  const openInWorkspace = useCallback(async (
    action: 'project' | 'session',
    path = '~',
  ) => {
    if (!selectedHost) {
      return;
    }

    setOpeningWorkspace(action);
    setOpenWorkspaceError(null);
    try {
      const resolved = await readApiJson<{ path: string }>(
        await api.remoteHosts.browse(selectedHost.host_id, path),
      );
      const detail = {
        hostId: selectedHost.host_id,
        remotePath: resolved.path,
        displayName: selectedHost.name,
        startSession: action === 'session',
      };
      onOpenChange(false);
      window.dispatchEvent(new CustomEvent(REMOTE_WORKSPACE_OPEN_EVENT, { detail }));
    } catch (browseError) {
      setOpenWorkspaceError(browseError instanceof Error
        ? browseError.message
        : t('remoteHosts.openWorkspaceFailed'));
    } finally {
      setOpeningWorkspace(null);
    }
  }, [onOpenChange, selectedHost, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(90vh,860px)] !w-[min(96vw,1180px)] !max-w-[1180px] flex-col overflow-hidden !rounded-2xl border-border/70 !bg-card p-0 shadow-2xl"
        aria-describedby={undefined}
      >
        <DialogTitle>{t('remoteHosts.title')}</DialogTitle>

        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border/60 bg-gradient-to-r from-primary/[0.06] via-transparent to-transparent px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-[hsl(262_83%_62%)] text-primary-foreground shadow-md shadow-primary/25">
              <ServerCog className="h-[18px] w-[18px]" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-serif text-lg font-semibold tracking-[-0.02em] text-foreground">
                {t('remoteHosts.title')}
              </h2>
              <p className="truncate text-xs text-muted-foreground">{t('remoteHosts.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label={t('remoteHosts.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <aside className="flex max-h-48 w-full shrink-0 flex-col border-b border-border/60 bg-muted/15 md:max-h-none md:w-72 md:border-b-0 md:border-r">
            <div className="flex items-center gap-2 px-3 pb-2 pt-3">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/70" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t('remoteHosts.searchPlaceholder')}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <Button
                size="icon"
                className="h-8 w-8 shrink-0 rounded-lg"
                onClick={() => setView('create')}
                title={t('remoteHosts.addServer')}
                aria-label={t('remoteHosts.addServer')}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('remoteHosts.loading')}
                </div>
              ) : error ? (
                <div className="mx-1 rounded-xl border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                  <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" onClick={() => void loadHosts()}>
                    {t('remoteHosts.retry')}
                  </Button>
                </div>
              ) : filteredHosts.length === 0 ? (
                <div className="px-3 py-6 text-center">
                  <Server className="mx-auto h-6 w-6 text-muted-foreground/50" />
                  <p className="mt-2 text-xs font-medium text-foreground">
                    {hosts.length === 0 ? t('remoteHosts.emptyListTitle') : t('remoteHosts.noMatches')}
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {hosts.length === 0 ? t('remoteHosts.emptyListDescription') : t('remoteHosts.noMatchesHint')}
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredHosts.map((host) => {
                    const isSelected = host.host_id === selectedHostId;
                    return (
                      <button
                        key={host.host_id}
                        type="button"
                        onClick={() => selectHost(host.host_id)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-all',
                          isSelected
                            ? 'bg-primary/[0.07] ring-1 ring-primary/15'
                            : 'hover:bg-accent/70',
                        )}
                      >
                        <span
                          className={cn(
                            'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold',
                            isSelected
                              ? 'bg-gradient-to-br from-primary to-[hsl(262_83%_62%)] text-primary-foreground shadow-sm shadow-primary/25'
                              : 'bg-muted text-muted-foreground',
                          )}
                        >
                          {hostMonogram(host)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-foreground">{host.name}</span>
                          <span className="block truncate font-mono text-[10.5px] text-muted-foreground">
                            {host.username}@{host.hostname}:{host.port}
                          </span>
                        </span>
                        <span className="shrink-0 text-muted-foreground/60" title={host.auth_type === 'key' ? t('remoteHosts.authKey') : t('remoteHosts.authPassword')}>
                          {host.auth_type === 'key' ? <KeyRound className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-auto border-t border-border/50 px-3 py-2 text-[10px] text-muted-foreground/70">
              {t('remoteHosts.serverCount', { count: hosts.length })}
            </div>
          </aside>

          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {view === 'terminal' && selectedHost && (
              <div className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-muted/10 px-3 py-2">
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('terminal')}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors',
                    workspaceMode === 'terminal'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-accent',
                  )}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  {t('remoteHosts.terminalMode')}
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('ai')}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors',
                    workspaceMode === 'ai'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-accent',
                  )}
                >
                  <Bot className="h-3.5 w-3.5" />
                  {t('remoteHosts.aiMode')}
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('processes')}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors',
                    workspaceMode === 'processes'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-accent',
                  )}
                >
                  <Activity className="h-3.5 w-3.5" />
                  {t('remoteHosts.processes.tab', { defaultValue: 'Processes' })}
                </button>

                <span className="mx-1 hidden h-5 w-px bg-border/70 sm:block" />

                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => void openInWorkspace('project')}
                    disabled={openingWorkspace !== null}
                    title={t('remoteHosts.openAsProjectHint')}
                  >
                    {openingWorkspace === 'project'
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <FolderOpen className="h-3.5 w-3.5" />}
                    {t('remoteHosts.openAsProject')}
                  </Button>
                  <Button
                    size="sm"
                    className="h-8"
                    onClick={() => void openInWorkspace('session')}
                    disabled={openingWorkspace !== null}
                    title={t('remoteHosts.newRemoteSessionHint')}
                  >
                    {openingWorkspace === 'session'
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <Bot className="h-3.5 w-3.5" />}
                    {t('remoteHosts.newRemoteSession')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    onClick={() => void syncHost(selectedHost.host_id, true)}
                    disabled={syncingHostId !== null}
                    title={t('remoteHosts.syncHint', { defaultValue: 'Import this host’s existing Claude projects and sessions into the sidebar.' })}
                  >
                    <RefreshCw className={cn(
                      'h-3.5 w-3.5',
                      syncingHostId === selectedHost.host_id && 'animate-spin',
                    )} />
                    {syncingHostId === selectedHost.host_id
                      ? t('remoteHosts.syncing', { defaultValue: 'Syncing…' })
                      : t('remoteHosts.sync', { defaultValue: 'Sync sessions' })}
                  </Button>
                </div>
              </div>
            )}

            {(syncNotice || syncError) && (
              <div className={cn(
                'mx-3 mt-2 rounded-lg border px-3 py-2 text-xs',
                syncError
                  ? 'border-destructive/25 bg-destructive/[0.06] text-destructive'
                  : 'border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-700 dark:text-emerald-300',
              )}>
                {syncError
                  ? syncError
                  : t('remoteHosts.syncResult', {
                    defaultValue: 'Imported {{projects}} projects / {{sessions}} sessions ({{downloaded}} transcripts downloaded).',
                    projects: syncNotice?.projects ?? 0,
                    sessions: syncNotice?.sessions ?? 0,
                    downloaded: syncNotice?.downloaded ?? 0,
                  })}
              </div>
            )}

            {openWorkspaceError && (
              <div className="mx-3 mt-2 flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1">{openWorkspaceError}</span>
              </div>
            )}

            <div className="min-h-0 flex-1">
              {view === 'create' || view === 'edit' ? (
                <RemoteHostForm
                  key={view === 'edit' ? selectedHost?.host_id ?? 'edit' : 'create'}
                  host={view === 'edit' ? selectedHost : null}
                  onSaved={handleSaved}
                  onCancel={() => setView('terminal')}
                  onDeleted={handleDeleted}
                  onHostUpdated={handleHostUpdated}
                />
              ) : selectedHost ? (
                workspaceMode === 'processes' ? (
                  <RemoteProcessesPanel
                    key={`${selectedHost.host_id}-processes`}
                    hostId={selectedHost.host_id}
                    hostName={selectedHost.name}
                    isActive={view === 'terminal' && workspaceMode === 'processes'}
                  />
                ) : workspaceMode === 'ai' ? (
                  <RemoteAiPanel
                    key={`${selectedHost.host_id}-ai`}
                    host={selectedHost}
                    onEdit={() => setView('edit')}
                    onSwitchToTerminal={() => setWorkspaceMode('terminal')}
                    onOpenInProject={(path) => void openInWorkspace('project', path)}
                    onHostRefreshed={handleHostUpdated}
                  />
                ) : (
                  <RemoteTerminal
                    key={selectedHost.host_id}
                    host={selectedHost}
                    onEdit={() => setView('edit')}
                    onSwitchToAi={() => setWorkspaceMode('ai')}
                    onHostRefreshed={handleHostUpdated}
                  />
                )
              ) : (
                <div className="flex h-full items-center justify-center p-6">
                  <div className="max-w-sm text-center">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-primary/[0.04] text-primary ring-1 ring-primary/10">
                      <Server className="h-6 w-6" />
                    </div>
                    <h3 className="mt-4 font-serif text-xl font-semibold tracking-[-0.02em] text-foreground">
                      {t('remoteHosts.emptyTitle')}
                    </h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                      {t('remoteHosts.emptyDescription')}
                    </p>
                    <Button className="mt-5" onClick={() => setView('create')}>
                      <Plus className="h-4 w-4" />
                      {t('remoteHosts.addServer')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </main>
        </div>
      </DialogContent>
    </Dialog>
  );
}
