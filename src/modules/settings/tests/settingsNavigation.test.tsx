import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import i18n from 'i18next';

import '@/modules/i18n';
import SettingsSidebar from '@/modules/settings/SettingsSidebar';

afterEach(cleanup);
beforeEach(async () => { await i18n.changeLanguage('en'); });

test('category search does not change the current settings page and clears with Escape', () => {
  const onChange = vi.fn();
  render(<SettingsSidebar activeTab="appearance" onChange={onChange} />);
  const input = screen.getAllByRole('textbox', { name: 'Search settings categories' })[0];
  fireEvent.change(input, { target: { value: 'notifications' } });
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.getByRole('button', { name: 'Appearance' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  expect(onChange).toHaveBeenCalledWith('notifications');
});

test('no matches provide recovery and the mobile selector remains operable', () => {
  const onChange = vi.fn();
  render(<SettingsSidebar activeTab="appearance" onChange={onChange} />);
  fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'no-such-category' } });
  expect(screen.getAllByRole('status')[0].textContent).toContain('No matching categories');
  expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' })[0]);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'voice' } });
  expect(onChange).toHaveBeenCalledWith('voice');
});
