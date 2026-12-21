import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useSessionMessageSearch } from '@/modules/command-palette/hooks/useSessionMessageSearch';
import { useSessionsSource } from '@/modules/command-palette/hooks/useSessionsSource';

const requests = vi.hoisted(() => ({ recent: vi.fn(), project: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { searchConversationsUrl: (query: string) => `/search?q=${encodeURIComponent(query)}`, recentConversations: requests.recent, projectSessions: requests.project } }));

class SearchStream {
  static instances: SearchStream[] = [];
  listeners = new Map<string, (event: MessageEvent) => void>();
  close = vi.fn();
  constructor(public url: string) { SearchStream.instances.push(this); }
  addEventListener(name: string, callback: (event: MessageEvent) => void) { this.listeners.set(name, callback); }
  emit(name: string, data: unknown) { this.listeners.get(name)?.(new MessageEvent(name, { data: JSON.stringify(data) })); }
}
beforeEach(() => { vi.useFakeTimers(); SearchStream.instances = []; vi.stubGlobal('EventSource', SearchStream); vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(250); }); return SearchStream.instances.at(-1)!; };
const title = (sessionId: string, projectId: string) => ({ sessionId, projectId, sessionTitle: 'Deployment notes', projectDisplayName: projectId, provider: 'codex' });

test('global search includes title matches and message matches outside the current project', async () => {
  const { result } = renderHook(() => useSessionMessageSearch(undefined, 'deploy', true, true));
  const stream = await start();
  act(() => stream.emit('title-results', { titleResults: [title('a', 'p1'), title('b', 'p2')] }));
  act(() => stream.emit('result', { projectResult: { projectId: 'p2', projectDisplayName: 'Remote workspace', sessions: [{ sessionId: 'b', sessionSummary: 'Deployment notes', provider: 'codex', matches: [{ snippet: 'deploy completed' }] }] } }));
  expect(result.current.items).toHaveLength(2);
  expect(result.current.items[1]).toMatchObject({ sessionId: 'b', projectLabel: 'Remote workspace', snippet: 'deploy completed' });
  act(() => stream.emit('done', {}));
  expect(result.current.loading).toBe(false);
  expect(stream.close).toHaveBeenCalledOnce();
});

test('project scope filters both title and content events', async () => {
  const { result } = renderHook(() => useSessionMessageSearch('p1', 'deploy', true, false));
  const stream = await start();
  act(() => stream.emit('title-results', { titleResults: [title('a', 'p1'), title('b', 'p2')] }));
  act(() => stream.emit('result', { projectResult: { projectId: 'p2', sessions: [{ sessionId: 'b', sessionSummary: 'Other project', matches: [] }] } }));
  expect(result.current.items.map((item) => item.sessionId)).toEqual(['a']);
});

test('query changes and closing the palette close streams and reject late results', async () => {
  const { result, rerender } = renderHook(({ query, enabled }) => useSessionMessageSearch(undefined, query, enabled, true), { initialProps: { query: 'deploy', enabled: true } });
  const oldStream = await start();
  rerender({ query: 'build', enabled: true });
  expect(oldStream.close).toHaveBeenCalledOnce();
  act(() => oldStream.emit('title-results', { titleResults: [title('stale', 'p1')] }));
  expect(result.current.items).toEqual([]);
  const latest = await start();
  act(() => latest.emit('error', {}));
  expect(result.current.error).toBe(true);
  rerender({ query: '', enabled: false });
  act(() => latest.emit('title-results', { titleResults: [title('late', 'p1')] }));
  expect(result.current.items).toEqual([]);
  expect(result.current.loading).toBe(false);
});

test('recent global conversations load without selecting a project', async () => {
  requests.recent.mockResolvedValue({ json: async () => ({ data: { conversations: [{ sessionId: 'remote', sessionTitle: 'Remote discussion', projectDisplayName: 'VM project', provider: 'codex' }] } }) });
  const { result } = renderHook(() => useSessionsSource(undefined, true, true));
  await act(async () => {});
  expect(requests.recent).toHaveBeenCalledWith({ limit: 50 }, { signal: expect.any(AbortSignal) });
  expect(requests.project).not.toHaveBeenCalled();
  expect(result.current).toEqual([{ id: 'remote', label: 'Remote discussion', projectLabel: 'VM project', provider: 'codex' }]);
});
