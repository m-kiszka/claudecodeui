import { getConnection } from '@/modules/database/connection.js';
import type { MessageBookmarkInput, MessageBookmarkRecord } from '@/shared/index.js';

/** Providers uses this repository to persist each authenticated user's bookmarked chat messages. */
export const messageBookmarksDb = {
  /** A session's bookmarks in conversation order, oldest message first. */
  list(userId: number, sessionId: string): MessageBookmarkRecord[] {
    return getConnection().prepare(`
      SELECT bookmark_id, session_id, message_timestamp, message_type, snippet, created_at
      FROM message_bookmarks
      WHERE user_id = ? AND session_id = ?
      ORDER BY message_timestamp ASC, bookmark_id ASC
    `).all(userId, sessionId) as MessageBookmarkRecord[];
  },

  /** Bookmarking a message twice keeps the one bookmark it already has. */
  add(userId: number, sessionId: string, bookmark: MessageBookmarkInput): void {
    getConnection().prepare(`
      INSERT INTO message_bookmarks (user_id, session_id, message_timestamp, message_type, snippet)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, session_id, message_timestamp, message_type, snippet) DO NOTHING
    `).run(userId, sessionId, bookmark.messageTimestamp, bookmark.messageType, bookmark.snippet);
  },

  /** Scoped to the user and session, so an id from another session removes nothing. */
  remove(userId: number, sessionId: string, bookmarkId: number): void {
    getConnection().prepare(
      'DELETE FROM message_bookmarks WHERE user_id = ? AND session_id = ? AND bookmark_id = ?',
    ).run(userId, sessionId, bookmarkId);
  },
};
