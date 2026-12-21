import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Laptop, Server } from 'lucide-react';

import type { Project, RemoteHost, SidebarProjectListProps } from '@/shared/types';
import { cn, getPageTitle } from '@/shared/utils';
import SidebarProjectItem from '@/modules/sidebar/SidebarProjectItem';
import SidebarProjectsState from '@/modules/sidebar/SidebarProjectsState';

/** Reads the saved-host id out of a virtual `ssh://<hostId>/<path>` project key. */
function readRemoteHostId(project: Project): string | null {
  const value = project.fullPath ?? project.path ?? '';
  const match = /^ssh:\/\/([A-Za-z0-9._-]{1,128})\//.exec(value);
  return match ? match[1] : null;
}

type ServerGroup = {
  hostId: string;
  host: RemoteHost | null;
  projects: Project[];
};

/**
 * Rendered by SidebarContent. Saved SSH hosts are the top-level groups; their
 * remote projects sit underneath, followed by the local projects under a
 * `This machine` group. Sessions stay inside each project row.
 */
export default function SidebarProjectList({
  includeOffPagePins = true,
  projects,
  filteredProjects,
  remoteHosts,
  selectedProject,
  selectedSession,
  isLoading,
  loadingProgress,
  isProjectExpanded,
  activeRename,
  initialSessionsLoaded,
  currentTime,

  deletingProjects,
  tasksEnabled,
  mcpServerStatus,
  getProjectSessions,
  onLoadMoreSessions,
  loadingMoreProjects,
  activeSessions,
  backgroundSessionIds,
  attentionSessionIds,
  isProjectStarred,
  onRenameDraftChange,
  onToggleProject,
  onProjectSelect,
  onToggleStarProject,
  onStartEditingProject,
  onCancelEditingProject,
  onSaveProjectName,
  onDeleteProject,
  onSessionSelect,
  onArchiveSession,
  onDeleteSession,
  onForkSession,
  onNewSession,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  sessionSelection,
  onSetSessionSelection,
  onToggleSessionSelected,
  onCancelSessionSelection,
  onDeleteSelectedSessions,
  t,
}: SidebarProjectListProps) {
  const pageTitle = getPageTitle(selectedProject, selectedSession);
  const state = (
    <SidebarProjectsState
      isLoading={isLoading}
      loadingProgress={loadingProgress}
      projectsCount={projects.length}
      filteredProjectsCount={filteredProjects.length}
      t={t}
    />
  );

  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  const [collapsedServers, setCollapsedServers] = useState<Set<string>>(new Set());
  const [localCollapsed, setLocalCollapsed] = useState(false);

  const hostById = useMemo(
    () => new Map(remoteHosts.map((host) => [host.host_id, host])),
    [remoteHosts],
  );

  const isFiltering = filteredProjects.length !== projects.length;

  const { serverGroups, localProjects } = useMemo(() => {
    const grouped = new Map<string, Project[]>();
    const local: Project[] = [];

    for (const project of filteredProjects) {
      const hostId = readRemoteHostId(project);
      if (!hostId) {
        local.push(project);
        continue;
      }
      const existing = grouped.get(hostId);
      if (existing) {
        existing.push(project);
      } else {
        grouped.set(hostId, [project]);
      }
    }

    // With no filter, every saved host is shown so the hierarchy is stable.
    // While filtering, only hosts with a matching project are shown.
    const hostIds = new Set(grouped.keys());
    if (!isFiltering) {
      for (const host of remoteHosts) {
        hostIds.add(host.host_id);
      }
    }

    const groups: ServerGroup[] = [...hostIds]
      .map((hostId) => ({
        hostId,
        host: hostById.get(hostId) ?? null,
        projects: grouped.get(hostId) ?? [],
      }))
      .sort((left, right) => (
        (left.host?.name ?? left.hostId).localeCompare(right.host?.name ?? right.hostId)
      ));

    return { serverGroups: groups, localProjects: local };
  }, [filteredProjects, hostById, isFiltering, remoteHosts]);

  const hasVisibleRows = serverGroups.some((group) => group.projects.length > 0)
    || localProjects.length > 0
    || (!isFiltering && serverGroups.length > 0);
  const showProjects = !isLoading && hasVisibleRows;

  const toggleServer = (hostId: string) => {
    setCollapsedServers((current) => {
      const next = new Set(current);
      if (next.has(hostId)) {
        next.delete(hostId);
      } else {
        next.add(hostId);
      }
      return next;
    });
  };

  const renderProject = (project: Project) => {
    // Both renames are resolved here rather than inside the row, so every other
    // row is handed the same scalars on each keystroke and its memo boundary
    // holds.
    const renamingProject =
      activeRename?.target === 'project' && activeRename.id === project.projectId
        ? activeRename
        : null;
    const renamingSession =
      activeRename?.target === 'session' && activeRename.projectId === project.projectId
        ? activeRename
        : null;
    // Resolved here for the same reason as the renames: only the project in
    // selection mode sees a set, every other row keeps being handed the same
    // `null` and its memo holds.
    const selectedSessionIds =
      sessionSelection?.projectId === project.projectId ? sessionSelection.sessionIds : null;

    return (
      <SidebarProjectItem
        key={project.projectId}
        nested
        project={project}
        selectedProject={selectedProject}
        selectedSession={selectedSession}
        isExpanded={isProjectExpanded(project.projectId)}
        isDeleting={deletingProjects.has(project.projectId)}
        isStarred={isProjectStarred(project.projectId)}
        isEditing={renamingProject !== null}
        renameDraft={renamingProject?.draft ?? ''}
        includeOffPagePins={includeOffPagePins}
        sessions={getProjectSessions(project)}
        initialSessionsLoaded={initialSessionsLoaded.has(project.projectId)}
        isLoadingMoreSessions={loadingMoreProjects.has(project.projectId)}
        currentTime={currentTime}
        sessionRenameId={renamingSession?.id ?? null}
        sessionRenameDraft={renamingSession?.draft ?? ''}
        tasksEnabled={tasksEnabled}
        mcpServerStatus={mcpServerStatus}
        onRenameDraftChange={onRenameDraftChange}
        onToggleProject={onToggleProject}
        onProjectSelect={onProjectSelect}
        onToggleStarProject={onToggleStarProject}
        onStartEditingProject={onStartEditingProject}
        onCancelEditingProject={onCancelEditingProject}
        onSaveProjectName={onSaveProjectName}
        onDeleteProject={onDeleteProject}
        onSessionSelect={onSessionSelect}
        onArchiveSession={onArchiveSession}
        onDeleteSession={onDeleteSession}
        onForkSession={onForkSession}
        onLoadMoreSessions={onLoadMoreSessions}
        activeSessions={activeSessions}
        backgroundSessionIds={backgroundSessionIds}
        attentionSessionIds={attentionSessionIds}
        onNewSession={onNewSession}
        onStartEditingSession={onStartEditingSession}
        onCancelEditingSession={onCancelEditingSession}
        onSaveEditingSession={onSaveEditingSession}
        selectedSessionIds={selectedSessionIds}
        onSetSessionSelection={onSetSessionSelection}
        onToggleSessionSelected={onToggleSessionSelected}
        onCancelSessionSelection={onCancelSessionSelection}
        onDeleteSelectedSessions={onDeleteSelectedSessions}
        t={t}
      />
    );
  };

  const renderGroupHeader = (input: {
    icon: typeof Server;
    title: string;
    subtitle: string;
    collapsed: boolean;
    onToggle: () => void;
  }) => {
    const Icon = input.icon;
    return (
      <button
        type="button"
        onClick={input.onToggle}
        className="sticky top-0 z-20 flex w-full items-center gap-2.5 rounded-xl border border-border/50 bg-card/95 px-2.5 py-2 text-left shadow-sm backdrop-blur transition-colors hover:bg-accent/60"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300">
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-foreground">{input.title}</span>
          <span className="block truncate text-[10px] text-muted-foreground">{input.subtitle}</span>
        </span>
        {input.collapsed
          ? <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          : <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />}
      </button>
    );
  };

  return (
    <div className="pb-safe-area-inset-bottom md:space-y-1">
      {showProjects && (
        <div className="flex items-center justify-between px-4 pb-1 pt-2 md:px-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground/60">
            {t('projects.title')}
          </span>
          <span className="rounded-full bg-muted/60 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-muted-foreground">
            {filteredProjects.length}
          </span>
        </div>
      )}

      {!showProjects ? state : (
        <div className="space-y-2 px-1 md:px-0">
          {serverGroups.map((group) => {
            const host = group.host;
            const collapsed = collapsedServers.has(group.hostId);
            return (
              <div key={group.hostId} className="space-y-1">
                {renderGroupHeader({
                  icon: Server,
                  title: host?.name ?? t('projects.unknownServer', { defaultValue: 'Unknown server' }),
                  subtitle: host
                    ? `${host.username}@${host.hostname}:${host.port} · ${t('projects.projectCount', { defaultValue: '{{total}} projects', total: group.projects.length })}`
                    : t('projects.projectCount', { defaultValue: '{{total}} projects', total: group.projects.length }),
                  collapsed,
                  onToggle: () => toggleServer(group.hostId),
                })}

                {!collapsed && (
                  group.projects.length > 0 ? (
                    <div className="ml-3 space-y-1 border-l border-border/60 pl-1.5">
                      {group.projects.map(renderProject)}
                    </div>
                  ) : (
                    <p className={cn(
                      'ml-4 rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground/80',
                    )}>
                      {t('projects.noProjectsYet', {
                        defaultValue: 'No projects yet. Open the server to sync its sessions.',
                      })}
                    </p>
                  )
                )}
              </div>
            );
          })}

          {localProjects.length > 0 && (
            <div className="space-y-1">
              {renderGroupHeader({
                icon: Laptop,
                title: t('projects.localServer', { defaultValue: 'This machine' }),
                subtitle: t('projects.projectCount', {
                  defaultValue: '{{total}} projects',
                  total: localProjects.length,
                }),
                collapsed: localCollapsed,
                onToggle: () => setLocalCollapsed((current) => !current),
              })}
              {!localCollapsed && (
                <div className="ml-3 space-y-1 border-l border-border/60 pl-1.5">
                  {localProjects.map(renderProject)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
