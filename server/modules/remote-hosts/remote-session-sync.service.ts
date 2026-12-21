import fs from 'node:fs/promises';
import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { formatRemoteProjectPath } from '@/modules/remote-hosts/project-location.js';
import {
  downloadRemoteFile,
  listRemoteDirectory,
  normalizeRemotePath,
  withRemoteSftp,
  type RemoteFileEntry,
} from '@/modules/remote-hosts/remote-files.service.js';
import { getDiscoveredRemoteTranscriptPath } from '@/modules/remote-hosts/remote-transcript.service.js';
import type { SshConnectionTarget } from '@/modules/remote-hosts/ssh-transport.service.js';

const CLAUDE_PROJECTS_DIR = '~/.claude/projects';
const MAX_PROJECT_DIRECTORIES = 1_000;
const MAX_SESSION_FILES = 5_000;
const MAX_SINGLE_TRANSCRIPT_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const MAX_PARSE_BYTES = 2 * 1024 * 1024;
const MAX_TITLE_LENGTH = 120;
const SYNC_COOLDOWN_MS = 30_000;
const SKIPPED_DIRECTORY_NAMES = new Set(['subagents', 'tool-results']);

/** What one remote Claude-project scan found and persisted. */
export type RemoteSessionSyncResult = {
  hostId: string;
  hostName: string;
  projects: number;
  sessions: number;
  downloaded: number;
  skipped: number;
  errors: number;
};

type RemoteTranscriptFile = {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
};

type ParsedRemoteSession = {
  sessionId: string;
  cwd: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
};

const inFlightSyncs = new Map<string, Promise<RemoteSessionSyncResult>>();
const lastSyncAt = new Map<string, number>();

function emptyResult(hostId: string, hostName: string): RemoteSessionSyncResult {
  return { hostId, hostName, projects: 0, sessions: 0, downloaded: 0, skipped: 0, errors: 0 };
}

function normalizeTitle(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Extracts the visible text of a Claude user-message content payload. */
function readUserMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((block) => {
      const record = asRecord(block);
      return record && record.type === 'text' && typeof record.text === 'string'
        ? record.text
        : '';
    })
    .filter(Boolean)
    .join(' ');
}

/**
 * Reads one mirrored Claude transcript and extracts the project, session id and
 * display title. Large files are read as a head + tail window: titles live at
 * the end of a transcript, while `cwd`/`sessionId` live near the start.
 */
async function parseSessionFile(filePath: string): Promise<ParsedRemoteSession | null> {
  const stats = await fs.stat(filePath);
  let text: string;

  if (stats.size <= MAX_PARSE_BYTES * 2) {
    text = await fs.readFile(filePath, 'utf8');
  } else {
    const handle = await fs.open(filePath, 'r');
    try {
      const head = Buffer.alloc(MAX_PARSE_BYTES);
      const headRead = await handle.read(head, 0, MAX_PARSE_BYTES, 0);
      const tail = Buffer.alloc(MAX_PARSE_BYTES);
      const tailRead = await handle.read(
        tail,
        0,
        MAX_PARSE_BYTES,
        Math.max(0, stats.size - MAX_PARSE_BYTES),
      );
      text = `${head.subarray(0, headRead.bytesRead).toString('utf8')}\n`
        + tail.subarray(0, tailRead.bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  }

  let sessionId = '';
  let cwd = '';
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let lastPrompt: string | undefined;
  let firstUserText: string | undefined;
  let firstTimestamp: string | null = null;
  let lastTimestamp: string | null = null;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(JSON.parse(line));
    } catch {
      // A large event may be split at the head/tail boundary; other rows still
      // carry the metadata we need.
      continue;
    }
    if (!parsed) {
      continue;
    }

    const rowSessionId = typeof parsed.sessionId === 'string'
      ? parsed.sessionId
      : typeof parsed.session_id === 'string'
        ? parsed.session_id
        : '';
    if (rowSessionId) {
      sessionId = rowSessionId;
    }
    if (!cwd && typeof parsed.cwd === 'string') {
      cwd = parsed.cwd;
    }
    if (typeof parsed.timestamp === 'string') {
      firstTimestamp ??= parsed.timestamp;
      lastTimestamp = parsed.timestamp;
    }

    const type = typeof parsed.type === 'string' ? parsed.type : '';
    if (type === 'custom-title' && typeof parsed.customTitle === 'string') {
      customTitle = parsed.customTitle;
    } else if (type === 'ai-title' && typeof parsed.aiTitle === 'string') {
      aiTitle = parsed.aiTitle;
    } else if (type === 'last-prompt' && typeof parsed.lastPrompt === 'string') {
      lastPrompt = parsed.lastPrompt;
    } else if (type === 'user' && !firstUserText) {
      const message = asRecord(parsed.message);
      const content = message?.content;
      const visible = readUserMessageText(content);
      // Tool results and slash-command wrappers are not useful titles.
      if (visible && !visible.startsWith('<') && !visible.startsWith('[Request interrupted')) {
        firstUserText = visible;
      }
    }
  }

  if (!sessionId) {
    sessionId = path.basename(filePath, '.jsonl');
  }
  if (!cwd || !cwd.startsWith('/')) {
    return null;
  }

  const mtime = stats.mtime.toISOString();
  return {
    sessionId,
    cwd,
    title: normalizeTitle(customTitle || aiTitle || lastPrompt || firstUserText || 'Untitled Claude Session'),
    createdAt: firstTimestamp ?? mtime,
    updatedAt: lastTimestamp ?? mtime,
  };
}

function collectSessionFiles(entries: RemoteFileEntry[]): RemoteTranscriptFile[] {
  const files: RemoteTranscriptFile[] = [];
  for (const entry of entries) {
    if (entry.type === 'file' && entry.name.endsWith('.jsonl')) {
      files.push({ path: entry.path, name: entry.name, size: entry.size, mtimeMs: entry.mtimeMs });
    }
    // Session directories hold subagent/tool-result transcripts; the main
    // transcript is the sibling `<session>.jsonl`, which the branch above
    // already collected. Do not descend into them.
  }
  return files;
}

async function runSync(
  target: SshConnectionTarget,
  hostId: string,
  hostName: string,
): Promise<RemoteSessionSyncResult> {
  const result = emptyResult(hostId, hostName);
  const projectsRoot = await normalizeRemotePath(target, CLAUDE_PROJECTS_DIR).catch(() => null);
  if (!projectsRoot) {
    return result;
  }

  const seenProjects = new Set<string>();

  await withRemoteSftp(target, async (sftp) => {
    const projectEntries = await listRemoteDirectory(target, projectsRoot, sftp).catch(() => []);
    const projectDirs = projectEntries
      .filter((entry) => entry.type === 'directory' && !SKIPPED_DIRECTORY_NAMES.has(entry.name))
      .slice(0, MAX_PROJECT_DIRECTORIES);

    const files: RemoteTranscriptFile[] = [];
    for (const projectDir of projectDirs) {
      const entries = await listRemoteDirectory(target, projectDir.path, sftp).catch(() => []);
      files.push(...collectSessionFiles(entries));
    }

    const uniqueFiles = [...new Map(files.map((file) => [file.path, file])).values()]
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
      .slice(0, MAX_SESSION_FILES);

    let totalBytes = 0;
    for (const file of uniqueFiles) {
      if (file.size > MAX_SINGLE_TRANSCRIPT_BYTES) {
        result.skipped += 1;
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_DOWNLOAD_BYTES) {
        result.skipped += 1;
        continue;
      }

      const localPath = getDiscoveredRemoteTranscriptPath(hostId, file.name);
      const localStats = await fs.stat(localPath).catch(() => null);
      const upToDate = localStats !== null
        && localStats.size === file.size
        && localStats.mtimeMs >= file.mtimeMs;

      if (!upToDate) {
        try {
          await fs.mkdir(path.dirname(localPath), { recursive: true });
          await downloadRemoteFile(target, file.path, localPath, sftp);
          result.downloaded += 1;
          totalBytes += file.size;
        } catch {
          result.errors += 1;
          continue;
        }
      } else {
        result.skipped += 1;
      }

      let parsed: ParsedRemoteSession | null = null;
      try {
        parsed = await parseSessionFile(localPath);
      } catch {
        result.errors += 1;
        continue;
      }
      if (!parsed) {
        result.errors += 1;
        continue;
      }

      try {
        const projectPath = formatRemoteProjectPath(hostId, parsed.cwd);
        projectsDb.createProjectPath(projectPath, path.posix.basename(parsed.cwd) || hostName);
        sessionsDb.createSession(
          parsed.sessionId,
          'claude',
          projectPath,
          parsed.title,
          parsed.createdAt ?? undefined,
          parsed.updatedAt ?? undefined,
          localPath,
        );
        result.sessions += 1;
        if (!seenProjects.has(projectPath)) {
          seenProjects.add(projectPath);
          result.projects += 1;
        }
      } catch {
        result.errors += 1;
      }
    }
  });

  return result;
}

/**
 * Discovers Claude Code projects and sessions on a saved SSH host and mirrors
 * their transcripts into the local data directory, so the sidebar can list and
 * resume them exactly like local sessions. Concurrent calls share one scan and
 * a successful scan is not repeated within the cooldown window.
 */
export function syncRemoteSessions(
  target: SshConnectionTarget,
  hostId: string,
  hostName: string,
  options: { force?: boolean } = {},
): Promise<RemoteSessionSyncResult> {
  const active = inFlightSyncs.get(hostId);
  if (active) {
    return active;
  }

  if (!options.force) {
    const last = lastSyncAt.get(hostId);
    if (last !== undefined && Date.now() - last < SYNC_COOLDOWN_MS) {
      return Promise.resolve(emptyResult(hostId, hostName));
    }
  }

  const run = runSync(target, hostId, hostName)
    .catch(() => emptyResult(hostId, hostName))
    .finally(() => {
      inFlightSyncs.delete(hostId);
      lastSyncAt.set(hostId, Date.now());
    });

  inFlightSyncs.set(hostId, run);
  return run;
}
