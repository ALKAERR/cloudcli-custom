import { useSyncExternalStore } from 'react';

const VISIBILITY_EVENT = 'cloudcli:workspace-visibility';

function subscribe(listener: () => void) {
  window.addEventListener(VISIBILITY_EVENT, listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    window.removeEventListener(VISIBILITY_EVENT, listener);
    document.removeEventListener('visibilitychange', listener);
  };
}

function getSnapshot() {
  return document.visibilityState !== 'hidden' && document.documentElement.dataset.workspaceVisible !== 'false';
}

/** Used by the split workspace to mark covered/hidden chats without unmounting their sessions. */
export function setWorkspaceVisibility(target: Window, visible: boolean) {
  const root = target.document.documentElement;
  const next = String(visible);
  if (root.dataset.workspaceVisible === next) return;
  root.dataset.workspaceVisible = next;
  target.dispatchEvent(new Event(VISIBILITY_EVENT));
}

/** Used by WorkspaceMain to pause transcript work while its pane or browser tab is hidden. */
export function useWorkspaceVisibility() {
  return useSyncExternalStore(subscribe, getSnapshot, () => true);
}
