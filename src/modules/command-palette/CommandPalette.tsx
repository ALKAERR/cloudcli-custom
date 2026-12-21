import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  FileText,
  PanelsTopLeft,
  GitCommit,
  GitMerge,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  Settings,
  SunMoon,
  X,
} from 'lucide-react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/shared/ui';
import { useTheme } from '@/shared/context/ThemeContext';
import { usePaletteOps } from '@/modules/command-palette/context/PaletteOpsContext';
import { OPEN_COMMAND_PALETTE_EVENT, OPEN_SPLIT_WORKSPACE_EVENT, SETTINGS_MAIN_TABS } from '@/shared/constants';
import type { AppTab, Project } from '@/shared/types';
import { useSessionsSource } from '@/modules/command-palette/hooks/useSessionsSource';
import { useFilesSource } from '@/modules/command-palette/hooks/useFilesSource';
import { useCommitsSource } from '@/modules/command-palette/hooks/useCommitsSource';
import { useSessionMessageSearch } from '@/modules/command-palette/hooks/useSessionMessageSearch';
import { useBranchesSource } from '@/modules/command-palette/hooks/useBranchesSource';
import { useGitActions } from '@/modules/command-palette/hooks/useGitActions';

type Page = 'actions' | 'files' | 'sessions' | 'commits' | 'branches';

type CommandPaletteProps = {
  selectedProject: Project | null;
  onStartNewChat: (project: Project) => void;
  onOpenSettings: (tab?: string) => void;
  onShowTab?: (tab: AppTab) => void;
};

const NAV_TABS: Array<{ id: AppTab; labelKey: string; keywords: string }> = [
  { id: 'chat', labelKey: 'commandPalette.navChat', keywords: 'chat messages conversation' },
  { id: 'files', labelKey: 'commandPalette.navFiles', keywords: 'files file tree explorer' },
  { id: 'shell', labelKey: 'commandPalette.navShell', keywords: 'shell terminal console' },
  { id: 'git', labelKey: 'commandPalette.navGit', keywords: 'git diff branches' },
  { id: 'tasks', labelKey: 'commandPalette.navTasks', keywords: 'tasks taskmaster' },
];

/** Rendered by the project-workspace module to search projects, sessions, files, branches and commits and run their actions. */
function CommandPalette({
  selectedProject,
  onStartNewChat,
  onOpenSettings,
  onShowTab,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [pages, setPages] = React.useState<Page[]>([]);
  // Global discovery is the default; users can explicitly narrow to the current project.
  const [allProjects, setAllProjects] = React.useState(true);
  const { toggleDarkMode } = useTheme();
  const navigate = useNavigate();
  const ops = usePaletteOps();

  const page = pages.at(-1);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdK = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k';
      if (!isCmdK) return;
      e.preventDefault();
      setOpen((prev) => !prev);
    };
    const showPalette = () => setOpen(true);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, showPalette);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, showPalette);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  React.useEffect(() => {
    if (!open) {
      setSearch('');
      setPages([]);
    }
  }, [open]);

  const projectId = selectedProject?.projectId;

  const showActions = !page || page === 'actions';
  const showSessions = !page || page === 'sessions';
  const showFiles = !page || page === 'files';
  const showCommits = !page || page === 'commits';
  const showBranches = !page || page === 'branches' || page === 'actions';

  const sessions = useSessionsSource(projectId, open && showSessions, allProjects);
  const messageSearch = useSessionMessageSearch(projectId, search, open && showSessions, allProjects);
  const messageMatches = messageSearch.items;
  const files = useFilesSource(projectId, open && showFiles);
  const commits = useCommitsSource(projectId, open && showCommits);
  const branches = useBranchesSource(projectId, open && showBranches);
  const git = useGitActions(projectId);

  const sessionRows = React.useMemo(() => {
    if (!showSessions) return [];
    type Row = { id: string; label: string; provider?: string; snippet?: string; projectLabel?: string };
    const byId = new Map<string, Row>();
    for (const s of sessions) {
      byId.set(s.id, { id: s.id, label: s.label, provider: s.provider, projectLabel: s.projectLabel });
    }
    for (const m of messageMatches) {
      const existing = byId.get(m.sessionId);
      if (existing) {
        existing.snippet = m.snippet;
        existing.projectLabel = m.projectLabel;
      } else {
        byId.set(m.sessionId, {
          id: m.sessionId,
          label: m.label,
          provider: m.provider,
          snippet: m.snippet,
          projectLabel: m.projectLabel,
        });
      }
    }
    return Array.from(byId.values());
  }, [sessions, messageMatches, showSessions]);

  const run = React.useCallback((fn: () => void) => {
    setOpen(false);
    fn();
  }, []);

  const pushPage = React.useCallback((next: Page) => {
    setSearch('');
    setPages((prev) => [...prev, next]);
  }, []);

  const popPage = React.useCallback(() => {
    setSearch('');
    setPages((prev) => prev.slice(0, -1));
  }, []);

  const handleKeyDown = React.useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !search && pages.length > 0) {
      e.preventDefault();
      popPage();
    }
  }, [search, pages.length, popPage]);

  const startNewChatDisabled = !selectedProject;
  const browseLimit = 5;
  const filesShown = page === 'files' ? files : files.slice(0, browseLimit);
  const commitsShown = page === 'commits' ? commits : commits.slice(0, browseLimit);
  const sessionsShown = page === 'sessions' || search.trim() ? sessionRows : sessionRows.slice(0, browseLimit);
  const branchesShown = page === 'branches' ? branches : branches.slice(0, browseLimit);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-xl overflow-hidden p-0">
        <DialogTitle>{t('commandPalette.title')}</DialogTitle>
        <Command label={t('commandPalette.title')} onKeyDown={handleKeyDown}>
          {page && (
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
                {t(`commandPalette.pages.${page}`)}
                <button
                  type="button"
                  onClick={popPage}
                  aria-label={t('commandPalette.backToAll')}
                  className="ml-0.5 rounded-sm opacity-70 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
              <span className="text-xs text-muted-foreground">{t('commandPalette.backspaceHint')}</span>
            </div>
          )}
          <CommandInput
            placeholder={page
              ? t('commandPalette.searchPage', { page: t(`commandPalette.pages.${page}`).toLowerCase() })
              : t('commandPalette.searchAnything')}
            value={search}
            onValueChange={setSearch}
          />
          {showSessions && <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
            <label className="flex items-center gap-2">{t('commandPalette.sessionScope')}<select aria-label={t('commandPalette.sessionScope')} className="rounded border border-border bg-background px-2 py-1" value={allProjects ? 'all' : 'project'} onChange={(event) => setAllProjects(event.target.value === 'all')}>
              <option value="all">{t('commandPalette.allProjects')}</option><option value="project" disabled={!projectId}>{t('commandPalette.currentProject')}</option>
            </select></label>
            {allProjects && search.trim().length < 2 && <span className="text-muted-foreground">{t('commandPalette.globalSearchHint')}</span>}
            {messageSearch.loading && <span role="status">{t('commandPalette.searchingSessions')}</span>}
            {messageSearch.error && <span role="alert" className="text-destructive">{t('commandPalette.sessionSearchError')}</span>}
          </div>}
          <CommandList>
            {!messageSearch.loading && !messageSearch.error && <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupActions')}>
                <CommandItem value={`${t('commandPalette.savedWorkspaces')} workspaces split`} onSelect={() => run(() => window.dispatchEvent(new Event(OPEN_SPLIT_WORKSPACE_EVENT)))}>
                  <PanelsTopLeft className="h-4 w-4 shrink-0 text-muted-foreground" /><span>{t('commandPalette.savedWorkspaces')}</span>
                </CommandItem>
                <CommandItem
                  value={`${t('commandPalette.startNewChat')} new chat`}
                  disabled={startNewChatDisabled}
                  onSelect={() => {
                    if (!selectedProject) return;
                    run(() => onStartNewChat(selectedProject));
                  }}
                >
                  <MessageSquarePlus className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.startNewChat')}</span>
                  {startNewChatDisabled && (
                    <span className="text-xs text-muted-foreground">{t('commandPalette.selectProjectFirst')}</span>
                  )}
                </CommandItem>
                <CommandItem value={`${t('commandPalette.openSettings')} settings`} onSelect={() => run(() => onOpenSettings())}>
                  <Settings className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.openSettings')}</span>
                </CommandItem>
                <CommandItem value={`${t('commandPalette.toggleTheme')} dark light mode`} onSelect={() => run(toggleDarkMode)}>
                  <SunMoon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.toggleTheme')}</span>
                </CommandItem>
              </CommandGroup>
            )}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupNavigate')}>
                {NAV_TABS.map((tab) => (
                  <CommandItem
                    key={tab.id as string}
                    value={`${t(tab.labelKey)} ${tab.keywords}`}
                    onSelect={() => run(() => onShowTab?.(tab.id))}
                  >
                    <span className="flex-1">{t(tab.labelKey)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {showActions && projectId && (
              <CommandGroup heading={t('commandPalette.groupGit')}>
                <CommandItem
                  value={`${t('commandPalette.gitFetch')} fetch remote`}
                  onSelect={() => run(() => { void git.fetch(); onShowTab?.('git'); })}
                >
                  <RefreshCw className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitFetch')}</span>
                </CommandItem>
                <CommandItem
                  value={`${t('commandPalette.gitPull')} pull merge upstream`}
                  onSelect={() => run(() => { void git.pull(); onShowTab?.('git'); })}
                >
                  <ArrowDownToLine className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitPull')}</span>
                </CommandItem>
                <CommandItem
                  value={`${t('commandPalette.gitPush')} push origin remote`}
                  onSelect={() => run(() => { void git.push(); onShowTab?.('git'); })}
                >
                  <ArrowUpFromLine className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitPush')}</span>
                </CommandItem>
              </CommandGroup>
            )}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupSettings')}>
                {SETTINGS_MAIN_TABS.map(({ id, label, keywords, icon: Icon }) => (
                  <CommandItem
                    key={id}
                    value={`Settings ${label} ${keywords}`}
                    onSelect={() => run(() => onOpenSettings(id))}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1">{t('commandPalette.settingsItem', { label })}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {showSessions && sessionsShown.length > 0 && (
              <CommandGroup heading={t(allProjects ? 'commandPalette.globalSessions' : 'commandPalette.groupSessions')}>
                {sessionsShown.map((s) => (
                  <CommandItem
                    key={s.id}
                    value={`${s.label} ${s.projectLabel ?? ''} ${s.provider ?? ''} ${s.snippet ?? ''} ${s.id}`.trim()}
                    onSelect={() => run(() => navigate(`/session/${encodeURIComponent(s.id)}`))}
                  >
                    <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{s.label}</span>
                      {s.projectLabel && <span className="truncate text-xs text-muted-foreground">{s.projectLabel}</span>}
                      {s.snippet && (
                        <span className="truncate text-xs text-muted-foreground">{s.snippet}</span>
                      )}
                    </div>
                    {s.provider && (
                      <span className="text-xs text-muted-foreground">{s.provider}</span>
                    )}
                  </CommandItem>
                ))}
                {!page && sessionRows.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllSessions', { count: sessionRows.length })} onSelect={() => pushPage('sessions')} />
                )}
              </CommandGroup>
            )}

            {showFiles && projectId && filesShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupFiles')}>
                {filesShown.map((f) => (
                  <CommandItem
                    key={f.path}
                    value={f.path}
                    onSelect={() => run(() => ops.openFile(f.path))}
                  >
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{f.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{f.path}</span>
                  </CommandItem>
                ))}
                {!page && files.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllFiles', { count: files.length })} onSelect={() => pushPage('files')} />
                )}
              </CommandGroup>
            )}

            {showCommits && projectId && commitsShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupCommits')}>
                {commitsShown.map((c) => (
                  <CommandItem
                    key={c.hash}
                    value={`${c.message} ${c.author} ${c.shortHash}`}
                    onSelect={() => run(() => onShowTab?.('git'))}
                  >
                    <GitCommit className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="font-mono text-xs text-muted-foreground">{c.shortHash}</span>
                    <span className="flex-1 truncate">{c.message}</span>
                    <span className="truncate text-xs text-muted-foreground">{c.author}</span>
                  </CommandItem>
                ))}
                {!page && commits.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllCommits', { count: commits.length })} onSelect={() => pushPage('commits')} />
                )}
              </CommandGroup>
            )}

            {showBranches && projectId && branchesShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupBranches')}>
                {branchesShown.map((b) => (
                  <CommandItem
                    key={`branch-${b.name}`}
                    value={b.name}
                    onSelect={() => run(() => { void git.checkout(b.name); onShowTab?.('git'); })}
                  >
                    <GitMerge className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{t('commandPalette.switchTo', { name: b.name })}</span>
                  </CommandItem>
                ))}
                {!page && branches.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllBranches', { count: branches.length })} onSelect={() => pushPage('branches')} />
                )}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export default React.memo(CommandPalette);

function BrowseAllItem({ label, onSelect }: { label: string; onSelect: () => void }) {
  return (
    <CommandItem value={label} onSelect={onSelect}>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex-1 text-muted-foreground">{label}</span>
    </CommandItem>
  );
}
