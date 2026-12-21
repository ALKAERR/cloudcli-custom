import { render } from '@testing-library/react';
import { expect, test } from 'vitest';

import '@/modules/i18n';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';

test('user messages keep actions and time separate from the visible message', () => {
  const content = '请优化消息排版。';
  const { container } = render(
    <UiPreferencesProvider>
      <MessageComponent message={{ type: 'user', content, timestamp: '2026-12-21T13:49:04Z' }}
        prevMessage={null} createDiff={() => []} provider="claude" />
    </UiPreferencesProvider>,
  );
  expect(container.querySelector('.user-bubble')?.textContent).toBe(content);
  expect(container.querySelector('.user-message-actions button')?.getAttribute('aria-label')).toBeTruthy();
  expect(container.querySelector('.user-message-actions span[title]')?.textContent).toMatch(/\d+:\d+/);
});
