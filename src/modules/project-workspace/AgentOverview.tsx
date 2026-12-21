import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronDown, ExternalLink, Layers, Plus, X } from 'lucide-react';

import { useAuth } from '@/modules/auth';
import { useProjectMainState, useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { useProcessingSessions } from '@/shared/context/SessionProtectionContext';
import { api, readApiJson } from '@/shared/api';
import { REMOTE_HOSTS_CHANGED_EVENT } from '@/shared/constants';
import type { RemoteHost } from '@/shared/types';

type Review = { goal: string; result: string; status: 'unreviewed' | 'review' | 'accepted' | 'blocked' };
const EMPTY_REVIEW: Review = { goal: '', result: '', status: 'unreviewed' };
const REVIEW_STATES = ['unreviewed', 'review', 'accepted', 'blocked'] as const;

/** Used by ProjectWorkspaceShell to supervise concurrent conversations without unmounting the active chat. */
export function AgentOverview() {
  const { t } = useTranslation('common');
  const label = (key: string) => t(`agentOverview.${key}`);
  const { user } = useAuth();
  const { sidebarSharedProps: sidebar } = useProjectSidebarState();
  const { setActiveTab } = useProjectMainState();
  const activities = useProcessingSessions();
  // The overview stays collapsed until requested, preserving space for the active chat.
  const [expanded, setExpanded] = useState(false);
  // Filters let the operator isolate a server, a task title, or sessions requiring attention.
  const [server, setServer] = useState('all');
  // Search independently narrows titles and goals within the selected server.
  const [query, setQuery] = useState('');
  // Runtime filtering is independent of manual acceptance.
  const [filter, setFilter] = useState('all');
  // Comparison membership remains stable when filters change.
  const [compared, setCompared] = useState<string[]>([]);
  // Selecting cards and viewing their comparison are separate steps.
  const [compareOnly, setCompareOnly] = useState(false);
  // Saved host names make remote workspace identifiers readable.
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  // Report unavailable host metadata rather than treating it as an empty server list.
  const [hostsError, setHostsError] = useState(false);
  // Notes are explicitly personal, browser-local review records, scoped to the signed-in user.
  const [reviews, setReviews] = useState<Record<string, Review>>({});
  // Surface quota or privacy-mode errors so unsaved reviews are not mistaken for saved ones.
  const [storageError, setStorageError] = useState(false);
  // Prevent a user change from writing the previous user's notes under the new key.
  const [loadedKey, setLoadedKey] = useState('');
  const storageKey = `cloudcli:agent-reviews:${user?.id ?? 'anonymous'}`;

  useEffect(() => {
    const load = () => {
      try {
        const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
        const valid: Record<string, Review> = {};
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [key, value] of Object.entries(raw)) {
            if (value && typeof value === 'object' && typeof value.goal === 'string'
              && typeof value.result === 'string' && REVIEW_STATES.includes(value.status)) valid[key] = value;
          }
        }
        setReviews(valid);
        setStorageError(false);
      } catch { setReviews({}); setStorageError(true); }
      setLoadedKey(storageKey);
    };
    load();
    const sync = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) load(); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);

  useEffect(() => {
    if (!expanded) return;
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
  }, [expanded]);

  const updateReview = (key: string, patch: Partial<Review>) => {
    if (loadedKey !== storageKey) return;
    const next = { ...reviews, [key]: { ...(reviews[key] ?? EMPTY_REVIEW), ...patch } };
    setReviews(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  };
  const hostNames = new Map(hosts.map((host) => [host.host_id, `${host.name} · ${host.username}@${host.hostname}:${host.port}`]));
  const projects = sidebar.projects.map((project) => {
    const host = /^ssh:\/\/([^/]+)\//.exec(project.fullPath || project.path || '')?.[1] ?? 'local';
    return { project, host, hostName: host === 'local' ? label('local') : hostNames.get(host) ?? host };
  });
  const rows = projects.flatMap(({ project, host, hostName }) => (project.sessions ?? []).map((session) => {
    const key = JSON.stringify([project.projectId, session.id]);
    const activity = activities.get(session.id);
    const attention = sidebar.attentionSessionIds.has(session.id);
    const status = attention ? 'attention' : activity ? activity.background ? 'background' : 'running' : 'idle';
    return { project, session, host, hostName, key, activity, status,
      title: session.summary || session.title || session.name || session.id,
      review: loadedKey === storageKey ? reviews[key] ?? EMPTY_REVIEW : EMPTY_REVIEW };
  }));
  const filtered = rows.filter((row) => (server === 'all' || row.host === server)
    && (filter === 'all' || (filter === 'active' ? Boolean(row.activity) : row.status === 'attention'))
    && `${row.title} ${row.project.displayName} ${row.hostName} ${row.review.goal}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(b.status === 'attention') - Number(a.status === 'attention') || Number(Boolean(b.activity)) - Number(Boolean(a.activity)));
  const comparison = rows.filter((row) => compared.includes(row.key));
  const visible = compareOnly ? comparison : filtered;
  const serverOptions = [...new Map(projects.map((item) => [item.host, item.hostName])).entries()];
  const button = 'rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary';

  return <section className="shrink-0 border-b border-border bg-background" aria-label={label('title')}>
    <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-controls="agent-overview-panel"
      className="flex w-full items-center gap-1.5 px-2 h-9 whitespace-nowrap text-left text-xs hover:bg-muted/50">
      <Layers size={16} className="text-primary" /><span className="font-semibold">{label('title')}</span>
      <span className={`ml-auto truncate text-xs text-muted-foreground ${activities.size || sidebar.attentionSessionIds.size ? "" : "hidden sm:block"}`}>{label('running')} {activities.size} · {label('attention')} {sidebar.attentionSessionIds.size}</span>
      <ChevronDown size={16} className={expanded ? 'rotate-180' : ''} />
    </button>
    {expanded && <div id="agent-overview-panel" className="max-h-[65vh] space-y-3 overflow-y-auto px-4 pb-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{label('help')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${button} bg-background`} aria-label={label('server')} value={server} onChange={(event) => setServer(event.target.value)}>
          <option value="all">{label('allServers')}</option>{serverOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select className={`${button} bg-background`} aria-label={label('status')} value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">{label('allSessions')}</option><option value="active">{label('active')}</option><option value="attention">{label('attention')}</option>
        </select>
        <input className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm" aria-label={label('search')} placeholder={label('search')} value={query} onChange={(event) => setQuery(event.target.value)} />
        {compared.length > 0 && <button className={button} onClick={() => setCompareOnly(!compareOnly)}>{label(compareOnly ? 'clearCompare' : 'compareSelected')} ({compared.length}/4)</button>}
      </div>
      <div className="flex flex-wrap gap-2">
        {projects.filter((item) => server === 'all' || item.host === server).map(({ project, hostName }) => <button key={project.projectId} className={`${button} inline-flex items-center gap-1`} title={`${hostName} / ${project.fullPath}`} onClick={() => { sidebar.onNewSession(project); setExpanded(false); }}><Plus size={12} />{hostName} / {project.displayName} · {label('new')}</button>)}
      </div>
      <p className="text-xs text-muted-foreground">{label(compareOnly ? 'comparing' : 'scope')} · {visible.length} {label('sessions')}</p>
      {hostsError && <p role="status" className="text-xs text-amber-600">{label('hostsError')}</p>}
      {storageError && <p role="status" className="text-xs text-amber-600">{label('storageError')}</p>}
      {!visible.length && <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{label('empty')}</p>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {visible.map((row) => <article key={row.key} className={`min-w-0 space-y-3 rounded-xl border bg-card p-3 ${row.status === 'attention' ? 'border-amber-500/60' : 'border-border'}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0"><p className="break-all text-xs font-medium text-primary">{row.hostName}</p><p className="truncate text-xs text-muted-foreground" title={row.project.fullPath}>{row.project.displayName} · {row.project.fullPath}</p></div>
            <button className={button} aria-label={`${label(compared.includes(row.key) ? 'removeCompare' : 'compare')} ${row.title}`} disabled={!compared.includes(row.key) && compared.length >= 4} onClick={() => setCompared((current) => current.includes(row.key) ? current.filter((key) => key !== row.key) : [...current, row.key])}>{compared.includes(row.key) ? <X size={12} /> : <Layers size={12} />}</button>
          </div>
          <h3 className="line-clamp-2 text-sm font-semibold" title={row.title}>{row.title}</h3>
          <div className="flex flex-wrap items-center gap-2 text-xs"><span className="rounded bg-muted px-2 py-1">{row.session.__provider || row.session.provider || 'Agent'}</span><span className={`inline-flex items-center gap-1 ${row.status === 'attention' ? 'text-amber-600' : row.activity ? 'text-primary' : 'text-muted-foreground'}`}><Activity size={12} />{label(row.status)}</span></div>
          <p className="text-xs text-muted-foreground">{label('lastActivity')}: {row.session.lastActivity || row.session.updated_at ? new Date(row.session.lastActivity || row.session.updated_at || '').toLocaleString() : '—'}</p>
          <p className="break-words text-xs text-muted-foreground">{row.activity?.statusText || label(row.activity ? 'working' : 'noActivity')}</p>
          {!!row.activity?.tasks?.length && <ul className="space-y-1 text-xs text-muted-foreground">{row.activity.tasks.map((task) => <li key={task.taskId}>• {task.description || task.taskType}</li>)}</ul>}
          <details className="text-xs" open={compareOnly || undefined}>
            <summary className="cursor-pointer text-muted-foreground">{label('reviewHeading')} · {label(row.review.status)}</summary>
            <div className="mt-2 space-y-2">
              <label className="block">{label('goal')}<textarea maxLength={2000} className="mt-1 w-full rounded border border-border bg-background p-2" value={row.review.goal} onChange={(event) => updateReview(row.key, { goal: event.target.value })} /></label>
              <label className="block">{label('result')}<textarea maxLength={4000} className="mt-1 w-full rounded border border-border bg-background p-2" value={row.review.result} onChange={(event) => updateReview(row.key, { result: event.target.value })} /></label>
              <label className="block">{label('reviewStatus')}<select className="ml-2 rounded border border-border bg-background p-1" value={row.review.status} onChange={(event) => updateReview(row.key, { status: event.target.value as Review['status'] })}>{REVIEW_STATES.map((status) => <option key={status} value={status}>{label(status)}</option>)}</select></label>
            </div>
          </details>
          <div className="flex flex-wrap gap-2"><button className={button} onClick={() => { setActiveTab('chat'); sidebar.onSessionSelect({ ...row.session, __projectId: row.project.projectId }); setExpanded(false); }}>{label('open')}</button><a className={`${button} inline-flex items-center gap-1`} href={`/session/${encodeURIComponent(row.session.id)}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={12} />{label('newTab')}</a></div>
        </article>)}
      </div>
      {projects.some(({ project }) => project.sessionMeta?.hasMore) && <div className="flex flex-wrap gap-2">{projects.filter(({ project, host }) => project.sessionMeta?.hasMore && (server === 'all' || host === server)).map(({ project }) => <button className={button} key={project.projectId} onClick={() => void sidebar.onLoadMoreSessions?.(project.projectId)}>{label('loadMore')} · {project.displayName}</button>)}</div>}
      <p className="text-xs text-muted-foreground">{label('localNotes')}</p>
    </div>}
  </section>;
}
