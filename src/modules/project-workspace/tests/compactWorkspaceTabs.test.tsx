import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';

vi.mock('@/modules/plugins', () => ({ usePlugins: () => ({ plugins: [] }), PluginIcon: () => null }));
afterEach(cleanup);

test('compact navigation exposes every available view without a row of large buttons', () => {
  const setActiveTab = vi.fn();
  render(<WorkspaceTabs compact activeTab="chat" setActiveTab={setActiveTab} shouldShowTasksTab shouldShowBrowserTab shouldShowProcessesTab />);
  const selector = screen.getByRole('combobox');
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(Array.from((selector as HTMLSelectElement).options).map((option) => option.value)).toEqual(['chat', 'shell', 'files', 'git', 'processes', 'browser', 'tasks']);
  fireEvent.change(selector, { target: { value: 'shell' } });
  expect(setActiveTab).toHaveBeenCalledWith('shell');
});
