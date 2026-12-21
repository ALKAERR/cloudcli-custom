import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';

import {
  runRemoteClaude,
  type RemoteAgentEvent,
  type RemoteClaudeRun,
  type SshConnectionTarget,
} from '@/modules/remote-hosts/index.js';
import { parseIncomingJsonObject } from '@/shared/utils.js';

/** Longest prompt accepted from the browser, in characters. */
const MAX_PROMPT_LENGTH = 200_000;
/** A run that exceeds this is aborted so a stuck remote CLI cannot hold the socket. */
const MAX_RUN_DURATION_MS = 30 * 60 * 1000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,120}$/;

export type RemoteAiWebSocketDependencies = {
  /**
   * Resolves a saved host for the authenticated user. Returning null covers
   * both "unknown host" and "another user's host" so the two are indistinguishable.
   */
  resolveRemoteHost: (
    hostId: string,
    userId: number,
  ) => (SshConnectionTarget & { name: string }) | null;
};

type ActiveRun = {
  requestId: string;
  run: RemoteClaudeRun;
  watchdog: NodeJS.Timeout;
};

function sendFrame(ws: WebSocket, frame: Record<string, unknown>): void {
  if (ws.readyState !== WebSocket.OPEN) {
    return;
  }
  try {
    ws.send(JSON.stringify(frame));
  } catch (error) {
    console.error('[WARN] Remote AI: failed to send frame:', error);
  }
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Drives a remote Claude Code session for the browser.
 *
 * The browser sends one frame per prompt. Each prompt is a separate SSH exec
 * using the CLI's stream-json mode, and the resulting events are forwarded as
 * `remote_ai.event` frames. The remote process never receives the prompt as a
 * command-line argument, so prompts cannot alter the remote command being run.
 */
export function handleRemoteAiConnection(
  ws: WebSocket,
  dependencies: RemoteAiWebSocketDependencies,
  user?: { id?: number | string; userId?: number | string },
): void {
  console.log('[INFO] Remote AI websocket connected');

  const userId = Number(user?.id ?? user?.userId);
  let active: ActiveRun | null = null;

  const finishActive = () => {
    if (!active) return;
    clearTimeout(active.watchdog);
    active = null;
  };

  ws.on('message', (rawMessage) => {
    const payload = parseIncomingJsonObject(rawMessage);
    if (!payload) {
      sendFrame(ws, { type: 'remote_ai.error', requestId: '', message: 'Invalid websocket payload' });
      return;
    }

    const type = readString(payload.type);
    if (type === 'remote_ai.abort') {
      if (active) {
        const requestId = active.requestId;
        active.run.abort();
        sendFrame(ws, { type: 'remote_ai.stopping', requestId });
      }
      return;
    }

    if (type !== 'remote_ai.run') {
      return;
    }

    const requestId = readString(payload.requestId).slice(0, 64) || randomUUID();
    const fail = (message: string) => sendFrame(ws, {
      type: 'remote_ai.error',
      requestId,
      message,
    });

    if (!Number.isInteger(userId) || userId <= 0) {
      fail('You must be signed in to control a remote server');
      return;
    }

    if (active) {
      fail('Another prompt is already running on this connection');
      return;
    }

    const hostId = readString(payload.hostId).trim();
    if (!hostId) {
      fail('Choose a remote server first');
      return;
    }

    const prompt = readString(payload.prompt);
    if (!prompt.trim()) {
      fail('Enter a prompt first');
      return;
    }
    if (prompt.length > MAX_PROMPT_LENGTH) {
      fail(`Prompt is too long (limit ${MAX_PROMPT_LENGTH} characters)`);
      return;
    }

    const remotePath = readString(payload.remotePath).trim() || '~';
    const resumeSessionId = readString(payload.resumeSessionId).trim();
    if (resumeSessionId && !SESSION_ID_PATTERN.test(resumeSessionId)) {
      fail('Invalid session id');
      return;
    }

    const model = readString(payload.model).trim();
    if (model && !MODEL_PATTERN.test(model)) {
      fail('Invalid model name');
      return;
    }

    // Host lookup reports an unknown or other-user host by throwing, and both
    // must be indistinguishable to the client. It runs outside the run's
    // try/catch so a lookup failure can never escape the message handler.
    let target: (SshConnectionTarget & { name: string }) | null = null;
    try {
      target = dependencies.resolveRemoteHost(hostId, userId);
    } catch {
      target = null;
    }
    if (!target) {
      fail('Remote server not found. It may have been deleted.');
      return;
    }

    sendFrame(ws, { type: 'remote_ai.starting', requestId, hostName: target.name });

    let run: RemoteClaudeRun;
    try {
      run = runRemoteClaude(target, {
        remotePath,
        prompt,
        resumeSessionId: resumeSessionId || null,
        model: model || null,
        bypassPermissions: payload.bypassPermissions === true,
        onReady: () => {
          sendFrame(ws, { type: 'remote_ai.ready', requestId });
        },
        onEvent: (event: RemoteAgentEvent) => {
          sendFrame(ws, { type: 'remote_ai.event', requestId, event });
        },
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      return;
    }

    const watchdog = setTimeout(() => {
      if (!active || active.run !== run) return;
      run.abort();
    }, MAX_RUN_DURATION_MS);

    active = { requestId, run, watchdog };

    void run.done
      .then(({ exitCode, aborted }) => {
        finishActive();
        sendFrame(ws, { type: 'remote_ai.done', requestId, exitCode, aborted });
      })
      .catch((error: unknown) => {
        finishActive();
        const message = error instanceof Error ? error.message : String(error);
        console.error('[WARN] Remote AI run failed:', message);
        sendFrame(ws, { type: 'remote_ai.error', requestId, message });
      });
  });

  ws.on('close', () => {
    if (active) {
      active.run.abort();
      finishActive();
    }
  });

  ws.on('error', (error) => {
    console.error('[WARN] Remote AI websocket error:', error);
  });
}
