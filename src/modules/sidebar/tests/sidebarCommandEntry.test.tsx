import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import i18n from 'i18next';

import '@/modules/i18n';
import SidebarHeader from '@/modules/sidebar/SidebarHeader';
import { OPEN_COMMAND_PALETTE_EVENT } from '@/shared/constants';

vi.mock('@/modules/sidebar/SidebarModeTabs', () => ({ default: () => null }));
afterEach(cleanup);

test('the command shortcut is an operable button, separate from list filtering', () => {
  const open = vi.fn();
  const filter = vi.fn();
  window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, open);
  try {
    const t = i18n.getFixedT('en', 'sidebar');
    render(<SidebarHeader isPWA={false} isMobile={false} isLoading={false} projectsCount={2} runningSessionsCount={0} archivedSessionsCount={0} isArchivedSessionsLoading={false}
      searchFilter="" onSearchFilterChange={filter} onClearSearchFilter={() => {}} searchMode="projects" onSearchModeChange={() => {}}
      onRefresh={() => {}} isRefreshing={false} onCreateProject={() => {}} onCollapseSidebar={() => {}} t={t} />);
    fireEvent.click(screen.getByRole('button', { name: t('tooltips.openCommandPalette') }));
    expect(open).toHaveBeenCalledOnce();
    expect(filter).not.toHaveBeenCalled();
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'project' } });
    expect(filter).toHaveBeenCalledWith('project');
  } finally { window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, open); }
});
