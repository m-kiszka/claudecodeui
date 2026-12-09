import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ChatMessage, MessageBookmark } from '@/shared/types';

/**
 * Bookmarks are kept on the server per user and session. A message is named
 * by its time, row type and the start of its text, so the pin it shows must
 * survive the few seconds between a sent message's echo and its reloaded row,
 * and a quick pin-unpin must reach the server in order.
 */

let serverList: MessageBookmark[] = [];
let nextId = 1;
let failNextAdd = false;

const reply = (bookmarks: MessageBookmark[]) => ({ ok: true, status: 200, json: async () => ({ data: { bookmarks } }) });

const apiMock = {
  messageBookmarks: vi.fn(async () => reply(serverList)),
  addMessageBookmark: vi.fn(async (_sessionId: string, target: Omit<MessageBookmark, 'bookmarkId' | 'createdAt'>) => {
    if (failNextAdd) {
      failNextAdd = false;
      return { ok: false, status: 500, json: async () => ({}) };
    }
    serverList = [...serverList, { ...target, bookmarkId: nextId++, createdAt: null }];
    return reply(serverList);
  }),
  removeMessageBookmark: vi.fn(async (_sessionId: string, bookmarkId: number) => {
    serverList = serverList.filter((bookmark) => bookmark.bookmarkId !== bookmarkId);
    return reply(serverList);
  }),
};

vi.mock('@/shared/api', () => ({ api: apiMock }));

const reply1: ChatMessage = { type: 'assistant', content: 'Here is the migration plan', timestamp: '2026-12-01T10:00:05.000Z' };

async function renderBookmarks(
  sessionId: string | null = 'session-1',
  { onScreen = [] as ChatMessage[], fullTranscript = [] as ChatMessage[] } = {},
) {
  const { useMessageBookmarks } = await import('@/modules/chat/hooks/useMessageBookmarks');
  const jumpToMessage = vi.fn();
  const loadFullTranscript = vi.fn(async () => fullTranscript);
  const rendered = renderHook(
    ({ id }: { id: string | null }) => useMessageBookmarks({ sessionId: id, jumpToMessage, chatMessages: onScreen, loadFullTranscript }),
    { initialProps: { id: sessionId } },
  );
  await waitFor(() => assert.ok(apiMock.messageBookmarks.mock.calls.length > 0 || !sessionId));
  return { rendered, jumpToMessage, loadFullTranscript };
}

const settle = () => act(async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
});

beforeEach(() => {
  serverList = [];
  nextId = 1;
  failNextAdd = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('a chat with no session yet offers no bookmarks', async () => {
  const { rendered } = await renderBookmarks(null);
  assert.equal(rendered.result.current, null);
});

test('pinning shows at once and is confirmed by the server', async () => {
  const { rendered } = await renderBookmarks();
  await settle();

  act(() => rendered.result.current?.toggleBookmark(reply1));
  assert.ok(rendered.result.current?.findBookmark(reply1), 'pinned before the server answers');

  await settle();
  assert.equal(rendered.result.current?.bookmarks[0]?.bookmarkId, 1, 'the server id replaces the temporary one');
  assert.deepEqual(apiMock.addMessageBookmark.mock.calls[0]?.[1], {
    messageTimestamp: '2026-12-01T10:00:05.000Z',
    messageType: 'assistant',
    snippet: 'Here is the migration plan',
  });
});

test('unpinning right after pinning removes the bookmark the server just created', async () => {
  const { rendered } = await renderBookmarks();
  await settle();

  act(() => rendered.result.current?.toggleBookmark(reply1));
  act(() => rendered.result.current?.toggleBookmark(reply1));
  assert.equal(rendered.result.current?.findBookmark(reply1), null);

  await settle();
  assert.deepEqual(apiMock.removeMessageBookmark.mock.calls[0]?.[1], 1);
  assert.deepEqual(serverList, []);
  assert.deepEqual(rendered.result.current?.bookmarks, []);
});

test('a pin the server refuses is taken back', async () => {
  const { rendered } = await renderBookmarks();
  await settle();
  failNextAdd = true;

  act(() => rendered.result.current?.toggleBookmark(reply1));
  await settle();

  assert.deepEqual(rendered.result.current?.bookmarks, []);
});

test('the reloaded row of a pinned message still shows its pin, but another time does not', async () => {
  serverList = [{
    bookmarkId: 7, messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'assistant', snippet: 'Here is the migration plan', createdAt: null,
  }];
  const { rendered } = await renderBookmarks();
  await waitFor(() => assert.equal(rendered.result.current?.bookmarks.length, 1));

  assert.equal(rendered.result.current?.findBookmark(reply1)?.bookmarkId, 7, 'five seconds apart');
  assert.equal(rendered.result.current?.findBookmark({ ...reply1, timestamp: '2026-12-01T11:00:00.000Z' }), null);
  assert.equal(rendered.result.current?.findBookmark({ ...reply1, type: 'user' }), null);
});

test('tool calls, reasoning and markers cannot be bookmarked', async () => {
  const { rendered } = await renderBookmarks();
  const bookmarks = rendered.result.current;
  assert.equal(bookmarks?.canBookmark(reply1), true);
  assert.equal(bookmarks?.canBookmark({ ...reply1, isThinking: true }), false);
  assert.equal(bookmarks?.canBookmark({ ...reply1, type: 'tool', isToolUse: true }), false);
  assert.equal(bookmarks?.canBookmark({ ...reply1, isTaskNotification: true }), false);
  assert.equal(bookmarks?.canBookmark({ ...reply1, content: '   ' }), false);
});

test('jumping to a bookmark looks the message up by its text and time', async () => {
  serverList = [{
    bookmarkId: 7, messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'assistant', snippet: 'Here is the migration plan', createdAt: null,
  }];
  const { rendered, jumpToMessage } = await renderBookmarks();
  await waitFor(() => assert.equal(rendered.result.current?.bookmarks.length, 1));

  act(() => rendered.result.current?.jumpToBookmark(rendered.result.current.bookmarks[0]));
  assert.deepEqual(jumpToMessage.mock.calls[0]?.[0], {
    snippet: 'Here is the migration plan',
    timestamp: '2026-12-01T10:00:00.000Z',
  });
});

test('switching sessions never shows the previous session\'s bookmarks', async () => {
  serverList = [{
    bookmarkId: 7, messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'assistant', snippet: 'Here is the migration plan', createdAt: null,
  }];
  const { rendered } = await renderBookmarks();
  await waitFor(() => assert.equal(rendered.result.current?.bookmarks.length, 1));

  serverList = [];
  rendered.rerender({ id: 'session-2' });
  assert.deepEqual(rendered.result.current?.bookmarks, [], 'empty before the new list arrives');
});

// A bookmark keeps the first 200 characters; the window shows the rest.
const longText = `Here is the migration plan. ${'Back up every table first. '.repeat(12)}Then migrate.`;
const fullReply: ChatMessage = { ...reply1, content: longText };
const savedBookmark: MessageBookmark = {
  bookmarkId: 7, messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'assistant', snippet: longText.slice(0, 200), createdAt: null,
};

test('opening a bookmark finds the whole message on screen without loading anything', async () => {
  const { rendered, loadFullTranscript } = await renderBookmarks('session-1', { onScreen: [fullReply] });

  const message = await rendered.result.current?.loadBookmarkedMessage(savedBookmark);
  assert.equal(message, fullReply);
  assert.equal(loadFullTranscript.mock.calls.length, 0);
});

test('a bookmarked message older than the loaded part is found in the whole conversation', async () => {
  const { rendered, loadFullTranscript } = await renderBookmarks('session-1', { fullTranscript: [fullReply] });

  assert.equal(await rendered.result.current?.loadBookmarkedMessage(savedBookmark), fullReply);
  assert.equal(loadFullTranscript.mock.calls.length, 1);
});

test('a message no longer in the conversation is reported missing, not swapped for a neighbour', async () => {
  const neighbour: ChatMessage = { type: 'assistant', content: 'Something else entirely', timestamp: '2026-12-01T10:00:01.000Z' };
  const { rendered } = await renderBookmarks('session-1', { onScreen: [neighbour], fullTranscript: [neighbour] });

  assert.equal(await rendered.result.current?.loadBookmarkedMessage(savedBookmark), null);
});
