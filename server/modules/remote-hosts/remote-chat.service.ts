import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/index.js';
import {
  getRemoteTranscriptPath,
  initializeRemoteTranscript,
  appendRemoteTranscriptRow,
} from '@/modules/remote-hosts/remote-transcript.service.js';
import {
  uploadRemoteFile,
  normalizeRemotePath,
  withRemoteSftp,
} from '@/modules/remote-hosts/remote-files.service.js';
import type { RemoteHostsService } from '@/modules/remote-hosts/remote-hosts.service.js';
import {
  isRemoteProjectPath,
  parseRemoteProjectPath,
} from '@/modules/remote-hosts/project-location.js';
import {
  runRemoteClaude,
  runRemoteCodex,
  type RemoteAgentEvent,
  type RemoteClaudeRun,
  type SshConnectionTarget,
} from '@/modules/remote-hosts/ssh-transport.service.js';
import {
  getGlobalImageAssetsDir,
  type ChatAttachmentDescriptor,
} from '@/shared/image-attachments.js';
import type {
  AnyRecord,
  NormalizedMessage,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { createCompleteMessage, createNormalizedMessage, transformCodexEvent } from '@/shared/utils.js';

type RemoteChatSession = {
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
  model: string | null;
  permission_mode: string | null;
};

export type RemoteChatGateway = {
  isRemoteProject(projectPath: string | null | undefined): boolean;
  isRemoteSession(sessionId: string): boolean;
  run(input: {
    userId: string | number | null;
    sessionId: string;
    session: RemoteChatSession;
    command: string;
    options: AnyRecord;
    writer: ProviderRuntimeWriter;
  }): Promise<void>;
  abort(sessionId: string): boolean;
};

type ActiveRemoteRun = {
  run: RemoteClaudeRun;
  aborted: boolean;
};

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPromptEcho(raw: AnyRecord, prompt: string): boolean {
  if (raw.type !== 'user') {
    return false;
  }
  if (raw.isReplay === true) {
    return true;
  }
  const content = (raw.message as AnyRecord | undefined)?.content;
  return typeof content === 'string' && content.trim() === prompt.trim();
}

function normalizedFor(raw: AnyRecord, sessionId: string): NormalizedMessage[] {
  const provider = providerRegistry.resolveProvider('claude');
  const message = raw.message as AnyRecord | undefined;
  // The CLI writes the role on every message; adding it when a version omits
  // it keeps the shared normalizer on its message branches.
  const withRole = message && typeof message === 'object' && !message.role
    ? { ...raw, message: { ...message, role: raw.type } }
    : raw;
  const transformed = withRole.parent_tool_use_id
    ? { ...withRole, parentToolUseId: withRole.parent_tool_use_id }
    : withRole;
  return provider.sessions.normalizeMessage(transformed, sessionId);
}

/**
 * Remote stream-json events carry `session_id` in snake case and may omit
 * fields the on-disk transcript always has. The history reader filters on the
 * camel-case `sessionId` and orders by `timestamp`, so rows are normalized
 * into the same shape a local Claude transcript uses before being cached.
 */
function toTranscriptRow(raw: AnyRecord, providerSessionId: string): AnyRecord {
  const parent = typeof raw.parentUuid === 'string'
    ? raw.parentUuid
    : typeof raw.parent_tool_use_id === 'string'
      ? raw.parent_tool_use_id
      : null;
  const message = raw.message as AnyRecord | undefined;
  // The history reader keys its user/assistant branches on `message.role`,
  // which the CLI always writes. Adding it when a stream event omits it keeps
  // the mirrored transcript readable instead of silently dropping every row
  // but the prompt.
  const withRole = message
    && typeof message === 'object'
    && !message.role
    && (raw.type === 'user' || raw.type === 'assistant')
    ? { ...raw, message: { ...message, role: raw.type } }
    : raw;
  return {
    ...withRole,
    sessionId: providerSessionId,
    uuid: typeof raw.uuid === 'string' ? raw.uuid : randomUUID(),
    parentUuid: parent,
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString(),
  };
}

async function uploadAttachments(input: {
  sessionId: string;
  target: SshConnectionTarget;
  attachments: ChatAttachmentDescriptor[];
}): Promise<string[]> {
  if (input.attachments.length === 0) {
    return [];
  }

  const home = await normalizeRemotePath(input.target, '~');
  const directory = path.posix.join(
    home,
    '.cloudcli',
    'remote-attachments',
    input.sessionId.replace(/[^A-Za-z0-9._-]/g, '_'),
  );

  return withRemoteSftp(input.target, async (sftp) => {
    const remotePaths: string[] = [];
    const assetsRoot = getGlobalImageAssetsDir();

    for (let index = 0; index < input.attachments.length; index += 1) {
      const descriptor = input.attachments[index];
      const localPath = path.resolve(assetsRoot, descriptor.path);
      const baseName = path.basename(descriptor.name || descriptor.path) || `file-${index + 1}`;
      const safeName = baseName.replace(/[^A-Za-z0-9._-]/g, '_');
      const remotePath = path.posix.join(directory, safeName);
      await uploadRemoteFile(input.target, localPath, remotePath, sftp);
      remotePaths.push(remotePath);
    }

    return remotePaths;
  });
}

/**
 * Runs Claude Code or Codex on a saved SSH host using the same chat protocol as local
 * runs: raw CLI JSON is normalized by the Claude provider adapter and handed to
 * the gateway writer, so the browser cannot tell local and remote streams apart.
 */
export function createRemoteChatGateway(remoteHosts: RemoteHostsService): RemoteChatGateway {
  const activeRuns = new Map<string, ActiveRemoteRun>();

  return {
    isRemoteProject(projectPath) {
      return isRemoteProjectPath(projectPath);
    },

    isRemoteSession(sessionId) {
      return activeRuns.has(sessionId);
    },

    async run({ userId, sessionId, session, command, options, writer }) {
      if (session.provider !== 'claude' && session.provider !== 'codex') {
        throw new Error('Remote projects support Claude Code and Codex.');
      }

      const userIdNumber = Number(userId);
      if (!Number.isInteger(userIdNumber) || userIdNumber <= 0) {
        throw new Error('Authentication is required to run a remote project.');
      }

      const location = parseRemoteProjectPath(session.project_path);
      if (!location) {
        throw new Error('The session does not point at a valid remote project.');
      }

      const target = remoteHosts.getConnectionTarget(userIdNumber, location.hostId);
      const attachments = Array.isArray(options.attachments)
        ? options.attachments as ChatAttachmentDescriptor[]
        : [];

      const remoteAttachmentPaths = await uploadAttachments({
        sessionId,
        target,
        attachments,
      });

      const prompt = remoteAttachmentPaths.length > 0
        ? `${command}\n\nFiles attached to this message are on this machine at:\n${remoteAttachmentPaths.map((entry) => `- ${entry}`).join('\n')}`
        : command;

      // The existing history reader consumes this cache exactly like a local
      // Claude transcript, which keeps history, search and forks consistent.
      const transcriptPath = await initializeRemoteTranscript({
        hostId: location.hostId,
        appSessionId: sessionId,
      });

      const isCodex = session.provider === 'codex';
      const pendingWrites: Promise<void>[] = [];
      const turnId = randomUUID();
      let codexWriteFailure: string | null = null;
      let codexCompleted = false;
      const persistCodex = (message: NormalizedMessage) => {
        pendingWrites.push(appendRemoteTranscriptRow(sessionId, transcriptPath, {
          type: 'cloudcli_remote_codex', timestamp: message.timestamp, payload: message,
        }).catch((error) => { codexWriteFailure = String(error); }));
      };
      let codexFailed = false;
      let capturedSessionId = session.provider_session_id;
      let promptRowWritten = false;
      let resultReceived = false;
      let transcriptFailure: string | null = null;

      const writePromptRow = () => {
        if (promptRowWritten) {
          return;
        }
        promptRowWritten = true;
        const providerSessionId = capturedSessionId || sessionId;
        if (isCodex) {
          persistCodex(createNormalizedMessage({ kind: 'text', role: 'user', content: command, sessionId, provider: 'codex' }));
          return;
        }
        void appendRemoteTranscriptRow(sessionId, transcriptPath, {
          type: 'user',
          uuid: randomUUID(),
          parentUuid: null,
          timestamp: new Date().toISOString(),
          sessionId: providerSessionId,
          message: { role: 'user', content: command },
        }).catch((error) => {
          console.error('[RemoteChat] Failed to append prompt row', error);
        });
      };

      const model = readString(options.model) || session.model || null;
      const requestedPermissionMode = readString(options.permissionMode)
        || session.permission_mode
        || 'default';
      const bypassPermissions = requestedPermissionMode === 'bypassPermissions';

      if (isCodex) writePromptRow();
      const active: ActiveRemoteRun = {
        run: (isCodex ? runRemoteCodex : runRemoteClaude)(target, {
          remotePath: location.remotePath,
          prompt,
          resumeSessionId: session.provider_session_id,
          bypassPermissions,
          permissionMode: bypassPermissions ? null : requestedPermissionMode,
          model,
          onEvent: (event: RemoteAgentEvent) => {
            if (event.kind === 'diagnostic') {
              transcriptFailure = event.text;
            }
          },
          onRaw: (rawMessage) => {
            const raw = rawMessage as AnyRecord;
            if (isCodex) {
              if (raw.type === 'thread.started' && typeof raw.thread_id === 'string' && !capturedSessionId) {
                capturedSessionId = raw.thread_id;
                writer.setSessionId?.(capturedSessionId);
                writer.send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'codex' }));
              }
              writePromptRow();
              if (raw.type === 'turn.completed') codexCompleted = true;
              if (raw.type === 'turn.failed' || raw.type === 'error') codexFailed = true;
              if (raw.type === 'error') writer.send(createNormalizedMessage({ kind: 'error', content: String(raw.message || 'Remote Codex failed'), sessionId, provider: 'codex' }));
              if ((raw.type === 'item.started' || raw.type === 'item.updated') && ['agent_message', 'reasoning'].includes(raw.item?.type)) return;
              const transformed = transformCodexEvent(raw);
              if (transformed.itemId) {
                transformed.itemId = `${turnId}:${transformed.itemId}`;
                transformed.uuid = transformed.itemId;
              }
              // Progress is live-only. Persist final items once so a reload does not duplicate tools.
              const messages = providerRegistry.resolveProvider('codex').sessions.normalizeMessage(transformed, sessionId);
              for (const message of messages) {
                if (message.kind === 'complete') continue;
                writer.send(message);
                if (raw.type === 'item.completed') persistCodex(message);
              }
              return;
            }

            const announcedId = typeof raw.session_id === 'string' ? raw.session_id : '';
            if (announcedId && !capturedSessionId) {
              capturedSessionId = announcedId;
              writer.setSessionId?.(announcedId);
              if (!session.provider_session_id) {
                writer.send(createNormalizedMessage({
                  kind: 'session_created',
                  newSessionId: announcedId,
                  sessionId: announcedId,
                  provider: 'claude',
                }));
              }
            }

            if (!isPromptEcho(raw, command)) {
              if (raw.type === 'assistant' || raw.type === 'user') {
                writePromptRow();
                void appendRemoteTranscriptRow(
                  sessionId,
                  transcriptPath,
                  toTranscriptRow(raw, capturedSessionId || sessionId),
                ).catch((error) => {
                  console.error('[RemoteChat] Failed to append transcript row', error);
                });
              }
              for (const message of normalizedFor(raw, sessionId)) {
                writer.send(message);
              }
            }

            if (raw.type === 'result') {
              resultReceived = true;
              writer.send(createCompleteMessage({
                provider: 'claude',
                sessionId: capturedSessionId || sessionId,
                exitCode: raw.is_error === true ? 1 : 0,
              }));
            }
          },
        }),
        aborted: false,
      };

      activeRuns.set(sessionId, active);
      try {
        const outcome = await active.run.done;
        if (outcome.aborted) {
          active.aborted = true;
          return;
        }

        if (isCodex) {
          await Promise.all(pendingWrites);
          const failed = codexFailed || !codexCompleted || outcome.exitCode !== 0 || Boolean(codexWriteFailure);
          if (failed) writer.send(createNormalizedMessage({ kind: 'error', content: `Remote Codex: ${codexWriteFailure || transcriptFailure || 'The remote turn did not complete successfully. Check that Codex is installed and logged in on the SSH host.'}`, sessionId, provider: 'codex' }));
          writer.send(createCompleteMessage({ provider: 'codex', sessionId: capturedSessionId || sessionId, exitCode: failed ? 1 : 0 }));
          return;
        }
        if (!resultReceived) {
          if (transcriptFailure) {
            writer.send(createNormalizedMessage({
              kind: 'text',
              role: 'assistant',
              content: `Remote Claude Code failed: ${transcriptFailure}`,
              sessionId,
              provider: 'claude',
            }));
          }
          writer.send(createCompleteMessage({
            provider: 'claude',
            sessionId: capturedSessionId || sessionId,
            exitCode: outcome.exitCode ?? 1,
          }));
        }
      } finally {
        activeRuns.delete(sessionId);
      }
    },

    abort(sessionId) {
      const active = activeRuns.get(sessionId);
      if (!active) {
        return false;
      }
      active.aborted = true;
      active.run.abort();
      return true;
    },
  };
}

/** Used by session deletion to remove the mirrored remote transcript. */
export function getCachedRemoteTranscriptPath(sessionId: string): string | null {
  const row = sessionsDb.getSessionById(sessionId);
  const location = parseRemoteProjectPath(row?.project_path ?? '');
  if (!row || !location) {
    return null;
  }
  return getRemoteTranscriptPath(location.hostId, sessionId);
}
