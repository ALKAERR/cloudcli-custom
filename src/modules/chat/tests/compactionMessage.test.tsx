import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import type { ChatMessage } from '@/shared/types';

vi.mock('@/modules/chat/hooks/useSideQuestions', () => ({ useDismissSideQuestion: () => vi.fn() }));
vi.mock('@/modules/chat/transcript/Markdown', () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="summary-markdown">{children}</div> }));
afterEach(cleanup);
const row: ChatMessage = { type: 'assistant', content: '', timestamp: '2026-12-19T00:00:00Z', compact: { phase: 'running' } };
const renderRow = (message: ChatMessage) => <MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="claude" />;

test('compaction status changes in place and keeps the long summary folded by default', () => {
  const view = render(renderRow(row));
  expect(screen.getByRole('status').textContent).toBe('Compacting conversation…');
  view.rerender(renderRow({ ...row, compact: { phase: 'done' }, compactSummary: 'Long summary content' }));
  expect(screen.getByRole('status').textContent).toBe('Compacted');
  expect(screen.queryByTestId('summary-markdown')).toBeNull();
  const details = screen.getByText('full summary').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByTestId('summary-markdown').textContent).toBe('Long summary content');
  details.open = false;
  fireEvent(details, new Event('toggle'));
  expect(screen.queryByTestId('summary-markdown')).toBeNull();
  view.rerender(renderRow({ ...row, compact: { phase: 'failed' } }));
  expect(screen.getByRole('status').textContent).toBe('Compaction failed');
});
