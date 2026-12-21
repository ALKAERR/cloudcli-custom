import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertSafeRemotePath,
  buildCdArgument,
  singleQuote,
} from '@/modules/remote-hosts/ssh-transport.service.js';

test('singleQuote keeps shell metacharacters literal', () => {
  assert.equal(singleQuote('plain'), `'plain'`);
  assert.equal(singleQuote(`a'b`), `'a'\\''b'`);
  assert.equal(
    singleQuote('$(touch /tmp/pwned); `id` && rm -rf ~'),
    `'$(touch /tmp/pwned); \`id\` && rm -rf ~'`,
  );
});

test('buildCdArgument expands only the home shorthand', () => {
  assert.equal(buildCdArgument('~'), '"$HOME"');
  assert.equal(buildCdArgument('~/work'), `"$HOME"/'work'`);
  assert.equal(buildCdArgument('/srv/app'), `'/srv/app'`);
  assert.equal(buildCdArgument('/tmp/a b'), `'/tmp/a b'`);
});

test('assertSafeRemotePath rejects characters that cannot reach a shell', () => {
  assert.equal(assertSafeRemotePath(''), '~');
  assert.equal(assertSafeRemotePath('  ~/work  '), '~/work');
  assert.throws(() => assertSafeRemotePath('/tmp/a\nb'), /invalid characters/);
  assert.throws(() => assertSafeRemotePath('/tmp/a\rb'), /invalid characters/);
  assert.throws(() => assertSafeRemotePath('/tmp/a\0b'), /invalid characters/);
});
