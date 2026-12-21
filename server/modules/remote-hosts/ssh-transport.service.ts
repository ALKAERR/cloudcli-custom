import crypto from 'node:crypto';

import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';

export type SshConnectionTarget = {
  hostname: string;
  port: number;
  username: string;
  authType: 'password' | 'key';
  /** Plaintext secret, already decrypted by the caller. Never log this value. */
  secret: string;
  passphrase?: string | null;
  /** The SHA256 fingerprint trusted on first connect, when one has been saved. */
  expectedFingerprint?: string | null;
  /** Called once the handshake succeeds so a first-use fingerprint can be persisted. */
  onFingerprint?: (fingerprint: string) => void;
};

export type SshProbeResult = {
  fingerprint: string;
  hostname: string | null;
  platform: string | null;
  shell: string | null;
  latencyMs: number;
  clis: Record<string, string>;
};

type SshProcessExit = { exitCode: number; signal?: number };

export type RemotePtyProcess = {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: SshProcessExit) => void): { dispose(): void };
};

/** A normalized stream of events from a remote coding CLI, ready for the browser. */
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

export type RemoteClaudeRunOptions = {
  remotePath: string;
  prompt: string;
  resumeSessionId?: string | null;
  bypassPermissions?: boolean;
  permissionMode?: string | null;
  model?: string | null;
  onEvent: (event: RemoteAgentEvent) => void;
  /**
   * Receives each parsed JSON event from the remote CLI before it is reduced
   * into a `RemoteAgentEvent`. Chat integration feeds these through the
   * provider's own normalizer so remote and local runs produce identical
   * message shapes.
   */
  onRaw?: (message: Record<string, unknown>) => void;
  /** Called once the SSH handshake succeeds, before the remote CLI is spawned. */
  onReady?: () => void;
};

export type RemoteClaudeRun = {
  abort(): void;
  done: Promise<{ exitCode: number | null; aborted: boolean }>;
};


const CONNECT_TIMEOUT_MS = 25_000;
const PROBE_TIMEOUT_MS = 20_000;

/** OpenSSH's modern key fingerprint: base64 SHA-256 with trailing `=` removed. */
function fingerprintHostKey(key: Buffer): string {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

export function singleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function assertSafeRemotePath(remotePath: string): string {
  const trimmed = remotePath.trim();
  if (!trimmed) {
    return '~';
  }
  if (trimmed.includes('\0') || trimmed.includes('\n') || trimmed.includes('\r')) {
    throw new Error('Remote path contains invalid characters');
  }
  return trimmed;
}

/**
 * The cd argument for a remote path. A quoted `~` is a literal directory named
 * "~", so the home shorthand is expanded by the shell instead and only the
 * remainder is quoted.
 */
export function buildCdArgument(remotePath: string): string {
  if (remotePath === '~') {
    return '"$HOME"';
  }
  if (remotePath.startsWith('~/')) {
    return `"$HOME"/${singleQuote(remotePath.slice(2))}`;
  }
  return singleQuote(remotePath);
}

function buildConnectConfig(target: SshConnectionTarget): ConnectConfig {
  const config: ConnectConfig = {
    host: target.hostname,
    port: target.port,
    username: target.username,
    readyTimeout: CONNECT_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 4,
    hostVerifier: (key: Buffer) => {
      const fingerprint = fingerprintHostKey(key);
      return !target.expectedFingerprint || target.expectedFingerprint === fingerprint;
    },
  };

  if (target.authType === 'password') {
    config.password = target.secret;
  } else {
    config.privateKey = target.secret;
    if (target.passphrase) {
      config.passphrase = target.passphrase;
    }
  }

  return config;
}

export function connectSsh(target: SshConnectionTarget): Promise<{ client: Client; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let capturedFingerprint = '';
    let hostKeyMismatch = false;
    const config = buildConnectConfig(target);

    // Wrap the verifier once more to retain the fingerprint for the success path.
    const userVerifier = config.hostVerifier as (key: Buffer) => boolean;
    config.hostVerifier = (key: Buffer) => {
      const accepted = userVerifier(key);
      if (accepted) {
        capturedFingerprint = fingerprintHostKey(key);
      } else {
        hostKeyMismatch = true;
      }
      return accepted;
    };

    // Many sshd configurations offer only keyboard-interactive for password
    // logins (PAM, 2FA gateways). Answer its password prompts with the saved
    // password so those servers work as well as the plain `password` method.
    if (target.authType === 'password') {
      config.tryKeyboard = true;
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => target.secret));
      });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.destroy();
      reject(new Error('SSH connection timed out'));
    }, CONNECT_TIMEOUT_MS + 2_000);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      reject(error);
    };

    client.once('ready', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        target.onFingerprint?.(capturedFingerprint);
      } catch (error) {
        console.error('[WARN] Remote Hosts: could not remember host fingerprint:', error);
      }
      resolve({ client, fingerprint: capturedFingerprint });
    });

    client.once('error', (error: Error) => {
      if (hostKeyMismatch) {
        fail(new Error(
          'The server host key has changed. If you trust this change, reset the saved host key and try again.',
        ));
        return;
      }
      fail(new Error(error.message || 'SSH connection failed'));
    });

    try {
      client.connect(config);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function buildProbeCommand(): string {
  const script = [
    `printf 'REMOTE_HOSTNAME=%s\\n' "$(hostname 2>/dev/null || uname -n 2>/dev/null)"`,
    `printf 'REMOTE_PLATFORM=%s\\n' "$(uname -sr 2>/dev/null)"`,
    `printf 'REMOTE_SHELL=%s\\n' "\${SHELL:-}"`,
    `for c in claude codex cursor-agent opencode; do p=$(command -v "$c" 2>/dev/null) && printf 'REMOTE_CLI:%s=%s\\n' "$c" "$p"; done`,
  ].join('; ');
  return `exec "\${SHELL:-/bin/sh}" -lc ${singleQuote(script)}`;
}

/**
 * Connects to a saved host and reports what the far side looks like, including
 * which coding CLIs are on its login PATH. Only metadata is returned; the
 * credential is never echoed back.
 */
export async function probeSshHost(target: SshConnectionTarget): Promise<SshProbeResult> {
  const startedAt = Date.now();
  const { client, fingerprint } = await connectSsh(target);

  return new Promise<SshProbeResult>((resolve, reject) => {
    let stdout = '';
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.end();
      if (error) {
        reject(error);
        return;
      }

      const clis: Record<string, string> = {};
      let hostname: string | null = null;
      let platform: string | null = null;
      let shell: string | null = null;
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith('REMOTE_HOSTNAME=')) {
          hostname = line.slice('REMOTE_HOSTNAME='.length).trim() || null;
        } else if (line.startsWith('REMOTE_PLATFORM=')) {
          platform = line.slice('REMOTE_PLATFORM='.length).trim() || null;
        } else if (line.startsWith('REMOTE_SHELL=')) {
          shell = line.slice('REMOTE_SHELL='.length).trim() || null;
        } else if (line.startsWith('REMOTE_CLI:')) {
          const [name, ...pathParts] = line.slice('REMOTE_CLI:'.length).split('=');
          if (name && pathParts.length > 0) {
            clis[name] = pathParts.join('=').trim();
          }
        }
      }

      resolve({
        fingerprint,
        hostname,
        platform,
        shell,
        latencyMs: Date.now() - startedAt,
        clis,
      });
    };

    const timer = setTimeout(() => finish(new Error('SSH connection test timed out')), PROBE_TIMEOUT_MS);

    client.exec(buildProbeCommand(), (error, stream) => {
      if (error) {
        finish(error);
        return;
      }
      stream.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      stream.stderr.on('data', () => {
        // Diagnostics on stderr do not make a successful probe fail; the
        // structured prefixes on stdout carry the result.
      });
      stream.on('close', () => finish());
      stream.on('error', (streamError: Error) => finish(streamError));
    });
  });
}

/**
 * Opens an interactive login shell on the remote host, attached to a pty.
 *
 * `exec` is used rather than `shell()` so the starting directory is applied
 * before the shell draws its first prompt, instead of being typed into a shell
 * that has already started.
 */
export async function spawnRemotePty(
  target: SshConnectionTarget,
  options: { cols: number; rows: number; remotePath?: string },
): Promise<RemotePtyProcess> {
  const { client } = await connectSsh(target);
  const cols = Number.isFinite(options.cols) ? Math.max(2, Math.floor(options.cols)) : 80;
  const rows = Number.isFinite(options.rows) ? Math.max(2, Math.floor(options.rows)) : 24;
  const remotePath = assertSafeRemotePath(options.remotePath ?? '~');
  const command = `{ cd -- ${buildCdArgument(remotePath)} || cd; }; exec "\${SHELL:-/bin/sh}" -l`;

  const dataListeners = new Set<(data: string) => void>();
  const exitListeners = new Set<(event: SshProcessExit) => void>();
  let stream: ClientChannel | null = null;
  let closed = false;
  let exitCode = 0;
  // The gateway attaches its listeners only after this function resolves, but
  // the login shell can print its MOTD before that microtask runs. Hold early
  // output and replay it to the first listener instead of dropping the prompt.
  const pendingOutput: string[] = [];
  let pendingExit: SshProcessExit | null = null;

  const deliver = (listener: (data: string) => void, data: string) => {
    try {
      listener(data);
    } catch (error) {
      console.error('[WARN] Remote Hosts: terminal listener failed:', error);
    }
  };

  const emitData = (data: string) => {
    if (dataListeners.size === 0) {
      pendingOutput.push(data);
      if (pendingOutput.length > 64) {
        pendingOutput.shift();
      }
      return;
    }
    for (const listener of dataListeners) {
      deliver(listener, data);
    }
  };

  const emitExit = (event: SshProcessExit) => {
    if (closed) return;
    closed = true;
    if (exitListeners.size === 0) {
      pendingExit = event;
    }
    for (const listener of exitListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error('[WARN] Remote Hosts: exit listener failed:', error);
      }
    }
    client.end();
  };

  client.on('error', (error: Error) => {
    emitData(`\r\n\x1b[31mSSH connection error: ${error.message}\x1b[0m\r\n`);
    emitExit({ exitCode: 1 });
  });
  client.on('close', () => emitExit({ exitCode }));

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.end();
      reject(new Error('Timed out opening the remote shell'));
    }, CONNECT_TIMEOUT_MS);

    client.exec(command, {
      pty: {
        term: 'xterm-256color',
        cols,
        rows,
        width: cols * 8,
        height: rows * 16,
      },
    }, (error, channel) => {
      clearTimeout(timer);
      if (error) {
        client.end();
        reject(new Error(`Could not open the remote shell: ${error.message}`));
        return;
      }

      stream = channel;
      channel.on('data', (chunk: Buffer) => emitData(chunk.toString('utf8')));
      channel.stderr.on('data', (chunk: Buffer) => emitData(chunk.toString('utf8')));
      channel.on('exit', (code: number | null, signal?: string) => {
        exitCode = typeof code === 'number' ? code : 1;
        if (signal) {
          emitData(`\r\n\x1b[33mRemote shell ended (${signal})\x1b[0m\r\n`);
        }
      });
      channel.on('close', () => emitExit({ exitCode }));
      channel.on('error', (streamError: Error) => {
        emitData(`\r\n\x1b[31m${streamError.message}\x1b[0m\r\n`);
        emitExit({ exitCode: 1 });
      });
      resolve();
    });
  });

  return {
    write(data: string) {
      if (stream && !closed) {
        stream.write(data);
      }
    },
    resize(nextCols: number, nextRows: number) {
      if (!stream || closed) return;
      const safeCols = Number.isFinite(nextCols) ? Math.max(2, Math.floor(nextCols)) : 80;
      const safeRows = Number.isFinite(nextRows) ? Math.max(2, Math.floor(nextRows)) : 24;
      try {
        stream.setWindow(safeRows, safeCols, 0, 0);
      } catch {
        // The channel may already be closing; there is nothing left to resize.
      }
    },
    kill() {
      if (closed) return;
      try {
        stream?.close();
      } catch {
        // Already closed.
      }
      emitExit({ exitCode });
    },
    onData(listener) {
      dataListeners.add(listener);
      if (pendingOutput.length > 0) {
        const bufferedOutput = pendingOutput.splice(0).join('');
        deliver(listener, bufferedOutput);
      }
      return {
        dispose: () => {
          dataListeners.delete(listener);
        },
      };
    },
    onExit(listener) {
      exitListeners.add(listener);
      if (pendingExit) {
        const event = pendingExit;
        pendingExit = null;
        queueMicrotask(() => listener(event));
      }
      return { dispose: () => exitListeners.delete(listener) };
    },
  };
}

const AGENT_LINE_LIMIT = 2 * 1024 * 1024;
const AGENT_DIAGNOSTIC_LIMIT = 8_000;
const AGENT_RESULT_TEXT_LIMIT = 4_000;
const AGENT_TOOL_INPUT_LIMIT = 4_000;
const AGENT_TOOL_RESULT_LIMIT = 4_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/**
 * Extracts the visible text from a tool_result payload, which is either a
 * string or an array of content blocks. Images are represented by a marker
 * instead of their bytes.
 */
function extractToolResultText(content: unknown): string {
  const direct = asString(content);
  if (direct !== null) {
    return direct;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((block) => {
      const record = asRecord(block);
      if (!record) return '';
      if (asString(record.type) === 'image') return '[image]';
      return asString(record.text) ?? '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Runs Claude Code on a remote host in print/stream-json mode. The prompt is
 * written to the channel's stdin, never interpolated into the command line, so
 * a prompt can contain any shell metacharacters without affecting the remote
 * shell. Session continuity is provided by the caller passing the session id
 * from a previous run back as `resumeSessionId`.
 *
 * The run emits normalized events rather than raw CLI JSON, keeping the wire
 * format small and stable across Claude Code versions.
 */
export function runRemoteClaude(
  target: SshConnectionTarget,
  options: RemoteClaudeRunOptions,
): RemoteClaudeRun {
  return runRemoteAgent(target, options, 'claude');
}

/** Used by remote chat to run the remote machine's authenticated Codex CLI. */
export function runRemoteCodex(target: SshConnectionTarget, options: RemoteClaudeRunOptions): RemoteClaudeRun {
  return runRemoteAgent(target, options, 'codex');
}

function runRemoteAgent(target: SshConnectionTarget, options: RemoteClaudeRunOptions, provider: 'claude' | 'codex'): RemoteClaudeRun {
  const remotePath = assertSafeRemotePath(options.remotePath);
  const args = provider === 'codex'
    ? ['codex', 'exec', '--json', '--skip-git-repo-check', '-c', 'approval_policy="never"', '-c', `sandbox_mode="${options.bypassPermissions ? 'danger-full-access' : 'workspace-write'}"`]
    : ['claude', '-p', '--output-format', 'stream-json', '--verbose'];
  if (provider === 'claude' && options.bypassPermissions) {
    args.push('--dangerously-skip-permissions');
  }
  if (provider === 'claude' && options.permissionMode && !options.bypassPermissions) {
    args.push('--permission-mode', options.permissionMode);
  }
  if (provider === 'claude' && options.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
  }
  if (options.model) {
    args.push('--model', options.model);
  }
  if (provider === 'codex') {
    if (options.resumeSessionId) args.push('resume', options.resumeSessionId);
    args.push('-');
  }
  const innerCommand = `cd -- ${buildCdArgument(remotePath)} || exit 1; exec ${args.map(singleQuote).join(' ')}`;
  const command = 'exec "${SHELL:-/bin/sh}" -lc ' + singleQuote(innerCommand);

  let aborted = false;
  let client: Client | null = null;
  let channel: ClientChannel | null = null;
  let finishAfterAbort: (() => void) | null = null;

  const done = (async (): Promise<{ exitCode: number | null; aborted: boolean }> => {
    const connection = await connectSsh(target);
    client = connection.client;

    if (aborted) {
      client.end();
      return { exitCode: null, aborted: true };
    }

    options.onReady?.();

    return await new Promise<{ exitCode: number | null; aborted: boolean }>((resolve) => {
      let settled = false;
      let exitCode: number | null = null;
      let lineBuffer = '';
      let diagnosticBytes = 0;
      let resultSeen = false;
      const assistantTextByMessage = new Map<string, string>();
      const emittedTools = new Set<string>();
      const emittedToolResults = new Set<string>();

      const emit = (event: RemoteAgentEvent) => {
        try {
          options.onEvent(event);
        } catch (error) {
          console.error('[WARN] Remote AI: event listener failed:', error);
        }
      };

      const emitDiagnostic = (text: string) => {
        const trimmed = text.trim();
        if (!trimmed || diagnosticBytes >= AGENT_DIAGNOSTIC_LIMIT) {
          return;
        }
        const allowed = AGENT_DIAGNOSTIC_LIMIT - diagnosticBytes;
        const slice = trimmed.slice(0, allowed);
        diagnosticBytes += slice.length;
        emit({ kind: 'diagnostic', text: slice });
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        finishAfterAbort = null;
        if (lineBuffer.trim()) {
          handleLine(lineBuffer.trim());
          lineBuffer = '';
        }
        if (exitCode !== null && exitCode !== 0 && !resultSeen && !aborted) {
          emitDiagnostic(`Remote ${provider} exited with code ${exitCode}`);
        }
        try {
          client?.end();
        } catch {
          // The connection may already be closed.
        }
        resolve({ exitCode, aborted });
      };
      finishAfterAbort = finish;

      const handleLine = (line: string) => {
        let payload: Record<string, unknown> | null = null;
        try {
          payload = asRecord(JSON.parse(line));
        } catch {
          // Login profiles sometimes print a banner before the CLI starts.
          emitDiagnostic(line);
          return;
        }
        if (!payload) return;

        try {
          options.onRaw?.(payload);
        } catch (error) {
          console.error('[WARN] Remote AI: raw message listener failed:', error);
        }

        const type = asString(payload.type);
        if (provider === 'codex') {
          if (type === 'turn.completed' || type === 'turn.failed') resultSeen = true;
          return;
        }
        if (type === 'system' && asString(payload.subtype) === 'init') {
          emit({
            kind: 'session',
            sessionId: asString(payload.session_id),
            model: asString(payload.model),
            cwd: asString(payload.cwd),
          });
          return;
        }

        if (type === 'assistant') {
          const message = asRecord(payload.message);
          if (!message) return;
          const messageId = asString(message.id) ?? 'assistant';
          const content = Array.isArray(message.content) ? message.content : [];

          const text = content
            .map((block) => {
              const record = asRecord(block);
              return record && asString(record.type) === 'text' ? asString(record.text) ?? '' : '';
            })
            .join('');

          if (text) {
            const previous = assistantTextByMessage.get(messageId) ?? '';
            if (text !== previous) {
              const appended = previous.length > 0 && text.startsWith(previous)
                ? text.slice(previous.length)
                : text;
              emit({
                kind: 'assistant_text',
                text: appended,
                replace: previous.length > 0 && !text.startsWith(previous),
              });
              assistantTextByMessage.set(messageId, text);
            }
          }

          for (const block of content) {
            const record = asRecord(block);
            if (!record || asString(record.type) !== 'tool_use') continue;
            const id = asString(record.id);
            const name = asString(record.name);
            if (!id || !name || emittedTools.has(id)) continue;
            emittedTools.add(id);
            let input = '';
            try {
              input = truncate(JSON.stringify(record.input ?? null, null, 2), AGENT_TOOL_INPUT_LIMIT);
            } catch {
              input = '';
            }
            emit({ kind: 'tool_use', id, name, input });
          }
          return;
        }

        if (type === 'user') {
          const message = asRecord(payload.message);
          const content = message && Array.isArray(message.content) ? message.content : [];
          for (const block of content) {
            const record = asRecord(block);
            if (!record || asString(record.type) !== 'tool_result') continue;
            const toolUseId = asString(record.tool_use_id);
            if (!toolUseId || emittedToolResults.has(toolUseId)) continue;
            emittedToolResults.add(toolUseId);
            emit({
              kind: 'tool_result',
              toolUseId,
              isError: record.is_error === true,
              content: truncate(extractToolResultText(record.content), AGENT_TOOL_RESULT_LIMIT),
            });
          }
          return;
        }

        if (type === 'result') {
          resultSeen = true;
          const usage = asRecord(payload.usage);
          emit({
            kind: 'result',
            isError: payload.is_error === true,
            sessionId: asString(payload.session_id),
            text: truncate(asString(payload.result) ?? '', AGENT_RESULT_TEXT_LIMIT),
            costUsd: asNumber(payload.total_cost_usd),
            durationMs: asNumber(payload.duration_ms),
            inputTokens: usage ? asNumber(usage.input_tokens) : null,
            outputTokens: usage ? asNumber(usage.output_tokens) : null,
          });
        }
      };

      const appendOutput = (chunk: Buffer | string) => {
        lineBuffer += chunk.toString();
        if (lineBuffer.length > AGENT_LINE_LIMIT && !lineBuffer.includes('\n')) {
          // A single huge event (for example a large tool result) would grow
          // without bound. Keep the tail and skip the middle.
          lineBuffer = lineBuffer.slice(-AGENT_LINE_LIMIT);
        }
        let newlineIndex = lineBuffer.indexOf('\n');
        while (newlineIndex >= 0) {
          const line = lineBuffer.slice(0, newlineIndex).replace(/\r$/, '');
          lineBuffer = lineBuffer.slice(newlineIndex + 1);
          if (line.trim()) {
            handleLine(line);
          }
          newlineIndex = lineBuffer.indexOf('\n');
        }
      };

      client?.on('error', (error: Error) => {
        emitDiagnostic(`SSH connection error: ${error.message}`);
        finish();
      });
      client?.on('close', () => finish());

      client?.exec(command, (error, stream) => {
        if (error) {
          emitDiagnostic(error.message);
          finish();
          return;
        }

        channel = stream;

        if (aborted) {
          try {
            stream.signal('TERM');
          } catch {
            // The channel may not support signals.
          }
          try {
            stream.close();
          } catch {
            // Already closing.
          }
          return;
        }

        stream.on('data', appendOutput);
        stream.stderr.on('data', appendOutput);
        stream.on('exit', (code: number | null) => {
          exitCode = typeof code === 'number' ? code : null;
        });
        stream.on('close', () => finish());
        stream.on('error', (streamError: Error) => {
          emitDiagnostic(streamError.message);
          finish();
        });

        try {
          // The prompt goes over stdin so it never appears in the remote
          // process list or in shell history.
          stream.write(options.prompt);
          stream.end();
        } catch (writeError) {
          emitDiagnostic(writeError instanceof Error ? writeError.message : String(writeError));
          finish();
        }
      });
    });
  })();

  return {
    abort() {
      if (aborted) return;
      aborted = true;
      try {
        channel?.signal('TERM');
      } catch {
        // The channel may not support signals.
      }
      try {
        channel?.close();
      } catch {
        // Already closed.
      }
      try {
        client?.end();
      } catch {
        // Already closed.
      }
      // If the channel was still opening, nothing above will emit close. Give
      // the gateway a prompt completion instead of waiting for the run timer.
      finishAfterAbort?.();
    },
    done,
  };
}

