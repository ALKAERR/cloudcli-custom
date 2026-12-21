import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request identity for services that are composed without an HTTP request
 * object (the file-tree and git services were written for local disk only).
 * The authenticated router installs the context once and any remote-aware
 * branch can resolve hosts scoped to the signed-in user.
 */
type RequestContext = {
  userId: number | null;
};

const storage = new AsyncLocalStorage<RequestContext>();

export function readAuthenticatedUserId(request: {
  user?: { id?: unknown; userId?: unknown };
}): number | null {
  const rawUserId = request.user?.id ?? request.user?.userId;
  const userId = Number(rawUserId);
  return Number.isInteger(userId) && userId > 0 ? userId : null;
}

export function runWithRequestContext<T>(userId: number | null, callback: () => T): T {
  return storage.run({ userId }, callback);
}

export function getRequestUserId(): number | null {
  return storage.getStore()?.userId ?? null;
}

export function requireRequestUserId(): number {
  const userId = getRequestUserId();
  if (!userId) {
    throw new Error('Authenticated user context is missing');
  }
  return userId;
}
