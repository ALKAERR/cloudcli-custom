import { Folder, FolderTree, GitBranch, MessageSquare, Sparkles, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import MobileMenuButton from '@/modules/project-workspace/MobileMenuButton';

type WorkspaceStateViewProps = {
  mode: 'loading' | 'empty';
  isMobile: boolean;
  onMenuClick: () => void;
};

/** Rendered by WorkspaceMain instead of the workspace while projects load or when none is selected. */
export default function WorkspaceStateView({ mode, isMobile, onMenuClick }: WorkspaceStateViewProps) {
  const { t } = useTranslation();

  const isLoading = mode === 'loading';

  return (
    <div className="flex h-full flex-col">
      {isMobile && (
        <div className="pwa-header-safe flex-shrink-0 border-b border-border/50 bg-background/80 p-2 backdrop-blur-sm sm:p-3">
          <MobileMenuButton onMenuClick={onMenuClick} compact />
        </div>
      )}

      {isLoading ? (
        <div role="status" aria-live="polite" className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-xs text-center">
            <div className="chat-hero-mark mx-auto mb-5 flex h-14 w-14 animate-pulse items-center justify-center rounded-2xl">
              <Sparkles className="h-6 w-6 text-white" strokeWidth={1.8} />
            </div>
            <h2 className="mb-1 text-lg font-bold tracking-tight text-foreground">{t('mainContent.loading')}</h2>
            <p className="text-sm text-muted-foreground">{t('mainContent.settingUpWorkspace')}</p>
            <div className="mx-auto mt-5 h-1.5 w-40 overflow-hidden rounded-full bg-muted">
              <div className="h-full w-1/2 animate-[shimmer_1.6s_ease-in-out_infinite] rounded-full bg-gradient-to-r from-primary/40 via-primary to-primary/40 bg-[length:200%_100%]" />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-6">
          <div className="mx-auto w-full max-w-xl text-center">
            <div className="chat-hero-mark mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-[1.25rem]">
              <Sparkles className="h-7 w-7 text-white" strokeWidth={1.8} />
            </div>
            <h2 className="text-balance text-2xl font-extrabold tracking-[-0.02em] text-foreground">
              {t('mainContent.chooseProject')}
            </h2>
            <p className="mx-auto mt-2.5 max-w-md text-sm leading-relaxed text-muted-foreground">
              {t('mainContent.selectProjectDescription')}
            </p>

            <Button onClick={onMenuClick} className="mt-6"><Folder className="h-4 w-4" />{t('mainContent.openProjects')}</Button>

            <div className="mt-6 grid grid-cols-2 gap-2.5 text-left sm:grid-cols-4">
              {[
                { icon: MessageSquare, label: t('tabs.chat') },
                { icon: FolderTree, label: t('tabs.files') },
                { icon: GitBranch, label: t('tabs.git') },
                { icon: Terminal, label: t('tabs.shell') },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center gap-2 rounded-xl border border-border/70 bg-card/70 px-3 py-2.5 shadow-sm"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <item.icon className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate text-xs font-semibold text-foreground">{item.label}</span>
                </div>
              ))}
            </div>

            <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-primary/15 bg-primary/5 px-4 py-3 text-left">
              <Folder className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="text-sm leading-relaxed text-primary">
                <strong className="font-semibold">{t('mainContent.tip')}:</strong>{' '}
                {isMobile ? t('mainContent.createProjectMobile') : t('mainContent.createProjectDesktop')}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
