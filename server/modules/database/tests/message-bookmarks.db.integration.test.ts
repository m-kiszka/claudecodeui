import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { messageBookmarksDb } from '@/modules/database/repositories/message-bookmarks.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
import { userDb } from '@/modules/database/repositories/users.js';

async function withDatabase(run: (userId: number, otherUserId: number) => void): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'message-bookmarks-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  try {
    await initializeDatabase();
    const userId = Number(userDb.createUser('bookmark-owner', 'unused-test-hash').id);
    const otherUserId = Number(userDb.createUser('other-owner', 'unused-test-hash').id);
    sessionsDb.createAppSession('session-a', 'claude', '/workspace/one', 'Session A');
    sessionsDb.createAppSession('session-b', 'claude', '/workspace/one', 'Session B');
    run(userId, otherUserId);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

const later = { messageTimestamp: '2026-12-01T10:05:00.000Z', messageType: 'assistant', snippet: 'Here is the plan' };
const earlier = { messageTimestamp: '2026-12-01T10:00:00.000Z', messageType: 'user', snippet: 'Plan the migration' };

test('bookmarks list in conversation order, scoped to user and session, and add idempotently', async () => {
  await withDatabase((userId, otherUserId) => {
    messageBookmarksDb.add(userId, 'session-a', later);
    messageBookmarksDb.add(userId, 'session-a', earlier);
    messageBookmarksDb.add(userId, 'session-a', later);

    assert.deepEqual(messageBookmarksDb.list(userId, 'session-a').map((row) => row.snippet), ['Plan the migration', 'Here is the plan']);
    assert.deepEqual(messageBookmarksDb.list(userId, 'session-b'), []);
    assert.deepEqual(messageBookmarksDb.list(otherUserId, 'session-a'), []);
  });
});

test('two parts of one reply with the same timestamp are separate bookmarks', async () => {
  await withDatabase((userId) => {
    messageBookmarksDb.add(userId, 'session-a', later);
    messageBookmarksDb.add(userId, 'session-a', { ...later, snippet: 'And a second part' });

    assert.equal(messageBookmarksDb.list(userId, 'session-a').length, 2);
  });
});

test('removal is scoped to its session, and deleting the session or user cascades', async () => {
  await withDatabase((userId) => {
    messageBookmarksDb.add(userId, 'session-a', earlier);
    messageBookmarksDb.add(userId, 'session-b', earlier);
    const [bookmarkA] = messageBookmarksDb.list(userId, 'session-a');

    messageBookmarksDb.remove(userId, 'session-b', bookmarkA.bookmark_id);
    assert.equal(messageBookmarksDb.list(userId, 'session-a').length, 1, 'an id from another session removes nothing');
    messageBookmarksDb.remove(userId, 'session-a', bookmarkA.bookmark_id);
    assert.deepEqual(messageBookmarksDb.list(userId, 'session-a'), []);

    getConnection().prepare('DELETE FROM sessions WHERE session_id = ?').run('session-b');
    assert.deepEqual(getConnection().prepare('SELECT * FROM message_bookmarks').all(), []);

    messageBookmarksDb.add(userId, 'session-a', earlier);
    getConnection().prepare('DELETE FROM users WHERE id = ?').run(userId);
    assert.deepEqual(getConnection().prepare('SELECT * FROM message_bookmarks').all(), []);
  });
});

test('a rewritten session id carries its bookmarks along', async () => {
  await withDatabase((userId) => {
    messageBookmarksDb.add(userId, 'session-a', earlier);
    getConnection().prepare("UPDATE sessions SET session_id = 'session-a2' WHERE session_id = 'session-a'").run();

    assert.equal(messageBookmarksDb.list(userId, 'session-a2').length, 1);
  });
});
