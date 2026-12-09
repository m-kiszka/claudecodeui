import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import MessageBookmarksMenu from '@/modules/chat/transcript/MessageBookmarksMenu';
import { MessageBookmarksContext } from '@/modules/chat/context/MessageBookmarksContext';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage, MessageBookmark, MessageBookmarksContextValue } from '@/shared/types';

/**
 * A text message carries a pin that adds it to the conversation's bookmark
 * list; the list in the header takes the user back to a bookmarked message.
 */

const userTurn: ChatMessage = { type: 'user', content: 'Plan the database migration', timestamp: '2026-12-01T10:00:00.000Z' };
const bookmark: MessageBookmark = {
  bookmarkId: 3, messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'user', snippet: 'Plan the database migration', createdAt: null,
};

function createContextValue(bookmarks: MessageBookmark[]): MessageBookmarksContextValue {
  return {
    bookmarks,
    findBookmark: (message) => (bookmarks.length > 0 && message.content === bookmark.snippet ? bookmark : null),
    canBookmark: (message) => message.type === 'user' || message.type === 'assistant',
    toggleBookmark: vi.fn(),
    removeBookmark: vi.fn(),
    jumpToBookmark: vi.fn(),
    loadBookmarkedMessage: vi.fn(async () => ({ ...userTurn, content: 'Plan the database migration\n\nStart with the users table.' })),
  };
}

const renderWith = (value: MessageBookmarksContextValue | null) => render(
  <UiPreferencesProvider>
    <MessageBookmarksContext.Provider value={value}>
      <MessageBookmarksMenu />
      <MessageComponent message={userTurn} prevMessage={null} createDiff={() => []} provider="claude" />
    </MessageBookmarksContext.Provider>
  </UiPreferencesProvider>,
);

afterEach(cleanup);

test('the pin on a message bookmarks it', () => {
  const value = createContextValue([]);
  renderWith(value);

  fireEvent.click(screen.getByRole('button', { name: 'Bookmark this message' }));
  assert.equal((value.toggleBookmark as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], userTurn);
  assert.equal(screen.queryByRole('button', { name: /Bookmarked messages/ }), null, 'no list without bookmarks');
});

test('a bookmarked message shows a pressed pin, and the list jumps to it and removes it', () => {
  const value = createContextValue([bookmark]);
  renderWith(value);

  assert.equal(screen.getByRole('button', { name: 'Remove bookmark' }).getAttribute('aria-pressed'), 'true');

  fireEvent.click(screen.getByRole('button', { name: 'Bookmarked messages (1)' }));
  const list = screen.getByRole('dialog', { name: 'Bookmarks' });
  fireEvent.click(list.querySelector('button[aria-label="Go to message"]') as HTMLElement);
  assert.equal((value.jumpToBookmark as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], bookmark);
  assert.equal(screen.queryByRole('dialog'), null, 'the list closes on the jump');

  fireEvent.click(screen.getByRole('button', { name: 'Bookmarked messages (1)' }));
  const removeInList = screen.getByRole('dialog').querySelector('button[aria-label="Remove bookmark"]') as HTMLElement;
  fireEvent.click(removeInList);
  assert.equal((value.removeBookmark as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], bookmark);
});

test('outside a live session, such as an export, there is no pin', () => {
  renderWith(null);
  assert.equal(screen.queryByRole('button', { name: 'Bookmark this message' }), null);
});

test('the text in the list can be selected without jumping, and a plain click still jumps', () => {
  const value = createContextValue([bookmark]);
  renderWith(value);
  fireEvent.click(screen.getByRole('button', { name: 'Bookmarked messages (1)' }));
  const text = screen.getByRole('dialog').querySelector('li span.line-clamp-2') as HTMLElement;
  const jumps = value.jumpToBookmark as ReturnType<typeof vi.fn>;

  const range = document.createRange();
  range.selectNodeContents(text);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent.click(text);
  assert.equal(jumps.mock.calls.length, 0, 'ending a selection does not jump');
  assert.ok(screen.getByRole('dialog'), 'the list stays open');

  window.getSelection()?.removeAllRanges();
  fireEvent.click(text);
  assert.equal(jumps.mock.calls.length, 1);
});

test('a bookmark opens in a window with the whole message, which can go to it', async () => {
  const value = createContextValue([bookmark]);
  renderWith(value);
  fireEvent.click(screen.getByRole('button', { name: 'Bookmarked messages (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open in a window' }));

  const preview = await screen.findByRole('dialog', { name: 'Bookmarked message' });
  await waitFor(() => assert.match(preview.textContent ?? '', /Start with the users table/));
  assert.equal(screen.queryByRole('dialog', { name: 'Bookmarks' }), null, 'the list closed behind it');

  fireEvent.click(screen.getByRole('button', { name: 'Go to message' }));
  assert.equal((value.jumpToBookmark as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], bookmark);
  assert.equal(screen.queryByRole('dialog', { name: 'Bookmarked message' }), null, 'the window closes on the jump');
});
