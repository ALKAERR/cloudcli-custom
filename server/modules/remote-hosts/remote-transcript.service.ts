import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';

const TRANSCRIPT_ROOT = process.env.CLOUDCLI_REMOTE_TRANSCRIPTS_DIR
  || path.join(os.homedir(), '.cloudcli', 'remote-transcripts');

const writeQueues = new Map<string, Promise<void>>();

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
}

export function getRemoteTranscriptPath(hostId: string, appSessionId: string): string {
  return path.join(TRANSCRIPT_ROOT, safeSegment(hostId), `${safeSegment(appSessionId)}.jsonl`);
}

/**
 * Local mirror path for a transcript discovered on the remote host. Session
 * ids are unique, so the file name (normally `<sessionId>.jsonl`) is enough
 * to keep discovered files apart.
 */
export function getDiscoveredRemoteTranscriptPath(hostId: string, fileName: string): string {
  return path.join(TRANSCRIPT_ROOT, safeSegment(hostId), 'discovered', safeSegment(fileName));
}

/**
 * Remote CLI transcripts live on the other machine. The app mirrors the
 * streamed rows into a local JSONL file so the existing history endpoint,
 * which reads `sessions.jsonl_path`, works unchanged.
 */
export async function initializeRemoteTranscript(input: {
  hostId: string;
  appSessionId: string;
}): Promise<string> {
  const transcriptPath = getRemoteTranscriptPath(input.hostId, input.appSessionId);
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true });

  // Continuations append to the same mirror; opening another turn must not erase history.
  await fs.writeFile(transcriptPath, '', { encoding: 'utf8', flag: 'a' });
  sessionsDb.updateSessionTranscriptPath(input.appSessionId, transcriptPath);
  return transcriptPath;
}

function enqueue(sessionId: string, operation: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(sessionId) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  writeQueues.set(sessionId, next);
  return next.finally(() => {
    if (writeQueues.get(sessionId) === next) {
      writeQueues.delete(sessionId);
    }
  });
}

export function appendRemoteTranscriptRow(
  appSessionId: string,
  transcriptPath: string,
  row: Record<string, unknown>,
): Promise<void> {
  return enqueue(appSessionId, async () => {
    await fs.appendFile(transcriptPath, `${JSON.stringify(row)}\n`, 'utf8');
  });
}

/** Removes the cached transcript when the app session is deleted. */
export async function removeRemoteTranscript(transcriptPath: string | null): Promise<void> {
  if (!transcriptPath || !transcriptPath.startsWith(TRANSCRIPT_ROOT)) {
    return;
  }
  try {
    await fs.unlink(transcriptPath);
  } catch {
    // Already gone.
  }
}
