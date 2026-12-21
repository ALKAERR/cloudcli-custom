import type { SidebarProjectListProps } from '@/shared/types';
import type { ComponentProps } from 'react';

import { Button } from '@/shared/ui';
import SidebarRecentConversations from '@/modules/sidebar/SidebarRecentConversations';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

/** Conversations shows all pins; Projects uses this only for retryable pin errors. */
export default function SidebarPinnedSessions(props: Pick<ComponentProps<typeof SidebarRecentConversations>,
  'selectedSession' | 'currentTime' | 'onConversationSelect' | 't'
> & { showSessions?: boolean; sessionActions: SidebarProjectListProps }) {
  const { showSessions = true } = props;
  const pins = useSessionPins();
  const visible = new Set(props.sessionActions.projects.map(p => p.projectId));
  const rows = pins?.sessions.filter(p => p.projectId && visible.has(p.projectId)) ?? [];
  if (!pins || (!pins.hasError && (!showSessions || rows.length === 0))) return null;
  return (
    <div className="mx-1 mb-2 border-b border-border/60 pb-2" data-testid="pinned-sessions-section">
      {pins.hasError && (
        <div role="alert" className="px-2 py-2 text-xs text-muted-foreground">
          <p>{props.t('pinned.error', 'Could not load or save session pins. Please try again.')}</p>
          <Button variant="ghost" size="sm" className="mt-1 h-7 text-xs" onClick={() => void pins.refresh()}>
            {props.t('buttons.retry', { ns: 'common', defaultValue: 'Try again' })}
          </Button>
        </div>
      )}
      {showSessions && rows.length > 0 && (
        <SidebarRecentConversations
          {...props}
          listKind="pinned"
          conversations={rows}
          total={rows.length}
          hasMore={false}
          isLoading={false}
          isLoadingMore={false}
          hasError={false}
          onLoadMore={() => {}}
          onRetry={() => void pins.refresh()}
        />
      )}
    </div>
  );
}
