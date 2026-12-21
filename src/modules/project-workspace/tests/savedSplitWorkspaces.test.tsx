import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import i18n from 'i18next';

import '@/modules/i18n';
import SavedSplitWorkspaces from '@/modules/project-workspace/SavedSplitWorkspaces';
import type { SplitWorkspacePane } from '@/shared/types';

const pane: SplitWorkspacePane = { id: 'pane-1', sessionId: 's1', initialSessionId: 's1', projectId: 'p1', title: 'Conversation', customName: 'Reviewer', path: 'ssh://server/workspace', projectName: 'Remote project', provider: 'codex' };
const key = 'test:saved-workspaces';
beforeEach(async () => { localStorage.removeItem(key); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function open(panes = [pane], onOpen = vi.fn()) {
  return render(<SavedSplitWorkspaces storageKey={key} panes={panes} columns="3" onOpen={onOpen} onClose={() => {}} />);
}
function save(name: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Workspace name' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Save current group' }));
}

test('saves aliases and layout across mounts, and opens the saved conversation group', () => {
  open(); save('  Daily review  '); cleanup();
  const onOpen = vi.fn(); open([], onOpen);
  const card = within(screen.getByRole('article', { name: 'Daily review' }));
  fireEvent.click(card.getByRole('button', { name: 'Open' }));
  expect(onOpen).toHaveBeenCalledWith([pane], '3', 'Daily review');
  expect(card.getByText(/Reviewer/)).toBeTruthy();
});

test('updates, renames and deletes a preset only after confirmation', () => {
  const view = open(); save('Daily');
  view.rerender(<SavedSplitWorkspaces storageKey={key} panes={[{ ...pane, sessionId: 'new-thread' }]} columns="1" onOpen={() => {}} onClose={() => {}} />);
  let card = within(screen.getByRole('article', { name: 'Daily' }));
  fireEvent.click(card.getByRole('button', { name: 'Update from current group' }));
  expect(JSON.parse(localStorage.getItem(key)!)[0]).toMatchObject({ columns: '1', panes: [{ sessionId: 'new-thread', initialSessionId: 'new-thread' }] });
  fireEvent.click(card.getByRole('button', { name: 'Rename' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Release' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  card = within(screen.getByRole('article', { name: 'Release' }));
  fireEvent.click(card.getByRole('button', { name: 'Delete' }));
  expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(1);
  fireEvent.click(card.getByRole('button', { name: 'Confirm deletion' }));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([]);
});

test('duplicate names and storage failures never pretend to save a new workspace', () => {
  open(); save('Daily'); save('daily');
  expect(screen.getByRole('status').textContent).toContain('already in use');
  expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(1);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  save('Another');
  expect(screen.getByRole('status').textContent).toContain('Could not save');
  expect(screen.queryByRole('article', { name: 'Another' })).toBeNull();
});


test('saving still works over HTTP where randomUUID is unavailable', () => {
  vi.stubGlobal('crypto', {});
  open(); save('LAN workspace');
  expect(screen.getByRole('article', { name: 'LAN workspace' })).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(key)!)[0].id).toMatch(/^ui_/);
});
