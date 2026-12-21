import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const VERSION = 'v1';

let cachedKey: Buffer | null = null;

/**
 * The AES key lives beside the app's other private state, readable only by the
 * server user. It is deliberately separate from the SQLite file: a copied
 * database backup alone cannot decrypt the saved SSH passwords or keys.
 */
export function getSshSecretKeyPath(): string {
  return process.env.CLOUDCLI_SSH_STORE_KEY
    || path.join(os.homedir(), '.cloudcli', 'ssh-hosts.key');
}

function readOrCreateKey(): Buffer {
  if (cachedKey) {
    return cachedKey;
  }

  const keyPath = getSshSecretKeyPath();
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });

  try {
    const encoded = fs.readFileSync(keyPath, 'utf8').trim();
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== KEY_BYTES) {
      throw new Error(`SSH credential key at ${keyPath} has an invalid length`);
    }
    cachedKey = key;
    return key;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
    if (code !== 'ENOENT') {
      throw error;
    }
  }

  const key = crypto.randomBytes(KEY_BYTES);
  try {
    fs.writeFileSync(keyPath, `${key.toString('base64')}\n`, { flag: 'wx', mode: 0o600 });
    cachedKey = key;
    return key;
  } catch (error) {
    // Another request or worker may have created it between the read and the
    // write. Read that winner instead of failing a first-time save.
    const code = error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
    if (code !== 'EEXIST') {
      throw error;
    }
    const existing = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64');
    if (existing.length !== KEY_BYTES) {
      throw new Error(`SSH credential key at ${keyPath} has an invalid length`);
    }
    cachedKey = existing;
    return existing;
  }
}

/** Encrypts one credential with AES-256-GCM and a fresh random IV. */
export function encryptSshSecret(value: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', readOrCreateKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join('.');
}

/** Reverses `encryptSshSecret`. Throws when the payload or key is not valid. */
export function decryptSshSecret(payload: string): string {
  const [version, ivBase64, tagBase64, ciphertextBase64] = payload.split('.');
  if (version !== VERSION || !ivBase64 || !tagBase64 || !ciphertextBase64) {
    throw new Error('Stored SSH credential is not readable');
  }

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    readOrCreateKey(),
    Buffer.from(ivBase64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagBase64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextBase64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

/** Test-only hook so a unit test does not inherit the real user's key file. */
export function resetSshSecretKeyCacheForTests(): void {
  cachedKey = null;
}
