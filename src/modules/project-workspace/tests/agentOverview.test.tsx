import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import '@/modules/i18n';
import i18n from 'i18next';

import { AgentOverview } from '@/modules/project-workspace/AgentOverview';

const state = vi.hoisted(() => ({
  select: vi.fn(), newSession: vi.fn(), tab: vi.fn(),
  activities: new Map([['a', { statusText: 'Reading files', startedAt: 1000, canInterrupt: true }]]),
  projects: [
    { projectId: 'local-project', displayName: 'Same project', fullPath: '/local', sessions: [{ id: 'a', summary: 'Local task', provider: 'claude' }] },
    { projectId: 'remote-project', displayName: 'Same project', fullPath: 'ssh://host-b/work', sessions: [{ id: 'b', summary: 'Remote task', provider: 'codex' }] },
  ],
}));
vi.mock('@/modules/auth', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('@/shared/api', () => ({ api: { remoteHosts: { list: vi.fn() }, user: { savePreferences: vi.fn().mockResolvedValue({ ok: true }) } }, readApiJson: async () => ({ hosts: [{ host_id: 'host-b', name: 'Build server', username: 'dev', hostname: 'build', port: 22 }] }) }));
vi.mock('@/shared/context/SessionProtectionContext', () => ({ useProcessingSessions: () => state.activities }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({
  useProjectMainState: () => ({ setActiveTab: state.tab }),
  useProjectSidebarState: () => ({ sidebarSharedProps: { projects: state.projects, attentionSessionIds: new Set(['b']), onSessionSelect: state.select, onNewSession: state.newSession } }),
}));

beforeEach(async () => { localStorage.clear(); vi.clearAllMocks(); await i18n.changeLanguage('en'); });
afterEach(cleanup);

async function openOverview() {
  render(<AgentOverview />);
  fireEvent.click(screen.getByRole('button', { name: /Agent overview/ }));
  await screen.findByRole('option', { name: 'Build server · dev@build:22' });
}

test('filters same-named projects by server without mixing conversations', async () => {
  await openOverview();
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'host-b' } });
  expect(screen.queryByText('Local task')).toBeNull();
  expect(screen.getByText('Remote task')).toBeTruthy();
});

test('selects several sessions before showing comparison and keeps selection across filters', async () => {
  await openOverview();
  fireEvent.click(screen.getByLabelText('Compare Local task'));
  fireEvent.click(screen.getByLabelText('Compare Remote task'));
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected (2/4)' }));
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'local' } });
  expect(screen.getAllByRole('article')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Exit comparison (2/4)' }));
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

test('opens the selected conversation with project identity and a separate-tab link', async () => {
  await openOverview();
  const card = screen.getByText('Remote task').closest('article')!;
  expect(within(card).getByRole('link', { name: 'Separate tab' }).getAttribute('href')).toBe('/session/b');
  fireEvent.click(within(card).getByRole('button', { name: 'Open chat' }));
  expect(state.select).toHaveBeenCalledWith(expect.objectContaining({ id: 'b', __projectId: 'remote-project' }));
  expect(state.tab).toHaveBeenCalledWith('chat');
});

test('persists manual acceptance separately from runtime status and per conversation', async () => {
  await openOverview();
  const card = screen.getByText('Local task').closest('article')!;
  fireEvent.change(within(card).getByLabelText('Task goal / acceptance criteria'), { target: { value: 'Tests pass' } });
  fireEvent.change(within(card).getByLabelText('Manual review status'), { target: { value: 'accepted' } });
  cleanup();
  await openOverview();
  const restored = screen.getByText('Local task').closest('article')!;
  expect((within(restored).getByLabelText('Task goal / acceptance criteria') as HTMLTextAreaElement).value).toBe('Tests pass');
  expect(within(restored).getByText('Reading files')).toBeTruthy();
  const remote = screen.getByText('Remote task').closest('article')!;
  expect((within(remote).getByLabelText('Task goal / acceptance criteria') as HTMLTextAreaElement).value).toBe('');
});

test('limits comparison to four sessions', async () => {
  const original = state.projects[0].sessions;
  state.projects[0].sessions = Array.from({ length: 5 }, (_, index) => ({ id: `test-${index}`, summary: `Task ${index}`, provider: 'claude' }));
  try {
    await openOverview();
    for (let index = 0; index < 4; index++) fireEvent.click(screen.getByLabelText(`Compare Task ${index}`));
    expect((screen.getByLabelText('Compare Task 4') as HTMLButtonElement).disabled).toBe(true);
  } finally { state.projects[0].sessions = original; }
});
