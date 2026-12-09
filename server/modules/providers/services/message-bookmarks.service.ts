import { messageBookmarksDb, sessionsDb } from '@/modules/database/index.js';
import type { MessageBookmarkInput, MessageBookmarkRecord } from '@/shared/index.js';
import { AppError } from '@/shared/index.js';

/** The bookmark summary the chat's bookmark list renders. */
type MessageBookmarkListItem = {
  bookmarkId: number;
  messageTimestamp: string;
  messageType: string;
  snippet: string;
  createdAt: string | null;
};

function toListItem(record: MessageBookmarkRecord): MessageBookmarkListItem {
  return {
    bookmarkId: record.bookmark_id,
    messageTimestamp: record.message_timestamp,
    messageType: record.message_type,
    snippet: record.snippet,
    createdAt: record.created_at,
  };
}

/** Used by the providers routes for the chat's per-session message bookmarks. */
export const messageBookmarksService = {
  listBookmarks(userId: number, sessionId: string): MessageBookmarkListItem[] {
    return messageBookmarksDb.list(userId, sessionId).map(toListItem);
  },

  /** Returns the session's whole list, so the client never merges a reply by hand. */
  addBookmark(userId: number, sessionId: string, bookmark: MessageBookmarkInput): MessageBookmarkListItem[] {
    // The foreign key would refuse an unknown session too, but as a 500.
    if (!sessionsDb.getSessionById(sessionId)) {
      throw new AppError('Session was not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
    }
    messageBookmarksDb.add(userId, sessionId, bookmark);
    return this.listBookmarks(userId, sessionId);
  },

  /** Removing a bookmark that is already gone is not an error: two tabs may both remove it. */
  removeBookmark(userId: number, sessionId: string, bookmarkId: number): MessageBookmarkListItem[] {
    messageBookmarksDb.remove(userId, sessionId, bookmarkId);
    return this.listBookmarks(userId, sessionId);
  },
};
