import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';

import { sessionsDb } from '@/modules/database/index.js';
import { claudeShellSessions } from '@/modules/providers/services/claude-shell-sessions.service.js';
import {
  buildLookupMap,
  extractFirstValidJsonlData,
  extractLastValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  normalizeSessionName,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

/** How many leading rows may come before a cleared conversation's `/clear`. */
const CLEAR_COMMAND_SCAN_ROWS = 12;
const CLEAR_COMMAND_TAG = /<command-name>\/(clear|reset|new)<\/command-name>/;

/** The name Claude gives a project's folder under ~/.claude/projects. */
function encodeProjectFolderName(projectPath: string): string {
  return projectPath.replace(/[^A-Za-z0-9]/g, '-');
}

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
};

/**
 * Session indexer for Claude transcript artifacts.
 */
export class ClaudeSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'claude' as const;
  private readonly claudeHome = path.join(os.homedir(), '.claude');

  /**
   * Returns true when a JSONL file is a subagent transcript or tool result
   * rather than a top-level session.
   *
   * Claude stores subagent transcripts under a `subagents/` directory and
   * tool results under a `tool-results/` directory, e.g.
   * `~/.claude/projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl`.
   * Those files repeat the parent session's `sessionId`, so indexing them as
   * standalone sessions overwrites the parent row's `jsonl_path` and corrupts
   * the main session record. The recursive scan in `synchronize()` reaches
   * them, so both entry points must skip them.
   */
  private isSubagentTranscript(filePath: string): boolean {
    const pathParts = path.normalize(filePath).split(path.sep);
    return pathParts.includes('subagents') || pathParts.includes('tool-results');
  }

  /**
   * Scans ~/.claude/projects and upserts discovered sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    const nameMap = await buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
    const files = await findFilesRecursivelyCreatedAfter(
      path.join(this.claudeHome, 'projects'),
      '.jsonl',
      since ?? null
    );

    let processed = 0;
    for (const filePath of files) {
      if (this.isSubagentTranscript(filePath)) {
        continue;
      }

      const parsed = await this.processSessionFile(filePath, nameMap);
      if (!parsed || (await this.isOlderCopy(parsed.sessionId, filePath))) {
        continue;
      }

      const timestamps = await readFileTimestamps(filePath);
      sessionsDb.createSession(
        parsed.sessionId,
        this.provider,
        parsed.projectPath,
        parsed.sessionName,
        timestamps.createdAt,
        timestamps.updatedAt,
        filePath
      );
      processed += 1;
    }

    return processed;
  }

  /**
   * Parses and upserts one Claude session JSONL file.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith('.jsonl')) {
      return null;
    }
    if (this.isSubagentTranscript(filePath)) {
      return null;
    }

    const nameMap = await buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
    const parsed = await this.processSessionFile(filePath, nameMap);
    if (!parsed || (await this.isOlderCopy(parsed.sessionId, filePath))) {
      return null;
    }

    const continuedSessionId = await this.continueClearedShellSession(filePath, parsed);
    if (continuedSessionId) {
      return continuedSessionId;
    }

    const timestamps = await readFileTimestamps(filePath);
    return sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath
    );
  }

  /**
   * Moves a session onto the transcript a `/clear` in its Shell tab started.
   *
   * The CLI begins a cleared conversation in a new file that names no parent,
   * so left alone it would show up as an unrelated session. When the file is
   * new to the index, opens with the clear command, and a Shell tab in the same
   * project just had a clear typed into it, the session that tab belongs to
   * takes the file over and keeps the old one as an earlier part.
   */
  private async continueClearedShellSession(filePath: string, parsed: ParsedSession): Promise<string | null> {
    if (sessionsDb.getSessionByProviderSessionId(parsed.sessionId) ?? sessionsDb.getSessionById(parsed.sessionId)) {
      return null;
    }
    if (!(await this.startsWithClearCommand(filePath))) {
      return null;
    }

    const sessionId = claudeShellSessions.claimClearedSession(parsed.projectPath);
    const session = sessionId ? sessionsDb.getSessionById(sessionId) : null;
    if (!session || session.provider !== this.provider) {
      return null;
    }

    if (session.provider_session_id && session.provider_session_id !== parsed.sessionId) {
      sessionsDb.markProviderSessionSuperseded({
        providerSessionId: session.provider_session_id,
        provider: this.provider,
        sessionId: session.session_id,
        jsonlPath: session.jsonl_path,
        reason: 'context_cleared',
      });
    }
    sessionsDb.repointSessionToProviderSession(session.session_id, {
      providerSessionId: parsed.sessionId,
      jsonlPath: filePath,
    });

    return session.session_id;
  }

  /**
   * True when the session is already indexed from another transcript file of
   * the same session that is newer. Copying a project's folder under
   * ~/.claude/projects after renaming the project leaves two files with one
   * session id; the old copy must not take the session back to the old folder.
   */
  private async isOlderCopy(sessionId: string, filePath: string): Promise<boolean> {
    const existing = sessionsDb.getSessionByProviderSessionId(sessionId);
    const indexedPath = existing?.jsonl_path;
    if (!indexedPath || path.resolve(indexedPath) === path.resolve(filePath)) {
      return false;
    }
    try {
      const [indexed, candidate] = await Promise.all([stat(indexedPath), stat(filePath)]);
      return indexed.mtimeMs > candidate.mtimeMs;
    } catch {
      // The indexed file is gone: this copy takes over.
      return false;
    }
  }

  /**
   * The folder a session belongs to: the working directory of its latest row,
   * so a session continued after its project folder was renamed follows the
   * folder. When that folder no longer exists, a folder next to it whose
   * encoded name matches the transcript's folder under ~/.claude/projects
   * (where the transcript was moved after renaming) is taken instead.
   */
  private async resolveProjectPath(filePath: string, firstCwd: string): Promise<string> {
    const lastCwd = await extractLastValidJsonlData(filePath, (rawData) => {
      const cwd = (rawData as Record<string, unknown>).cwd;
      return typeof cwd === 'string' && cwd ? cwd : null;
    });
    const projectPath = lastCwd ?? firstCwd;
    if (existsSync(projectPath)) {
      return projectPath;
    }

    const folderName = path.basename(path.dirname(filePath));
    if (folderName === encodeProjectFolderName(projectPath)) {
      return projectPath;
    }
    const parent = path.dirname(projectPath);
    try {
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        const candidate = path.join(parent, entry.name);
        if (entry.isDirectory() && encodeProjectFolderName(candidate) === folderName) {
          return candidate;
        }
      }
    } catch {
      // The parent folder is gone too; keep the recorded path.
    }
    return projectPath;
  }

  private async startsWithClearCommand(filePath: string): Promise<boolean> {
    try {
      const content = await readFile(filePath, 'utf8');
      const leadingRows = content.split(/\r?\n/, CLEAR_COMMAND_SCAN_ROWS);
      return leadingRows.some((row) => CLEAR_COMMAND_TAG.test(row));
    } catch {
      return false;
    }
  }

  /**
   * Extracts session metadata from one Claude JSONL session file.
   */
  private async processSessionFile(
    filePath: string,
    nameMap: Map<string, string>
  ): Promise<ParsedSession | null> {
    const parsed = await extractFirstValidJsonlData(filePath, (rawData) => {
      const data = rawData as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
      const projectPath = typeof data.cwd === 'string' ? data.cwd : undefined;

      if (!sessionId || !projectPath) {
        return null;
      }

      return {
        sessionId,
        projectPath,
      };
    });

    if (!parsed) {
      return null;
    }
    parsed.projectPath = await this.resolveProjectPath(filePath, parsed.projectPath);

    // A transcript a session's context was cleared off stays on disk as an
    // earlier part of that conversation. Re-indexing it would list it as a
    // session of its own — and for a session discovered from disk, whose app
    // id is that transcript's id, it would hand the row back to the context
    // the user cleared.
    if (sessionsDb.isProviderSessionSuperseded(parsed.sessionId, this.provider)) {
      // Cleared before this file was ever indexed: its path is not on record
      // yet, and the history reader needs it to show that part.
      sessionsDb.recordSupersededTranscriptPath(parsed.sessionId, this.provider, filePath);
      return null;
    }

    // App-created sessions are keyed by an app id, so disk-discovered provider
    // ids must be resolved through the provider-id mapping first.
    const existingSession = sessionsDb.getSessionByProviderSessionId(parsed.sessionId)
      ?? sessionsDb.getSessionById(parsed.sessionId);
    const existingSessionName = existingSession?.custom_name;
    if (existingSessionName && existingSessionName !== 'Untitled Claude Session') {
      return {
        ...parsed,
        sessionName: normalizeSessionName(existingSessionName, 'Untitled Claude Session'),
      };
    }

    let sessionName = await this.extractSessionTitle(filePath, parsed.sessionId);
    if (!sessionName) {
      sessionName = nameMap.get(parsed.sessionId);
    }

    return {
      ...parsed,
      sessionName: normalizeSessionName(sessionName, 'Untitled Claude Session'),
    };
  }

  /**
   * Returns the best available title for one session from its transcript.
   *
   * Scans forward keeping the last match of each event type, then prefers
   * `custom-title` (a manual `/rename`) over `ai-title` over `last-prompt`.
   * Claude writes `custom-title` immediately before `ai-title`, so a reverse
   * scan that returns its first hit would always lose the manual rename.
   *
   * Returns undefined on a missing or unreadable file so sync can continue.
   */
  private async extractSessionTitle(
    filePath: string,
    sessionId: string
  ): Promise<string | undefined> {
    try {
      const content = await readFile(filePath, 'utf8');
      const lines = content.split(/\r?\n/);

      let foundCustomTitle: string | undefined;
      let foundAiTitle: string | undefined;
      let foundLastPrompt: string | undefined;

      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]?.trim();
        if (!line) {
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }

        const data = parsed as Record<string, unknown>;
        const eventType = typeof data.type === 'string' ? data.type : undefined;
        const eventSessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;

        if (eventSessionId !== sessionId) {
          continue;
        }

        if (eventType === 'custom-title') {
          const title = typeof data.customTitle === 'string' ? data.customTitle : undefined;
          if (title?.trim()) {
            foundCustomTitle = title;
          }
        } else if (eventType === 'ai-title') {
          const title = typeof data.aiTitle === 'string' ? data.aiTitle : undefined;
          if (title?.trim()) {
            foundAiTitle = title;
          }
        } else if (eventType === 'last-prompt') {
          const prompt = typeof data.lastPrompt === 'string' ? data.lastPrompt : undefined;
          if (prompt?.trim()) {
            foundLastPrompt = prompt;
          }
        }
      }

      return foundCustomTitle || foundAiTitle || foundLastPrompt;
    } catch {
      // Ignore missing/unreadable files so sync can continue.
    }

    return undefined;
  }
}
