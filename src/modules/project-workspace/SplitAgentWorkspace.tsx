import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Columns3, ExternalLink, Maximize2, Minimize2, Pencil, Plus, RefreshCw, FolderOpen, X } from 'lucide-react';

import { createLocalUiId } from '@/shared/utils';
import { setWorkspaceVisibility } from '@/shared/hooks/useWorkspaceVisibility';
import { useAuth } from '@/modules/auth';
import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { useProcessingSessions } from '@/shared/context/SessionProtectionContext';
import { api, readApiJson } from '@/shared/api';
import { REMOTE_HOSTS_CHANGED_EVENT, OPEN_SPLIT_WORKSPACE_EVENT } from '@/shared/constants';
import type { Project, ProjectSession, RemoteHost, SplitWorkspacePane as Pane } from '@/shared/types';
import SavedSplitWorkspaces from '@/modules/project-workspace/SavedSplitWorkspaces';



// Local is always blue; remote servers receive distinct accents retained while panes are mounted.
const SERVER_HUES = [32, 155, 330, 275, 55, 185, 5];

function getHostId(path: string) {
  return /^ssh:\/\/([^/]+)\//.exec(path)?.[1] ?? 'local';
}

function applyFrameAccent(frame: HTMLIFrameElement, hue: number, visible: boolean) {
  // Frames are same-origin, but a document may be navigating when its metadata changes.
  try {
    const root = frame.contentDocument?.documentElement;
    if (!root) return;
    if (frame.contentWindow) setWorkspaceVisibility(frame.contentWindow, visible);
    root.dataset.splitServer = 'true';
    root.style.setProperty('--split-server-hue', String(hue));
  } catch { /* A frame that navigates off-origin must remain isolated. */ }
}

type WorkspaceGroup = { name: string; paneIds: string[] };

function readLayout(storageKey: string): { columns: string; pickerOpen: boolean; group?: WorkspaceGroup } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(`${storageKey}:layout`) ?? '{}');
    return { columns: ['1', '2', '3'].includes(saved?.columns) ? saved.columns : '2', pickerOpen: typeof saved?.pickerOpen === 'boolean' ? saved.pickerOpen : true,
      group: saved?.group && typeof saved.group.name === 'string' && Array.isArray(saved.group.paneIds) && saved.group.paneIds.every((id: unknown) => typeof id === 'string') ? saved.group : undefined };
  } catch { return { columns: '2', pickerOpen: true }; }
}

function readPanes(storageKey: string): Pane[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    const ids = new Set<string>();
    return value.filter((pane): pane is Pane => {
      if (!pane || !['id', 'sessionId', 'projectId', 'title', 'path', 'projectName', 'provider', 'initialSessionId']
        .every((key) => typeof pane[key] === 'string') || !pane.sessionId || ids.has(pane.sessionId)) return false;
      ids.add(pane.sessionId);
      return true;
    }).map((pane) => ({ ...pane, customName: typeof pane.customName === 'string' ? pane.customName.trim().slice(0, 80) || undefined : undefined, initialSessionId: pane.sessionId }));
  } catch { return []; }
}

function PaneName({ name, customName, onSave }: { name: string; customName?: string; onSave: (value: string) => void }) {
  const { t } = useTranslation('common');
  const inputRef = useRef<HTMLInputElement>(null);
  // Keep unfinished edits local so typing never mutates the pane or its iframe.
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) { inputRef.current?.focus(); inputRef.current?.select(); }
  }, [editing]);
  if (!editing) return <button type="button" className="flex min-w-0 items-center gap-1 rounded px-1 text-left hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
    title={t('splitWorkspace.rename')} aria-label={`${t('splitWorkspace.rename')} ${name}`} onClick={() => setDraft(customName ?? name)}>
    <span className="truncate">{name}</span><Pencil size={12} className="shrink-0 opacity-70" />
  </button>;
  return <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(event) => {
    event.preventDefault(); onSave(draft.trim()); setDraft(null);
  }}>
    <input ref={inputRef} value={draft} maxLength={80} aria-label={t('splitWorkspace.name')} title={t('splitWorkspace.renameHint')}
      placeholder={t('splitWorkspace.renameHint')} className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
      onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null); }
      }} />
    <button type="submit" className="shrink-0 rounded p-1 hover:bg-muted" aria-label={t('splitWorkspace.saveName')} title={t('splitWorkspace.saveName')}><Check size={14} /></button>
    <button type="button" className="shrink-0 rounded p-1 hover:bg-muted" onClick={() => setDraft(null)} aria-label={t('splitWorkspace.cancelRename')} title={t('splitWorkspace.cancelRename')}><X size={14} /></button>
  </form>;
}

/** Used by ProjectWorkspaceShell to provide a full-page, independently operable multi-session workspace. */
export function SplitAgentWorkspace() {
  const { user } = useAuth();
  return <SplitWorkspace key={user?.id ?? 'anonymous'} storageKey={`cloudcli:split-panes:${user?.id ?? 'anonymous'}`} />;
}

function SplitWorkspace({ storageKey }: { storageKey: string }) {
  const { t } = useTranslation('common');
  const label = (key: string) => t(`splitWorkspace.${key}`);
  const { sidebarSharedProps: sidebar } = useProjectSidebarState();
  const activities = useProcessingSessions();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  // Preserve each server's accent when sessions are added, filtered, renamed or removed.
  const [serverHues, setServerHues] = useState(() => new Map<string, number>([['local', 205]]));
  // Keep frame identity stable across additions, layout changes, and temporary workspace closure.
  const [panes, setPanes] = useState<Pane[]>(() => readPanes(storageKey));
  // Mount frame documents only after the first visit, then retain drafts when returning to the main chat.
  const [visited, setVisited] = useState(false);
  // Visibility pauses transcript rendering while preserving each mounted session and draft.
  const [splitOpen, setSplitOpen] = useState(false);
  // The workspace library is opened explicitly and never covers the live chats.
  const [libraryOpen, setLibraryOpen] = useState(false);
  // The selector can be closed to devote the full page to live conversations.
  const [pickerOpen, setPickerOpen] = useState(() => readLayout(storageKey).pickerOpen);
  // Column count and focus only affect layout, never the lifetime of existing frames.
  const [columns, setColumns] = useState(() => readLayout(storageKey).columns);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // Workspace switching changes visibility only; hidden frames retain their drafts and sessions.
  const [group, setGroup] = useState<WorkspaceGroup | null>(() => readLayout(storageKey).group ?? null);
  const visiblePanes = group ? panes.filter((pane) => group.paneIds.includes(pane.id)) : panes;
  // Search and server/activity filters independently narrow the add-session picker.
  const [query, setQuery] = useState('');
  const [server, setServer] = useState('all');
  const [runningOnly, setRunningOnly] = useState(false);
  // Resolve readable names for saved remote servers without putting credentials in frame URLs.
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  const [hostsError, setHostsError] = useState(false);
  // Explicit feedback covers refresh/pagination errors and unavailable browser persistence.
  const [error, setError] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!visited && !group) return;
    try { sessionStorage.setItem(`${storageKey}:layout`, JSON.stringify({ columns, pickerOpen, group })); }
    catch { setStorageError(true); }
  }, [columns, pickerOpen, group, storageKey, visited]);

  useEffect(() => {
    const openLibrary = () => {
      setVisited(true); setSplitOpen(true); setLibraryOpen(true);
      dialogRef.current?.showModal();
    };
    window.addEventListener(OPEN_SPLIT_WORKSPACE_EVENT, openLibrary);
    return () => window.removeEventListener(OPEN_SPLIT_WORKSPACE_EVENT, openLibrary);
  }, []);

  const savePanes = (next: Pane[]) => {
    setPanes(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  };

  useEffect(() => {
    if (!visited) return;
    let cancelled = false;
    const load = async () => {
      try {
        const data = await readApiJson<{ hosts: RemoteHost[] }>(await api.remoteHosts.list());
        if (!cancelled) { setHosts(data.hosts ?? []); setHostsError(false); }
      } catch { if (!cancelled) setHostsError(true); }
    };
    void load();
    window.addEventListener(REMOTE_HOSTS_CHANGED_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(REMOTE_HOSTS_CHANGED_EVENT, load); };
  }, [visited]);

  useEffect(() => {
    // A chat can branch or rename itself. Only its own same-origin frame may update its heading.
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.data?.type !== 'cloudcli:split-session') return;
      const entry = [...frames.current.entries()].find(([, frame]) => frame.contentWindow === event.source);
      if (!entry) return;
      const data = event.data;
      if (!['sessionId', 'projectId', 'title', 'path', 'projectName', 'provider'].every((key) => typeof data[key] === 'string')) return;
      setPanes((current) => {
        const next = current.map((pane) => pane.id === entry[0] ? {
          ...pane, sessionId: data.sessionId, projectId: data.projectId, title: data.title,
          path: data.path, projectName: data.projectName, provider: data.provider,
        } : pane);
        try { sessionStorage.setItem(storageKey, JSON.stringify(next)); }
        catch { /* Manual add/remove will also expose persistence failure in the UI. */ }
        return next;
      });
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [storageKey]);

  const hostNames = new Map(hosts.map((host) => [host.host_id, `${host.name} · ${host.username}@${host.hostname}:${host.port}`]));

  const hostName = (path: string) => getHostId(path) === 'local' ? label('local') : hostNames.get(getHostId(path)) ?? getHostId(path);
  function makePane(project: Project, session: ProjectSession): Pane {
    return {
      id: JSON.stringify([project.projectId, session.id]), sessionId: session.id, initialSessionId: session.id,
      projectId: project.projectId, title: session.summary || session.title || session.name || session.id,
      path: project.fullPath || project.path || '', projectName: project.displayName,
      provider: session.__provider || session.provider || 'Agent',
    };
  }
  const rows = sidebar.projects.flatMap((project) => (project.sessions ?? []).map((session) => makePane(project, session)));
  const currentPane = sidebar.selectedProject && sidebar.selectedSession?.id
    ? makePane(sidebar.selectedProject, sidebar.selectedSession) : null;
  const currentIncluded = visiblePanes.some((pane) => pane.sessionId === currentPane?.sessionId);
  const currentLabel = label(currentIncluded ? 'viewCurrent' : 'addCurrent');
  const serverIds = [...new Set([...hosts.map((host) => host.host_id), ...rows.map((row) => getHostId(row.path)), ...panes.map((pane) => getHostId(pane.path))])].sort();
  const newServerIds = serverIds.filter((id) => !serverHues.has(id));
  if (newServerIds.length) {
    // Retain earlier assignments so loading another server never recolors open conversations.
    const next = new Map(serverHues);
    for (const id of newServerIds) {
      const index = next.size - 1;
      next.set(id, SERVER_HUES[index] ?? (index * 137.508) % 360);
    }
    setServerHues(next);
  }
  const serverHue = (path: string) => serverHues.get(getHostId(path)) ?? 205;
  const serverStyle = (path: string) => ({ '--split-server-hue': serverHue(path) }) as CSSProperties;

  useEffect(() => {
    for (const pane of panes) {
      const frame = frames.current.get(pane.id);
      if (frame) applyFrameAccent(frame, serverHues.get(getHostId(pane.path)) ?? 205, splitOpen && (!group || group.paneIds.includes(pane.id)) && (!focusedId || focusedId === pane.id));
    }
  }, [panes, visited, serverHues, splitOpen, focusedId, group]);

  useEffect(() => {
    setWorkspaceVisibility(window, !splitOpen);
    return () => setWorkspaceVisibility(window, true);
  }, [splitOpen]);

  const options = [...new Map(sidebar.projects.map((project) => [getHostId(project.fullPath), hostName(project.fullPath)])).entries()];
  const filtered = rows.filter((row) => (server === 'all' || getHostId(row.path) === server)
    && (!runningOnly || activities.has(row.sessionId))
    && `${row.title} ${row.projectName} ${hostName(row.path)} ${row.provider}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(activities.has(b.sessionId)) - Number(activities.has(a.sessionId)));
  const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary';
  const refresh = async (projectId?: string) => {
    setLoading(true); setError(false);
    try { if (projectId) await sidebar.onLoadMoreSessions?.(projectId); else await sidebar.onRefresh(); }
    catch { setError(true); }
    finally { setLoading(false); }
  };
  const removePane = (id: string) => {
    savePanes(panes.filter((pane) => pane.id !== id));
    if (focusedId === id) setFocusedId(null);
  };

  function includePane(row: Pane) {
    const existing = panes.find((pane) => pane.sessionId === row.sessionId);
    if (!existing) savePanes([...panes, row]);
    const id = existing?.id ?? row.id;
    if (group && !group.paneIds.includes(id)) setGroup({ ...group, paneIds: [...group.paneIds, id] });
    setFocusedId(null);
  }

  return <>
    {currentPane && (
      <button type="button" className={`${button} my-0.5 shrink-0 border-primary/30 bg-primary/10 px-2 font-medium text-primary`} title={currentLabel} aria-label={currentLabel}
        onClick={() => {
          if (!currentIncluded) {
            includePane(currentPane);
            return;
          }
          setFocusedId(null);
          setLibraryOpen(false);
          setPickerOpen(false);
          setVisited(true);
          setSplitOpen(true);
          dialogRef.current?.showModal();
        }}>
        {currentIncluded ? <Check size={16} /> : <Plus size={16} />}<span>{currentLabel}</span>
      </button>
    )}
    <button type="button" className={`${button} mx-1 my-0.5 shrink-0 bg-primary/10 text-primary`} onClick={() => {
      setVisited(true);
      setSplitOpen(true);
      if (!panes.length) setPickerOpen(true);
      dialogRef.current?.showModal();
    }}><Columns3 size={16} />{label('title')}{panes.length > 0 && <span>({panes.length})</span>}</button>
    <dialog onClose={() => setSplitOpen(false)} ref={dialogRef} aria-label={label('title')} onCancel={(event) => event.preventDefault()}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-background p-0 text-foreground backdrop:bg-background">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <Columns3 size={18} className="text-primary" /><h1 className="mr-auto min-w-0 max-w-[50%] truncate text-sm font-semibold" title={group?.name || label('title')}>{group?.name || label('title')} <span className="text-muted-foreground">{visiblePanes.length}</span></h1>
          <label className="flex items-center gap-1 text-xs">{label('layout')}<select aria-label={label('layout')} className="rounded-lg border border-border bg-background p-2" value={columns} onChange={(event) => { setColumns(event.target.value); setFocusedId(null); }}>
            <option value="1">{label('oneColumn')}</option><option value="2">{label('twoColumns')}</option><option value="3">{label('threeColumns')}</option>
          </select></label>
          {group && <button className={button} title={group.name} onClick={() => { setGroup(null); setFocusedId(null); }}>{label('showAll')} ({panes.length})</button>}
          <button className={button} aria-expanded={libraryOpen} onClick={() => setLibraryOpen(!libraryOpen)}><FolderOpen size={14} />{label('library')}</button>
          <button className={button} aria-expanded={pickerOpen} onClick={() => setPickerOpen(!pickerOpen)}><Plus size={14} />{label(pickerOpen ? 'hidePicker' : 'add')}</button>
          <button className={button} onClick={() => { setSplitOpen(false); dialogRef.current?.close(); }}>{label('back')}</button>
        </header>
        {libraryOpen && <SavedSplitWorkspaces storageKey={`${storageKey}:saved`} panes={visiblePanes} columns={columns}
          onClose={() => setLibraryOpen(false)} onOpen={(savedPanes, savedColumns, workspaceName) => {
            const next = [...panes];
            for (const saved of savedPanes) {
              const current = next.find((pane) => pane.sessionId === saved.sessionId);
              if (current) continue;
              // A frame may have branched since saving; never reuse its mounted key for another session.
              next.push({ ...saved, id: createLocalUiId(), initialSessionId: saved.sessionId });
            }
            setGroup({ name: workspaceName, paneIds: next.filter((pane) => savedPanes.some((saved) => saved.sessionId === pane.sessionId)).map((pane) => pane.id) });
            savePanes(next); setColumns(savedColumns); setFocusedId(null); setPickerOpen(false); setLibraryOpen(false);
          }} />}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <main aria-label={label('panes')} className={`min-w-0 flex-1 overflow-auto p-2 ${pickerOpen ? 'hidden md:block' : ''}`}>
            {!visiblePanes.length && <div className="flex h-full flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border p-8 text-center"><Columns3 size={36} className="text-primary" /><h2 className="text-lg font-semibold">{label('emptyTitle')}</h2><p className="max-w-md text-sm text-muted-foreground">{label('empty')}</p><button className={button} onClick={() => setPickerOpen(true)}><Plus size={14} />{label('add')}</button></div>}
            <div className="grid gap-2" style={{
              // Fit columns to the pane area, including space taken by the picker.
              // Extra sessions create scrollable rows instead of compressing live chats.
              gridTemplateColumns: focusedId ? 'minmax(0, 1fr)' : `repeat(auto-fit, minmax(min(100%, max(420px, calc((100% - ${(Number(columns) - 1) * 8}px) / ${columns}))), 1fr))`,
              gridAutoRows: focusedId || visiblePanes.length <= Number(columns)
                ? 'max(480px, calc(100dvh - 125px))'
                : 'max(480px, calc((100dvh - 135px) / 2))',
            }}>
              {visited && panes.map((pane) => {
                const paneName = pane.customName || pane.title;
                return <section key={pane.id} aria-label={paneName} data-server-id={getHostId(pane.path)} style={serverStyle(pane.path)} className={`split-server-pane min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card ${(group && !group.paneIds.includes(pane.id)) || (focusedId && focusedId !== pane.id) ? 'hidden' : 'flex'}`}>
                <header className="split-server-header flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-2 py-1">
                  <div className="flex min-w-0 flex-1 items-center gap-2"><p className="split-server-label max-w-[35%] shrink truncate text-xs font-semibold" title={`${hostName(pane.path)} / ${pane.path}`}>{hostName(pane.path)} · {pane.projectName}</p><div className="flex min-w-0 flex-1 items-center gap-1 text-xs" title={pane.provider}><PaneName name={paneName} customName={pane.customName} onSave={(value) => savePanes(panes.map((item) => item.id === pane.id ? { ...item, customName: value || undefined } : item))} /></div></div>
                  <a className="rounded p-1.5 hover:bg-muted" href={`/session/${encodeURIComponent(pane.sessionId)}`} target="_blank" rel="noopener noreferrer" aria-label={`${label('newTab')} ${paneName}`} title={label('newTab')}><ExternalLink size={14} /></a>
                  <button className="rounded p-1.5 hover:bg-muted" onClick={() => setFocusedId(focusedId === pane.id ? null : pane.id)} aria-label={`${label(focusedId === pane.id ? 'restore' : 'focus')} ${paneName}`} title={label(focusedId === pane.id ? 'restore' : 'focus')}>{focusedId === pane.id ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
                  <button className="rounded p-1.5 hover:bg-muted" onClick={() => removePane(pane.id)} aria-label={`${label('remove')} ${paneName}`} title={label('removeHelp')}><X size={14} /></button>
                </header>
                <iframe onLoad={(event) => applyFrameAccent(event.currentTarget, serverHue(pane.path), splitOpen && (!group || group.paneIds.includes(pane.id)) && (!focusedId || focusedId === pane.id))} ref={(node) => { if (node) frames.current.set(pane.id, node); else frames.current.delete(pane.id); }} title={`${label('conversation')} ${paneName}`} src={`/session/${encodeURIComponent(pane.initialSessionId)}?splitPane=1`} className="block h-0 min-h-0 w-full min-w-0 flex-1 border-0 bg-background" allow="clipboard-read; clipboard-write" />
              </section>;
              })}
            </div>
          </main>
          {pickerOpen && <aside aria-label={label('picker')} className="flex w-full shrink-0 flex-col border-l border-border bg-card md:w-80">
            <div className="space-y-3 border-b border-border p-3">
              <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">{label('add')}</h2><button className={button} onClick={() => setPickerOpen(false)} aria-label={label('hidePicker')}><X size={14} /></button></div>
              <p className="text-xs leading-relaxed text-muted-foreground">{label('pickerHelp')}</p>
              <select aria-label={label('server')} className="w-full rounded-lg border border-border bg-background p-2 text-sm" value={server} onChange={(event) => setServer(event.target.value)}><option value="all">{label('allServers')}</option>{options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
              <input aria-label={label('search')} placeholder={label('search')} className="w-full rounded-lg border border-border bg-background p-2 text-sm" value={query} onChange={(event) => setQuery(event.target.value)} />
              <div className="flex items-center justify-between"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={runningOnly} onChange={(event) => setRunningOnly(event.target.checked)} />{label('runningOnly')}</label><button className={button} disabled={loading} onClick={() => void refresh()} aria-label={label('refresh')}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /></button></div>
              {error && <p role="alert" className="text-xs text-amber-600">{label('loadError')}</p>}
              {hostsError && <p role="status" className="text-xs text-amber-600">{label('hostsError')}</p>}
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
              {!filtered.length && <p className="p-4 text-center text-sm text-muted-foreground">{label('noMatches')}</p>}
              {filtered.map((row) => {
                const added = panes.some((pane) => pane.sessionId === row.sessionId);
                const active = activities.get(row.sessionId);
                return <button key={row.id} style={serverStyle(row.path)} className="split-server-option w-full space-y-1 rounded-xl border border-border p-3 text-left hover:bg-muted disabled:opacity-60" disabled={added} aria-label={`${label(added ? 'added' : 'add')} ${row.title}`} onClick={() => { includePane(row); }}>
                  <p className="split-server-label truncate text-xs" title={row.path}>{hostName(row.path)} / {row.projectName}</p><p className="line-clamp-2 text-sm font-medium">{row.title}</p><p className="text-xs text-muted-foreground">{row.provider} · {label(added ? 'added' : active ? active.background ? 'background' : 'running' : 'idle')}</p>
                </button>;
              })}
              {sidebar.projects.filter((project) => project.sessionMeta?.hasMore && (server === 'all' || getHostId(project.fullPath) === server)).map((project) => <button key={project.projectId} className={`${button} w-full`} disabled={loading} onClick={() => void refresh(project.projectId)}>{label('loadMore')} · {project.displayName}</button>)}
            </div>
          </aside>}
        </div>
        <footer className="shrink-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">{storageError ? label('storageError') : label('footer')}</footer>
      </div>
    </dialog>
  </>;
}
