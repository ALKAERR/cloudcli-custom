import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { readRunningSessionsSnapshot } from '@/shared/context/SessionProtectionContext';

const mocks = vi.hoisted(() => ({ request: vi.fn(), token: 'account-a' }));
vi.mock('@/shared/api', () => ({ api: { runningSessions: mocks.request } }));
vi.mock('@/shared/authToken', () => ({ getStoredAuthToken: () => mocks.token }));

beforeEach(() => {
  vi.useFakeTimers();
  Reflect.deleteProperty(window, '__cloudcliRunningSnapshotV1');
  mocks.token = 'account-a';
  mocks.request.mockReset().mockResolvedValue({ ok: true, json: async () => ({ data: { sessions: [] } }) });
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(window, '__cloudcliRunningSnapshotV1'); });

test('five polling consumers share one request per five-second cycle', async () => {
  for (let cycle = 0; cycle < 12; cycle++) {
    const results = await Promise.all(Array.from({ length: 5 }, () => readRunningSessionsSnapshot()));
    expect(results.every((result) => result === results[0])).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
  }
  expect(mocks.request).toHaveBeenCalledTimes(12);
});

test('a separately loaded split-frame bundle reuses the parent snapshot', async () => {
  const parentPromise = readRunningSessionsSnapshot();
  const frame = document.createElement('iframe');
  frame.src = '/session/test?splitPane=1';
  document.body.appendChild(frame);
  // Vitest wraps the top-level jsdom window; align the iframe's parent with that wrapper.
  Object.defineProperty(frame.contentWindow, 'parent', { value: window });
  try {
    vi.stubGlobal('window', frame.contentWindow);
    vi.resetModules();
    const childBundle = await import('@/shared/context/SessionProtectionContext');
    expect(childBundle.readRunningSessionsSnapshot()).toBe(parentPromise);
    await parentPromise;
    expect(mocks.request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    frame.remove();
  }
});

test('slow requests never overlap, and failures can be retried immediately', async () => {
  let fail!: (error: Error) => void;
  mocks.request.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  const pending = readRunningSessionsSnapshot();
  const rejected = expect(pending).rejects.toThrow('offline');
  await vi.advanceTimersByTimeAsync(15000);
  expect(readRunningSessionsSnapshot()).toBe(pending);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  fail(new Error('offline'));
  await rejected;
  await readRunningSessionsSnapshot();
  expect(mocks.request).toHaveBeenCalledTimes(2);
});

test('changing accounts never returns the previous account snapshot', async () => {
  const first = await readRunningSessionsSnapshot();
  mocks.token = 'account-b';
  mocks.request.mockResolvedValueOnce({ ok: true, json: async () => ({ data: { sessions: [{ sessionId: 'b' }] } }) });
  const second = await readRunningSessionsSnapshot();
  expect(second).not.toBe(first);
  expect(mocks.request).toHaveBeenCalledTimes(2);
});
