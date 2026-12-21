import { useEffect } from 'react';

import { useProjectMainState } from '@/modules/project-workspace/context/ProjectsStateContext';

/** Used by ProjectWorkspaceShell in split frames to keep the parent label aligned with session navigation. */
export function EmbeddedSessionBridge() {
  const { selectedProject, selectedSession, routeSessionId, setActiveTab } = useProjectMainState();
  useEffect(() => { setActiveTab('chat'); }, [setActiveTab]);
  useEffect(() => {
    // Do not associate a newly navigated route with the previous conversation's metadata.
    if (!selectedProject || !selectedSession || selectedSession.id !== routeSessionId) return;
    window.parent.postMessage({
      type: 'cloudcli:split-session', sessionId: selectedSession.id,
      projectId: selectedProject.projectId, projectName: selectedProject.displayName,
      path: selectedProject.fullPath || selectedProject.path || '',
      title: selectedSession.summary || selectedSession.title || selectedSession.name || selectedSession.id,
      provider: selectedSession.__provider || selectedSession.provider || 'Agent',
    }, window.location.origin);
  }, [selectedProject, selectedSession, routeSessionId]);
  return null;
}
