import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isRemoteProcessSignal,
  isValidRemotePid,
  parseRemoteProcessOutput,
} from '@/modules/remote-hosts/remote-processes.service.js';

test('parses ps rows and sorts by CPU descending', () => {
  const output = [
    '    PID    PPID USER     STAT     ELAPSED %CPU %MEM COMMAND',
    '    120       1 root     Ssl        1-02:03  0.4  1.2 /usr/bin/node server.js',
    '   2048     120 kali     S          00:03  7.5  0.8 claude --resume abc',
    '      9       2 root     S          10:00  0.0  0.0 [kworker/0:1]',
  ].join('\n');

  assert.deepEqual(parseRemoteProcessOutput(output), [
    {
      pid: 2048,
      ppid: 120,
      user: 'kali',
      stat: 'S',
      elapsed: '00:03',
      cpuPercent: 7.5,
      memoryPercent: 0.8,
      command: 'claude --resume abc',
    },
    {
      pid: 120,
      ppid: 1,
      user: 'root',
      stat: 'Ssl',
      elapsed: '1-02:03',
      cpuPercent: 0.4,
      memoryPercent: 1.2,
      command: '/usr/bin/node server.js',
    },
    {
      pid: 9,
      ppid: 2,
      user: 'root',
      stat: 'S',
      elapsed: '10:00',
      cpuPercent: 0,
      memoryPercent: 0,
      command: '[kworker/0:1]',
    },
  ]);
});

test('skips malformed and duplicate rows without dropping the valid ones', () => {
  const output = [
    'ps: warning: something odd happened',
    '  42 1 root S 00:01 0.1 0.2 /bin/sh',
    '  42 1 root S 00:01 0.1 0.2 duplicate',
    'not a process row',
    '  43 1 root S 00:02 0.2 0.2 /bin/bash',
  ].join('\n');

  const parsed = parseRemoteProcessOutput(output);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map((process) => process.pid), [43, 42]);
});

test('accepts only the signals the UI may send', () => {
  for (const signal of ['TERM', 'KILL', 'INT', 'HUP', 'STOP', 'CONT']) {
    assert.equal(isRemoteProcessSignal(signal), true);
  }
  for (const signal of ['KILLALL', 'TERM; rm -rf /', '', null, 9]) {
    assert.equal(isRemoteProcessSignal(signal), false);
  }
});

test('accepts only live process ids that are not init', () => {
  assert.equal(isValidRemotePid(2), true);
  assert.equal(isValidRemotePid(4_194_304), true);
  for (const pid of [1, 0, -1, 1.5, Number.NaN, 4_194_305]) {
    assert.equal(isValidRemotePid(pid), false);
  }
});
