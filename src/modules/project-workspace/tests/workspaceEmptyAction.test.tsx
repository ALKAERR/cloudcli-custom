import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceStateView from '@/modules/project-workspace/WorkspaceStateView';

afterEach(cleanup);
test('empty workspace provides a direct route to projects', () => {
  const onMenuClick = vi.fn();
  render(<WorkspaceStateView mode="empty" isMobile={false} onMenuClick={onMenuClick} />);
  fireEvent.click(screen.getByRole('button', { name: 'Browse projects' }));
  expect(onMenuClick).toHaveBeenCalledOnce();
});
test('loading is announced without presenting unavailable actions', () => {
  render(<WorkspaceStateView mode="loading" isMobile={false} onMenuClick={() => {}} />);
  expect(screen.getByRole('status')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Browse projects' })).toBeNull();
});
