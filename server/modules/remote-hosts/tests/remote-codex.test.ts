import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { Client } from 'ssh2';

import type { RemoteHostsService } from '@/modules/remote-hosts/remote-hosts.service.js';
import type { AnyRecord } from '@/shared/types.js';

const directory = await mkdtemp(path.join(os.tmpdir(), 'remote-codex-'));
process.env.CLOUDCLI_REMOTE_TRANSCRIPTS_DIR = directory;
const { sessionsDb } = await import('@/modules/database/index.js');
const { providerRegistry } = await import('@/modules/providers/index.js');
const { createRemoteChatGateway } = await import('@/modules/remote-hosts/remote-chat.service.js');
const { runRemoteCodex } = await import('@/modules/remote-hosts/ssh-transport.service.js');
test.after(async () => { await rm(directory, { recursive: true, force: true }); });

const target = { hostname: 'example.invalid', port: 22, username: 'test', authType: 'password' as const, secret: 'test-only' };

function mockSsh(t: TestContext, events: AnyRecord[], exitCode = 0, diagnostic = '') {
  const commands: string[] = [];
  const prompts: string[] = [];
  t.mock.method(Client.prototype, 'connect', function (this: Client) {
    queueMicrotask(() => this.emit('ready'));
    return this;
  });
  t.mock.method(Client.prototype, 'end', function (this: Client) { return this; });
  t.mock.method(Client.prototype, 'exec', function (this: Client, command: string, callback: (...args: any[]) => void) {
    commands.push(command);
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      write: (prompt: string) => { prompts.push(prompt); },
      signal: () => undefined,
      close: () => stream.emit('close'),
      end: () => queueMicrotask(() => {
        if (diagnostic) stream.stderr.emit('data', diagnostic + '\n');
        const output = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
        stream.emit('data', output.slice(0, 13));
        stream.emit('data', output.slice(13));
        stream.emit('exit', exitCode);
        stream.emit('close');
      }),
    });
    callback(null, stream);
    return this;
  } as typeof Client.prototype.exec);
  return { commands, prompts };
}

const successfulTurn = [
  { type: 'thread.started', thread_id: 'remote-thread' },
  { type: 'item.started', item: { id: 'item_0', type: 'agent_message', text: 'Partial' } },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'Hello from the VM' } },
  { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'pwd', aggregated_output: '/workspace', exit_code: 0, status: 'completed' } },
  { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } },
];

test('remote Codex starts, resumes and retains both turns and tools in history', async (t) => {
  const ssh = mockSsh(t, successfulTurn, 0, 'Reading prompt from stdin...');
  let transcript = '';
  t.mock.method(sessionsDb, 'updateSessionTranscriptPath', (_id: string, file: string) => { transcript = file; });
  t.mock.method(sessionsDb, 'getSessionById', () => ({ jsonl_path: transcript }) as ReturnType<typeof sessionsDb.getSessionById>);
  const gateway = createRemoteChatGateway({ getConnectionTarget: () => target } as unknown as RemoteHostsService);
  const messages: AnyRecord[] = [];
  const discovered: string[] = [];
  const session = { provider: 'codex', provider_session_id: null as string | null, project_path: 'ssh://test/workspace', model: null, permission_mode: 'default' };
  for (const prompt of ['Hello $(literal)', 'Continue']) {
    await gateway.run({ userId: 1, sessionId: 'app-remote', session, command: prompt, options: {}, writer: {
      send: (message) => messages.push(message as AnyRecord), setSessionId: (id) => { discovered.push(id); },
    } });
    session.provider_session_id = 'remote-thread';
  }
  assert.deepEqual(discovered, ['remote-thread']);
  assert.deepEqual(ssh.prompts, ['Hello $(literal)', 'Continue']);
  assert.ok(ssh.commands[0].includes('codex'));
  assert.ok(!ssh.commands[0].includes('$(literal)'));
  assert.ok(ssh.commands[1].includes('resume'));
  assert.ok(ssh.commands[1].includes('remote-thread'));
  assert.equal(messages.filter((message) => message.kind === 'complete').length, 2);
  assert.ok(messages.filter((message) => message.kind === 'complete').every((message) => message.exitCode === 0));
  assert.ok(!messages.some((message) => message.kind === 'error'));
  const history = await providerRegistry.resolveProvider('codex').sessions.fetchHistory('app-remote');
  assert.equal(history.messages.filter((message) => message.kind === 'text' && message.role === 'user').length, 2);
  const answers = history.messages.filter((message) => message.kind === 'text' && message.role === 'assistant');
  assert.equal(answers.length, 2);
  assert.notEqual(answers[0].id, answers[1].id);
  assert.ok(history.messages.some((message) => message.kind === 'tool_use'));
  assert.match(await readFile(transcript, 'utf8'), /Hello from the VM/);
});

test('missing remote Codex reports an error and a failed completion', async (t) => {
  mockSsh(t, [], 127, 'codex: command not found');
  t.mock.method(sessionsDb, 'updateSessionTranscriptPath', () => undefined);
  const messages: AnyRecord[] = [];
  const gateway = createRemoteChatGateway({ getConnectionTarget: () => target } as unknown as RemoteHostsService);
  await gateway.run({ userId: 1, sessionId: 'missing-cli', session: { provider: 'codex', provider_session_id: null, project_path: 'ssh://test/workspace', model: null, permission_mode: null }, command: 'Hello', options: {}, writer: { send: (message) => messages.push(message as AnyRecord) } });
  assert.ok(messages.some((message) => message.kind === 'error'));
  assert.ok(messages.some((message) => message.kind === 'complete' && message.exitCode === 1));
});

test('remote Codex abort completes without leaving the SSH run open', async (t) => {
  mockSsh(t, []);
  const run = runRemoteCodex(target, { remotePath: '/workspace', prompt: 'hello', onEvent: () => undefined });
  run.abort();
  assert.equal((await run.done).aborted, true);
});
