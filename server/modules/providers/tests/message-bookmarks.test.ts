import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type Request, type Response, type NextFunction } from 'express';

import { closeConnection, initializeDatabase, sessionsDb, userDb } from '@/modules/database/index.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import { AppError } from '@/shared/index.js';

type BookmarkReply = { data: { bookmarks: Array<{ bookmarkId: number; messageTimestamp: string; messageType: string; snippet: string }> } };

async function withServer(run: (baseUrl: string, userId: number, otherUserId: number) => Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'message-bookmarks-routes-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  const userId = Number(userDb.createUser('bookmark-owner', 'unused-test-hash').id);
  const otherUserId = Number(userDb.createUser('another-owner', 'unused-test-hash').id);
  sessionsDb.createAppSession('chat-1', 'claude', '/workspace/bookmarks', 'Bookmarked chat');
  const app = express().use(express.json());
  app.use((req, _res, next) => {
    (req as Request & { user: { id: number } }).user = { id: Number(req.get('x-test-user')) };
    next();
  });
  app.use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const appError = error instanceof AppError ? error : new AppError(String(error));
    res.status(appError.statusCode).json({ error: { code: appError.code } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/providers/sessions`, userId, otherUserId);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

const post = (url: string, userId: number, body: unknown) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-test-user': String(userId) },
  body: JSON.stringify(body),
});

test('a bookmark is added for the signed-in user, listed, and removed', async () => {
  await withServer(async (baseUrl, userId, otherUserId) => {
    const added = await post(`${baseUrl}/chat-1/bookmarks`, userId, {
      messageTimestamp: '2026-12-01T10:00:00+01:00',
      messageType: 'assistant',
      snippet: `  ${'x'.repeat(300)}  `,
    });
    assert.equal(added.status, 200);
    const { data } = await added.json() as BookmarkReply;
    assert.equal(data.bookmarks.length, 1);
    assert.equal(data.bookmarks[0].messageTimestamp, '2026-12-01T09:00:00.000Z', 'stored as UTC ISO');
    assert.equal(data.bookmarks[0].snippet.length, 200, 'trimmed and bounded');

    const othersList = await fetch(`${baseUrl}/chat-1/bookmarks`, { headers: { 'x-test-user': String(otherUserId) } });
    assert.deepEqual(((await othersList.json()) as BookmarkReply).data.bookmarks, []);

    const removed = await fetch(`${baseUrl}/chat-1/bookmarks/${data.bookmarks[0].bookmarkId}`, {
      method: 'DELETE', headers: { 'x-test-user': String(userId) },
    });
    assert.equal(removed.status, 200);
    assert.deepEqual(((await removed.json()) as BookmarkReply).data.bookmarks, []);
  });
});

test('invalid bookmarks and unknown sessions are refused', async () => {
  await withServer(async (baseUrl, userId) => {
    const valid = { messageTimestamp: '2026-12-01T10:00:00Z', messageType: 'user', snippet: 'Plan the migration' };
    assert.equal((await post(`${baseUrl}/chat-1/bookmarks`, userId, { ...valid, messageTimestamp: 'yesterday' })).status, 400);
    assert.equal((await post(`${baseUrl}/chat-1/bookmarks`, userId, { ...valid, messageType: 'tool' })).status, 400);
    assert.equal((await post(`${baseUrl}/chat-1/bookmarks`, userId, { ...valid, snippet: '   ' })).status, 400);
    assert.equal((await post(`${baseUrl}/missing/bookmarks`, userId, valid)).status, 404);
    const badId = await fetch(`${baseUrl}/chat-1/bookmarks/abc`, { method: 'DELETE', headers: { 'x-test-user': String(userId) } });
    assert.equal(badId.status, 400);
  });
});
