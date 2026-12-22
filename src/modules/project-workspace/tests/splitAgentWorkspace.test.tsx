import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import i18n from 'i18next';

import '@/modules/i18n';
import { SplitAgentWorkspace } from '@/modules/project-workspace/SplitAgentWorkspace';

const state = vi.hoisted(() => ({
  refresh: vi.fn(), more: vi.fn(), userId: 8,
  activities: new Map([['b', { startedAt: 1000, statusText: 'Working', canInterrupt: true }]]),
  projects: [
    { projectId: 'p1', displayName: 'Shared name', fullPath: '/workspace/local', sessions: [{ id: 'a', summary: 'Local task', provider: 'claude' }] },
    { projectId: 'p2', displayName: 'Shared name', fullPath: 'ssh://host-b/workspace/remote', sessions: [{ id: 'b', summary: 'Remote task', provider: 'codex' }], sessionMeta: { hasMore: true } },
  ],
}));
vi.mock('@/modules/auth', () => ({ useAuth: () => ({ user: { id: state.userId } }) }));
vi.mock('@/shared/api', () => ({ api: { remoteHosts: { list: vi.fn() }, user: { savePreferences: vi.fn().mockResolvedValue({}) } }, readApiJson: async () => ({ hosts: [{ host_id: 'host-b', name: 'Build server', username: 'dev', hostname: 'build', port: 22 }] }) }));
vi.mock('@/shared/context/SessionProtectionContext', () => ({ useProcessingSessions: () => state.activities }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({
  useProjectSidebarState: () => ({ sidebarSharedProps: { selectedProject: state.projects[1], selectedSession: state.projects[1].sessions[0], projects: state.projects, onRefresh: state.refresh, onLoadMoreSessions: state.more } }),
}));

beforeEach(async () => {
  sessionStorage.clear(); vi.clearAllMocks(); state.userId = 8;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  await i18n.changeLanguage('en');
});
afterEach(cleanup);
async function openWorkspace() {
  const result = render(<SplitAgentWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  await screen.findByRole('option', { name: 'Build server · dev@build:22' });
  return result;
}
function add(title: string) { fireEvent.click(screen.getByRole('button', { name: `Add conversation ${title}` })); }

test('adds conversations from different servers and prevents duplicate panes', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  expect(screen.getByTitle('Conversation Local task').getAttribute('src')).toBe('/session/a?splitPane=1');
  expect(screen.getByTitle('Conversation Remote task').getAttribute('src')).toBe('/session/b?splitPane=1');
  expect((screen.getByRole('button', { name: 'Added Remote task' }) as HTMLButtonElement).disabled).toBe(true);
});

test('retains iframe documents through layout, focus, picker and workspace visibility changes', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  const local = screen.getByTitle('Conversation Local task');
  const remote = screen.getByTitle('Conversation Remote task');
  fireEvent.change(screen.getByLabelText('Layout'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Expand pane Local task' }));
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
  fireEvent.click(screen.getByRole('button', { name: 'Restore layout Local task' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  expect(screen.getByTitle('Conversation Local task')).toBe(local);
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
});

test('removes only the chosen pane without disturbing another session or mutating backend state', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  const remote = screen.getByTitle('Conversation Remote task');
  fireEvent.click(screen.getByRole('button', { name: 'Remove pane Local task' }));
  expect(screen.queryByTitle('Conversation Local task')).toBeNull();
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
  expect(state.refresh).not.toHaveBeenCalled();
  add('Local task'); expect(document.querySelectorAll('iframe')).toHaveLength(2);
});

test('filters running conversations by server and supports loading older sessions', async () => {
  await openWorkspace();
  fireEvent.click(screen.getByLabelText('Running only (including background)'));
  expect(screen.queryByRole('button', { name: 'Add conversation Local task' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'local' } });
  expect(screen.queryByRole('button', { name: 'Add conversation Remote task' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'host-b' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load more · Shared name' })); });
  expect(state.more).toHaveBeenCalledWith('p2');
});

test('restores the selected sessions after refresh without loading frames before opening', async () => {
  await openWorkspace(); add('Remote task'); cleanup();
  render(<SplitAgentWorkspace />);
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  expect(screen.getByTitle('Conversation Remote task')).toBeTruthy();
});

test('updates a navigating frame label only for a trusted source, without reloading its document', async () => {
  await openWorkspace(); add('Remote task');
  const frame = screen.getByTitle('Conversation Remote task') as HTMLIFrameElement;
  const data = { type: 'cloudcli:split-session', sessionId: 'new-id', projectId: 'p2', title: 'New task', path: 'ssh://host-b/workspace/remote', projectName: 'Shared name', provider: 'codex' };
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: 'https://untrusted.example', source: frame.contentWindow, data })); });
  expect(screen.queryByTitle('Conversation New task')).toBeNull();
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: frame.contentWindow, data })); });
  expect(screen.getByTitle('Conversation New task')).toBe(frame);
  expect(frame.getAttribute('src')).toBe('/session/b?splitPane=1');
  expect(screen.getByRole('link', { name: 'Open in separate tab New task' }).getAttribute('href')).toBe('/session/new-id');
});

test('does not restore another signed-in users panes', async () => {
  await openWorkspace(); add('Remote task'); cleanup(); state.userId = 9;
  await openWorkspace(); expect(document.querySelectorAll('iframe')).toHaveLength(0);
});

test('shows refresh errors while preserving active panes', async () => {
  state.refresh.mockRejectedValueOnce(new Error('offline'));
  await openWorkspace(); add('Remote task');
  const frame = screen.getByTitle('Conversation Remote task');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh conversations' })); });
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy();
  expect(screen.getByTitle('Conversation Remote task')).toBe(frame);
});

test('colors servers consistently across panes, picker and frame reloads without remounting chats', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  const local = screen.getByTitle('Conversation Local task') as HTMLIFrameElement;
  const remote = screen.getByTitle('Conversation Remote task') as HTMLIFrameElement;
  const hue = (element: HTMLElement) => element.style.getPropertyValue('--split-server-hue');
  const localHue = hue(local.closest('section')!);
  const remoteHue = hue(remote.closest('section')!);
  expect(localHue).toBe('205');
  expect(remoteHue).not.toBe(localHue);
  expect(hue(screen.getByRole('button', { name: 'Added Remote task' }))).toBe(remoteHue);
  // jsdom does not fetch routed iframe documents; supply the loaded document explicitly.
  for (const frame of [local, remote]) {
    frame.contentDocument!.open();
    frame.contentDocument!.write('<!doctype html><html><body></body></html>');
    frame.contentDocument!.close();
  }
  fireEvent.load(local); fireEvent.load(remote);
  expect(hue(local.contentDocument!.documentElement)).toBe(localHue);
  expect(hue(remote.contentDocument!.documentElement)).toBe(remoteHue);

  // A branch on the same host retains its accent; navigating to local updates it in place.
  const data = { type: 'cloudcli:split-session', sessionId: 'branch', projectId: 'p2', title: 'Branch', path: 'ssh://host-b/another/project', projectName: 'Other project', provider: 'codex' };
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: remote.contentWindow, data })); });
  expect(hue(remote.closest('section')!)).toBe(remoteHue);
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: remote.contentWindow, data: { ...data, path: '/workspace/local' } })); });
  expect(screen.getByTitle('Conversation Branch')).toBe(remote);
  expect(hue(remote.contentDocument!.documentElement)).toBe(localHue);
  fireEvent.load(remote);
  expect(hue(remote.contentDocument!.documentElement)).toBe(localHue);
});

test('renames a pane without reloading either conversation and restores the alias after refresh', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  const local = screen.getByTitle('Conversation Local task');
  const remote = screen.getByTitle('Conversation Remote task');
  fireEvent.click(screen.getByRole('button', { name: 'Rename pane Local task' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Agent pane name' }), { target: { value: '  部署助手  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  expect(screen.getByTitle('Conversation 部署助手')).toBe(local);
  expect(local.getAttribute('src')).toBe('/session/a?splitPane=1');
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
  cleanup();
  await openWorkspace();
  expect(screen.getByTitle('Conversation 部署助手').getAttribute('src')).toBe('/session/a?splitPane=1');
});

test('preserves aliases through session updates, supports cancellation and restores the latest title when cleared', async () => {
  await openWorkspace(); add('Local task');
  const frame = screen.getByTitle('Conversation Local task') as HTMLIFrameElement;
  fireEvent.click(screen.getByRole('button', { name: 'Rename pane Local task' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Agent pane name' }), { target: { value: 'Assistant' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  const data = { type: 'cloudcli:split-session', sessionId: 'branch', projectId: 'p1', title: 'Latest task', path: '/workspace/local', projectName: 'Shared name', provider: 'claude' };
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: frame.contentWindow, data })); });
  expect(screen.getByTitle('Conversation Assistant')).toBe(frame);
  for (const cancel of ['escape', 'button']) {
    fireEvent.click(screen.getByRole('button', { name: 'Rename pane Assistant' }));
    const input = screen.getByRole('textbox', { name: 'Agent pane name' });
    fireEvent.change(input, { target: { value: 'Unsaved' } });
    if (cancel === 'escape') fireEvent.keyDown(input, { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel rename' }));
    expect(screen.getByTitle('Conversation Assistant')).toBe(frame);
    expect(screen.getByRole('dialog').hasAttribute('open')).toBe(true);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Rename pane Assistant' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Agent pane name' }), { target: { value: '  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  expect(screen.getByTitle('Conversation Latest task')).toBe(frame);
  expect(frame.getAttribute('src')).toBe('/session/a?splitPane=1');
});

test('pauses hidden panes and the covered main chat without replacing iframe documents', async () => {
  await openWorkspace(); add('Local task'); add('Remote task');
  const local = screen.getByTitle('Conversation Local task') as HTMLIFrameElement;
  const remote = screen.getByTitle('Conversation Remote task') as HTMLIFrameElement;
  for (const frame of [local, remote]) {
    frame.contentDocument!.open();
    frame.contentDocument!.write('<!doctype html><html><body></body></html>');
    frame.contentDocument!.close();
    fireEvent.load(frame);
  }
  const visible = (frame: HTMLIFrameElement) => frame.contentDocument!.documentElement.dataset.workspaceVisible;
  expect(document.documentElement.dataset.workspaceVisible).toBe('false');
  expect(visible(local)).toBe('true');
  expect(visible(remote)).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Expand pane Local task' }));
  expect(visible(local)).toBe('true');
  expect(visible(remote)).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Restore layout Local task' }));
  expect(visible(remote)).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
  expect(document.documentElement.dataset.workspaceVisible).toBe('true');
  expect(visible(local)).toBe('false');
  expect(visible(remote)).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  expect(screen.getByTitle('Conversation Local task')).toBe(local);
  expect(visible(local)).toBe('true');
  expect(visible(remote)).toBe('true');
  cleanup();
  expect(document.documentElement.dataset.workspaceVisible).toBe('true');
});

test('restores layout and picker preferences only for the same signed-in user', async () => {
  await openWorkspace(); add('Local task');
  fireEvent.change(screen.getByLabelText('Layout'), { target: { value: '3' } });
  fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Hide selector' }));
  cleanup();
  render(<SplitAgentWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  expect((screen.getByLabelText('Layout') as HTMLSelectElement).value).toBe('3');
  expect(screen.queryByRole('complementary')).toBeNull();
  cleanup(); state.userId = 9;
  await openWorkspace();
  expect((screen.getByLabelText('Layout') as HTMLSelectElement).value).toBe('2');
  expect(screen.getByRole('complementary')).toBeTruthy();
});

test('opening a saved group keeps mounted chats and drafts, deduplicates sessions and survives a new tab', async () => {
  localStorage.removeItem('cloudcli:split-panes:8:saved');
  await openWorkspace(); add('Local task'); add('Remote task');
  const local = screen.getByTitle('Conversation Local task') as HTMLIFrameElement;
  local.contentDocument!.open(); local.contentDocument!.write('<html><body><textarea>unsent draft</textarea></body></html>'); local.contentDocument!.close();
  fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Workspace name' }), { target: { value: 'Daily' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save current group' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove pane Remote task' }));
  fireEvent.click(within(screen.getByRole('article', { name: 'Daily' })).getByRole('button', { name: 'Open' }));
  expect(screen.getByTitle('Conversation Local task')).toBe(local);
  expect(local.contentDocument!.querySelector('textarea')!.value).toBe('unsent draft');
  expect(document.querySelectorAll('iframe')).toHaveLength(2);
  cleanup(); sessionStorage.clear();
  await openWorkspace();
  fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
  fireEvent.click(within(screen.getByRole('article', { name: 'Daily' })).getByRole('button', { name: 'Open' }));
  expect(document.querySelectorAll('iframe')).toHaveLength(2);
  cleanup(); state.userId = 9;
  localStorage.removeItem('cloudcli:split-panes:9:saved');
  await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
  expect(screen.queryByRole('article', { name: 'Daily' })).toBeNull();
  localStorage.removeItem('cloudcli:split-panes:8:saved');
});

test('workspace switching hides unrelated panes without destroying them and can show all again', async () => {
  localStorage.removeItem('cloudcli:split-panes:8:saved');
  await openWorkspace(); add('Local task');
  fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Workspace name' }), { target: { value: 'Local only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save current group' }));
  add('Remote task');
  const remote = screen.getByTitle('Conversation Remote task');
  fireEvent.click(within(screen.getByRole('article', { name: 'Local only' })).getByRole('button', { name: 'Open' }));
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
  expect(remote.closest('section')!.classList.contains('hidden')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Show all windows (2)' }));
  expect(remote.closest('section')!.classList.contains('hidden')).toBe(false);
  expect(screen.getByTitle('Conversation Remote task')).toBe(remote);
  fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
  fireEvent.click(within(screen.getByRole('article', { name: 'Local only' })).getByRole('button', { name: 'Open' }));
  cleanup();
  render(<SplitAgentWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: /Agent split view/ }));
  expect(screen.getByTitle('Conversation Remote task').closest('section')!.classList.contains('hidden')).toBe(true);
  expect(screen.getByRole('heading', { name: 'Local only 1' })).toBeTruthy();
  localStorage.removeItem('cloudcli:split-panes:8:saved');
});

test('adds the current remote chat without opening split view and reuses its pane', async () => {
  render(<SplitAgentWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: 'Add to split view' }));
  expect(document.querySelector('dialog[open]')).toBeNull();
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open in split view' }));
  const frame = document.querySelector('iframe');
  expect(frame?.getAttribute('src')).toBe('/session/b?splitPane=1');
  fireEvent.click(await screen.findByRole('button', { name: 'Back to workspace' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open in split view' }));
  expect(document.querySelectorAll('iframe')).toHaveLength(1);
  expect(document.querySelector('iframe')).toBe(frame);
});
