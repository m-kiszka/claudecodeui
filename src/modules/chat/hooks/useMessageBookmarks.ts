import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { ChatMessage, MessageBookmark, MessageBookmarksContextValue } from '@/shared/types';
import type { SearchTarget } from '@/modules/chat/utils/searchTargetLocator';

/** As much of a message's text as the server keeps to find and show it. */
const MAX_SNIPPET_LENGTH = 200;

/**
 * How far a rendered message's time may be from its bookmark's. The echo of a
 * message just sent carries the browser's clock and the reloaded row the
 * transcript's, so the two differ by a few seconds.
 */
const TIMESTAMP_TOLERANCE_MS = 2 * 60 * 1000;

type BookmarkTarget = Pick<MessageBookmark, 'messageTimestamp' | 'messageType' | 'snippet'>;

/** The fields that name a message for a bookmark, or null for rows that cannot have one. */
function readBookmarkTarget(message: ChatMessage): BookmarkTarget | null {
  if (message.type !== 'user' && message.type !== 'assistant') return null;
  if (
    message.isToolUse || message.isThinking || message.sideQuestion || message.compact
    || message.contextCleared || message.interrupted || message.isTaskNotification
  ) {
    return null;
  }
  const snippet = String(message.content || '').trim().slice(0, MAX_SNIPPET_LENGTH);
  const time = new Date(message.timestamp).getTime();
  if (!snippet || !Number.isFinite(time)) return null;
  return { messageTimestamp: new Date(time).toISOString(), messageType: message.type, snippet };
}

function findMatchingBookmark(bookmarks: MessageBookmark[], target: BookmarkTarget): MessageBookmark | null {
  const targetTime = Date.parse(target.messageTimestamp);
  let nearest: MessageBookmark | null = null;
  let nearestDistance = Infinity;
  for (const bookmark of bookmarks) {
    if (bookmark.messageType !== target.messageType || bookmark.snippet !== target.snippet) continue;
    const distance = Math.abs(Date.parse(bookmark.messageTimestamp) - targetTime);
    if (distance <= TIMESTAMP_TOLERANCE_MS && distance < nearestDistance) {
      nearest = bookmark;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * The loaded message a bookmark names: same row type and text start, nearest in
 * time. Unlike a search jump it never settles for a message that merely sits
 * near that time, so a preview cannot show the wrong text.
 */
function findBookmarkedMessage(messages: ChatMessage[], bookmark: MessageBookmark): ChatMessage | null {
  const bookmarkTime = Date.parse(bookmark.messageTimestamp);
  let nearest: ChatMessage | null = null;
  let nearestDistance = Infinity;
  for (const message of messages) {
    const target = readBookmarkTarget(message);
    if (!target || target.messageType !== bookmark.messageType || target.snippet !== bookmark.snippet) continue;
    const distance = Math.abs(Date.parse(target.messageTimestamp) - bookmarkTime);
    if (distance < nearestDistance) {
      nearest = message;
      nearestDistance = distance;
    }
  }
  return nearest;
}

const isSameTarget = (a: BookmarkTarget, b: BookmarkTarget) => (
  a.messageTimestamp === b.messageTimestamp && a.messageType === b.messageType && a.snippet === b.snippet
);

async function readBookmarks(response: Response): Promise<MessageBookmark[]> {
  if (!response.ok) throw new Error(`Message bookmarks request failed: ${response.status}`);
  const payload = await response.json() as { data?: { bookmarks?: MessageBookmark[] } };
  if (!Array.isArray(payload.data?.bookmarks)) throw new Error('Invalid message bookmarks response');
  return payload.data.bookmarks;
}

const byConversationOrder = (a: MessageBookmark, b: MessageBookmark) => (
  a.messageTimestamp.localeCompare(b.messageTimestamp)
);

type UseMessageBookmarksArgs = {
  /** The app session id; null for a chat that has not been sent yet. */
  sessionId: string | null;
  jumpToMessage: (target: SearchTarget) => void;
  /** The messages on screen now, searched first when a bookmark is opened. */
  chatMessages: ChatMessage[];
  /** Loads the whole conversation, for a bookmarked message older than the loaded part. */
  loadFullTranscript: () => Promise<ChatMessage[]>;
};

/**
 * Keeps the open session's message bookmarks in step with the server, which
 * stores them per user so they follow the user to another device.
 *
 * Changes show at once and are sent one after another, so a pin and an unpin
 * in quick succession reach the server in that order. The list shown is the
 * server's own once nothing is left in flight, which also undoes a change the
 * server refused.
 */
export function useMessageBookmarks({
  sessionId,
  jumpToMessage,
  chatMessages,
  loadFullTranscript,
}: UseMessageBookmarksArgs): MessageBookmarksContextValue | null {
  // The list the message pins and the bookmark menu render, optimistic while a
  // change is in flight. Tagged with its session so a switch shows no stale
  // list before the new one loads.
  const [shown, setShown] = useState<{ sessionId: string | null; list: MessageBookmark[] }>({ sessionId: null, list: [] });
  const bookmarks = useMemo(
    () => (shown.sessionId === sessionId ? shown.list : []),
    [sessionId, shown],
  );
  const sessionIdRef = useRef(sessionId);
  // The server's latest list for the session, which an in-flight change is resolved against.
  const confirmedRef = useRef<MessageBookmark[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingCountRef = useRef(0);
  const nextTemporaryIdRef = useRef(-1);
  // Read through a ref: the context must not change with every streamed token,
  // or every message row would re-render with it.
  const chatMessagesRef = useRef(chatMessages);
  useEffect(() => {
    chatMessagesRef.current = chatMessages;
  }, [chatMessages]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
    confirmedRef.current = [];
    if (!sessionId) return undefined;

    const controller = new AbortController();
    api.messageBookmarks(sessionId, { signal: controller.signal })
      .then(readBookmarks)
      .then((list) => {
        if (sessionIdRef.current !== sessionId) return;
        confirmedRef.current = list;
        if (pendingCountRef.current === 0) setShown({ sessionId, list });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error('Failed to load message bookmarks:', error);
      });
    return () => controller.abort();
  }, [sessionId]);

  const enqueue = useCallback((sendChange: (forSessionId: string) => Promise<Response> | null) => {
    const forSessionId = sessionIdRef.current;
    if (!forSessionId) return;
    pendingCountRef.current += 1;
    queueRef.current = queueRef.current.then(async () => {
      try {
        // Built when its turn comes, so it sees the ids of the changes before it.
        const request = sendChange(forSessionId);
        if (!request) return;
        const list = await readBookmarks(await request);
        if (sessionIdRef.current === forSessionId) confirmedRef.current = list;
      } catch (error) {
        console.error('Failed to save a message bookmark:', error);
      } finally {
        pendingCountRef.current -= 1;
        if (pendingCountRef.current === 0 && sessionIdRef.current === forSessionId) {
          setShown({ sessionId: forSessionId, list: confirmedRef.current });
        }
      }
    });
  }, []);

  const removeBookmark = useCallback((bookmark: MessageBookmark) => {
    const forSessionId = sessionIdRef.current;
    setShown((current) => ({
      sessionId: forSessionId,
      list: (current.sessionId === forSessionId ? current.list : [])
        .filter((candidate) => candidate.bookmarkId !== bookmark.bookmarkId),
    }));
    enqueue((forSessionId) => {
      // An optimistic add has a temporary id until the server confirms it.
      const confirmed = bookmark.bookmarkId > 0
        ? bookmark
        : confirmedRef.current.find((candidate) => isSameTarget(candidate, bookmark));
      return confirmed ? api.removeMessageBookmark(forSessionId, confirmed.bookmarkId) : null;
    });
  }, [enqueue]);

  const findBookmark = useCallback((message: ChatMessage) => {
    const target = readBookmarkTarget(message);
    return target ? findMatchingBookmark(bookmarks, target) : null;
  }, [bookmarks]);

  const canBookmark = useCallback((message: ChatMessage) => readBookmarkTarget(message) !== null, []);

  const toggleBookmark = useCallback((message: ChatMessage) => {
    const target = readBookmarkTarget(message);
    if (!target) return;
    const existing = findMatchingBookmark(bookmarks, target);
    if (existing) {
      removeBookmark(existing);
      return;
    }
    const optimistic: MessageBookmark = { ...target, bookmarkId: nextTemporaryIdRef.current, createdAt: null };
    nextTemporaryIdRef.current -= 1;
    const forSessionId = sessionIdRef.current;
    setShown((current) => ({
      sessionId: forSessionId,
      list: [...(current.sessionId === forSessionId ? current.list : []), optimistic].sort(byConversationOrder),
    }));
    enqueue((forSessionId) => api.addMessageBookmark(forSessionId, target));
  }, [bookmarks, enqueue, removeBookmark]);

  const jumpToBookmark = useCallback((bookmark: MessageBookmark) => {
    jumpToMessage({ snippet: bookmark.snippet, timestamp: bookmark.messageTimestamp });
  }, [jumpToMessage]);

  const loadBookmarkedMessage = useCallback(async (bookmark: MessageBookmark) => (
    findBookmarkedMessage(chatMessagesRef.current, bookmark)
    ?? findBookmarkedMessage(await loadFullTranscript(), bookmark)
  ), [loadFullTranscript]);

  return useMemo(() => (sessionId ? {
    bookmarks,
    findBookmark,
    canBookmark,
    toggleBookmark,
    removeBookmark,
    jumpToBookmark,
    loadBookmarkedMessage,
  } : null), [bookmarks, canBookmark, findBookmark, jumpToBookmark, loadBookmarkedMessage, removeBookmark, sessionId, toggleBookmark]);
}
