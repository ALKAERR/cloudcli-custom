import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  decryptSshSecret,
  encryptSshSecret,
  resetSshSecretKeyCacheForTests,
} from '@/modules/remote-hosts/ssh-secret.service.js';

async function withIsolatedKey(runTest: () => Promise<void> | void): Promise<void> {
  const previousKeyPath = process.env.CLOUDCLI_SSH_STORE_KEY;
  const directory = await mkdtemp(path.join(tmpdir(), 'cloudcli-ssh-key-'));
  process.env.CLOUDCLI_SSH_STORE_KEY = path.join(directory, 'ssh-hosts.key');
  resetSshSecretKeyCacheForTests();

  try {
    await runTest();
  } finally {
    resetSshSecretKeyCacheForTests();
    if (previousKeyPath === undefined) {
      delete process.env.CLOUDCLI_SSH_STORE_KEY;
    } else {
      process.env.CLOUDCLI_SSH_STORE_KEY = previousKeyPath;
    }
    await rm(directory, { recursive: true, force: true });
  }
}

test('encrypts and decrypts a password or private key round-trip', async () => {
  await withIsolatedKey(() => {
    const secret = 'correct horse battery staple\nwith newlines';
    const payload = encryptSshSecret(secret);

    assert.notEqual(payload, secret);
    assert.equal(decryptSshSecret(payload), secret);
  });
});

test('uses a fresh IV so the same secret never produces the same payload', async () => {
  await withIsolatedKey(() => {
    const first = encryptSshSecret('same-secret');
    const second = encryptSshSecret('same-secret');

    assert.notEqual(first, second);
    assert.equal(decryptSshSecret(first), 'same-secret');
    assert.equal(decryptSshSecret(second), 'same-secret');
  });
});

test('rejects a tampered ciphertext instead of returning corrupted data', async () => {
  await withIsolatedKey(() => {
    const [version, iv, tag, ciphertext] = encryptSshSecret('sensitive').split('.');
    const bytes = Buffer.from(ciphertext, 'base64');
    bytes[0] ^= 0xff;

    assert.throws(() =>
      decryptSshSecret([version, iv, tag, bytes.toString('base64')].join('.')),
    );
  });
});

test('a payload encrypted under another key cannot be decrypted', async () => {
  let payload = '';
  await withIsolatedKey(() => {
    payload = encryptSshSecret('host-password');
  });

  await withIsolatedKey(() => {
    assert.throws(() => decryptSshSecret(payload));
  });
});

test('rejects a key file with an invalid length', async () => {
  const previousKeyPath = process.env.CLOUDCLI_SSH_STORE_KEY;
  const directory = await mkdtemp(path.join(tmpdir(), 'cloudcli-ssh-bad-key-'));
  const keyPath = path.join(directory, 'ssh-hosts.key');
  process.env.CLOUDCLI_SSH_STORE_KEY = keyPath;
  resetSshSecretKeyCacheForTests();
  await writeFile(keyPath, Buffer.alloc(8).toString('base64'));

  try {
    assert.throws(() => encryptSshSecret('x'), /invalid length/);
  } finally {
    resetSshSecretKeyCacheForTests();
    if (previousKeyPath === undefined) {
      delete process.env.CLOUDCLI_SSH_STORE_KEY;
    } else {
      process.env.CLOUDCLI_SSH_STORE_KEY = previousKeyPath;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
