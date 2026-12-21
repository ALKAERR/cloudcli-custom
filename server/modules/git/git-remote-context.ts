import { AsyncLocalStorage } from 'node:async_hooks';

import type { ResolvedRemoteProject } from '@/modules/remote-hosts/index.js';

export type RemoteGitContext = ResolvedRemoteProject;

const storage = new AsyncLocalStorage<RemoteGitContext>();

/**
 * Git routes were written against a local filesystem. Once a route resolves a
 * remote project this context makes the injected subprocess and filesystem
 * adapters transparently use SSH for the rest of that request.
 */
export function enterRemoteGitContext(context: RemoteGitContext): void {
  storage.enterWith(context);
}

export function getRemoteGitContext(): RemoteGitContext | null {
  return storage.getStore() ?? null;
}
