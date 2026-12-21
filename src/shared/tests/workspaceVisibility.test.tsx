import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { setWorkspaceVisibility, useWorkspaceVisibility } from '@/shared/hooks/useWorkspaceVisibility';

afterEach(() => { cleanup(); delete document.documentElement.dataset.workspaceVisible; vi.restoreAllMocks(); });

test('covered workspaces pause and resume independently of browser tab visibility', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const { result } = renderHook(useWorkspaceVisibility);
  expect(result.current).toBe(true);
  act(() => setWorkspaceVisibility(window, false));
  expect(result.current).toBe(false);
  act(() => setWorkspaceVisibility(window, true));
  expect(result.current).toBe(true);
  act(() => { visibility.mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')); });
  expect(result.current).toBe(false);
  act(() => setWorkspaceVisibility(window, false));
  act(() => { visibility.mockReturnValue('visible'); document.dispatchEvent(new Event('visibilitychange')); });
  expect(result.current).toBe(false);
  act(() => setWorkspaceVisibility(window, true));
  expect(result.current).toBe(true);
});
