import { IS_PLATFORM } from '@/shared/utils';
import { getStoredAuthToken } from '@/shared/authToken';

/** One normalized event from the remote Claude Code process. */
export type RemoteAgentEvent =
  | { kind: 'session'; sessionId: string | null; model: string | null; cwd: string | null }
  | { kind: 'assistant_text'; text: string; replace: boolean }
  | { kind: 'tool_use'; id: string; name: string; input: string }
  | { kind: 'tool_result'; toolUseId: string; isError: boolean; content: string }
  | {
      kind: 'result';
      isError: boolean;
      sessionId: string | null;
      text: string;
      costUsd: number | null;
      durationMs: number | null;
      inputTokens: number | null;
      outputTokens: number | null;
    }
  | { kind: 'diagnostic'; text: string };

export type RemoteAiRunRequest = {
  type: 'remote_ai.run';
  requestId: string;
  hostId: string;
  remotePath: string;
  prompt: string;
  resumeSessionId?: string | null;
  bypassPermissions: boolean;
  model?: string | null;
};

export type RemoteAiAbortRequest = {
  type: 'remote_ai.abort';
};

export type RemoteAiOutgoingMessage = RemoteAiRunRequest | RemoteAiAbortRequest;

export type RemoteAiIncomingMessage =
  | { type: 'remote_ai.starting'; requestId: string; hostName?: string }
  | { type: 'remote_ai.ready'; requestId: string }
  | { type: 'remote_ai.event'; requestId: string; event: RemoteAgentEvent }
  | { type: 'remote_ai.stopping'; requestId: string }
  | { type: 'remote_ai.done'; requestId: string; exitCode: number | null; aborted: boolean }
  | { type: 'remote_ai.error'; requestId: string; message: string }
  | { type: string; [key: string]: unknown };

export function getRemoteAiWebSocketUrl(): string | null {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

  if (IS_PLATFORM) {
    return `${protocol}//${window.location.host}/remote-ai`;
  }

  const token = getStoredAuthToken();
  if (!token) {
    console.error('No authentication token found for Remote AI WebSocket connection');
    return null;
  }

  return `${protocol}//${window.location.host}/remote-ai?token=${encodeURIComponent(token)}`;
}

export function parseRemoteAiMessage(payload: string): RemoteAiIncomingMessage | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as RemoteAiIncomingMessage;
    }
    return null;
  } catch {
    return null;
  }
}
