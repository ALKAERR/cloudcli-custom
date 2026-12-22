import { memo } from 'react';

import { SplitAgentWorkspace } from '@/modules/project-workspace/SplitAgentWorkspace';
import { EmbeddedSessionBridge } from '@/modules/project-workspace/EmbeddedSessionBridge';
import { AgentOverview } from '@/modules/project-workspace/AgentOverview';
import ProjectEffects from '@/modules/project-workspace/controllers/ProjectEffects';
import type { ProjectWorkspaceShellProps } from '@/shared/types';
import ProjectCommandPalette from '@/modules/project-workspace/ProjectCommandPalette';
import ProjectMainRegion from '@/modules/project-workspace/ProjectMainRegion';
import ProjectQuickSettingsRegion from '@/modules/project-workspace/ProjectQuickSettingsRegion';
import ProjectSidebarRegion from '@/modules/project-workspace/ProjectSidebarRegion';

/** Rendered by ProjectWorkspaceRoute to lay out the workspace sidebar, main region and global overlays. */
function ProjectWorkspaceShell({
  isMobile,
  ws,
  sendMessage,
  navigate,
}: ProjectWorkspaceShellProps) {
  // Embedded chats have independent providers and sockets, but never recursively render the split workspace.
  const embedded = window.self !== window.top;

  return (
    <div
      className="app-canvas fixed inset-0 flex bg-background"
      style={{ bottom: 'var(--keyboard-height, 0px)' }}
    >
      <ProjectEffects navigate={navigate} />
      {!embedded && <ProjectSidebarRegion isMobile={isMobile} />}
      {embedded && <EmbeddedSessionBridge />}

      <div className="flex min-w-0 flex-1 flex-col">
        {!embedded && <div className="flex shrink-0 flex-wrap items-start justify-end border-b border-border"><div className="min-w-0 flex-[1_0_9rem]"><AgentOverview /></div><SplitAgentWorkspace /></div>}
        <div className="min-h-0 flex-1">
          <ProjectMainRegion
            isMobile={isMobile}
            ws={ws}
            sendMessage={sendMessage}
            navigate={navigate}
          />
        </div>
      </div>

      {!embedded && <ProjectCommandPalette />}
      {/* Last flex child on purpose: when pinned it docks to the right of the main region. */}
      {!embedded && <ProjectQuickSettingsRegion />}
    </div>
  );
}

export default memo(ProjectWorkspaceShell);
