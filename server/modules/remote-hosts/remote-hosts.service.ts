import type { SshHostAuthType, SshHostMetadata, SshHostRow } from '@/modules/database/index.js';
import { sshHostsDb } from '@/modules/database/index.js';
import {
  decryptSshSecret,
  encryptSshSecret,
} from '@/modules/remote-hosts/ssh-secret.service.js';
import {
  probeSshHost,
  type SshConnectionTarget,
  type SshProbeResult,
} from '@/modules/remote-hosts/ssh-transport.service.js';
import {
  listRemoteProcesses,
  signalRemoteProcess,
  type RemoteProcessInfo,
  type RemoteProcessSignal,
} from '@/modules/remote-hosts/remote-processes.service.js';
import {
  syncRemoteSessions,
  type RemoteSessionSyncResult,
} from '@/modules/remote-hosts/remote-session-sync.service.js';

export type RemoteHostInput = {
  name?: unknown;
  hostname?: unknown;
  port?: unknown;
  username?: unknown;
  authType?: unknown;
  password?: unknown;
  privateKey?: unknown;
  passphrase?: unknown;
  hostId?: unknown;
};

export class RemoteHostError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'RemoteHostError';
    this.status = status;
  }
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readPort(value: unknown): number {
  const port = typeof value === 'number' ? value : Number.parseInt(readText(value), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RemoteHostError('Port must be a number between 1 and 65535');
  }
  return port;
}

function readHostname(value: unknown): string {
  const hostname = readText(value).trim();
  if (!hostname) {
    throw new RemoteHostError('Hostname is required');
  }
  if (hostname.length > 255 || /[\s/\\]/.test(hostname)) {
    throw new RemoteHostError('Hostname is not valid');
  }
  return hostname;
}

function readUsername(value: unknown): string {
  const username = readText(value).trim();
  if (!username) {
    throw new RemoteHostError('Username is required');
  }
  if (username.length > 128 || /[\s/\\]/.test(username)) {
    throw new RemoteHostError('Username is not valid');
  }
  return username;
}

function readAuthType(value: unknown, fallback: SshHostAuthType = 'password'): SshHostAuthType {
  const authType = readText(value) || fallback;
  if (authType !== 'password' && authType !== 'key') {
    throw new RemoteHostError('Authentication type must be password or key');
  }
  return authType;
}

function readSecret(input: RemoteHostInput): string | null {
  const raw = input.authType === 'key' ? input.privateKey : input.password;
  const value = readText(raw);
  if (!value) {
    return null;
  }
  if (value.length > 200_000) {
    throw new RemoteHostError('Credential is too large');
  }
  return input.authType === 'key' ? value.replace(/\r\n/g, '\n') : value;
}

function readPassphrase(input: RemoteHostInput): string | null {
  const value = readText(input.passphrase);
  return value.length > 0 ? value : null;
}

function displayName(name: string, hostname: string, username: string): string {
  return name || `${username}@${hostname}`;
}

function toMetadata(row: SshHostRow): SshHostMetadata {
  return {
    host_id: row.host_id,
    name: row.name,
    hostname: row.hostname,
    port: row.port,
    username: row.username,
    auth_type: row.auth_type,
    host_fingerprint: row.host_fingerprint,
    hasPassphrase: Boolean(row.passphrase_encrypted),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toConnectionTarget(row: SshHostRow): SshConnectionTarget {
  return {
    hostname: row.hostname,
    port: row.port,
    username: row.username,
    authType: row.auth_type,
    secret: decryptSshSecret(row.secret_encrypted),
    passphrase: row.passphrase_encrypted ? decryptSshSecret(row.passphrase_encrypted) : null,
    expectedFingerprint: row.host_fingerprint,
    onFingerprint: (fingerprint) => {
      sshHostsDb.rememberFingerprint(row.host_id, row.user_id, fingerprint);
    },
  };
}

function requireSavedHost(hostId: string, userId: number): SshHostRow {
  const row = sshHostsDb.getById(hostId, userId);
  if (!row) {
    throw new RemoteHostError('SSH host not found', 404);
  }
  return row;
}

export function createRemoteHostsService() {
  return {
    list(userId: number): SshHostMetadata[] {
      return sshHostsDb.list(userId).map(toMetadata);
    },

    get(userId: number, hostId: string): SshHostMetadata {
      return toMetadata(requireSavedHost(hostId, userId));
    },

    create(userId: number, input: RemoteHostInput): SshHostMetadata {
      const hostname = readHostname(input.hostname);
      const username = readUsername(input.username);
      const port = readPort(input.port ?? 22);
      const authType = readAuthType(input.authType);
      const secret = readSecret(input);
      if (!secret) {
        throw new RemoteHostError(
          authType === 'key' ? 'Private key is required' : 'Password is required',
        );
      }
      const passphrase = authType === 'key' ? readPassphrase(input) : null;

      const row = sshHostsDb.create({
        userId,
        name: displayName(readText(input.name).trim(), hostname, username),
        hostname,
        port,
        username,
        authType,
        secretEncrypted: encryptSshSecret(secret),
        passphraseEncrypted: passphrase ? encryptSshSecret(passphrase) : null,
      });
      return toMetadata(row);
    },

    update(userId: number, hostId: string, input: RemoteHostInput): SshHostMetadata {
      const current = requireSavedHost(hostId, userId);
      const hostname = input.hostname === undefined ? current.hostname : readHostname(input.hostname);
      const username = input.username === undefined ? current.username : readUsername(input.username);
      const port = input.port === undefined ? current.port : readPort(input.port);
      const authType = input.authType === undefined
        ? current.auth_type
        : readAuthType(input.authType, current.auth_type);

      const suppliedSecret = readSecret({ ...input, authType });
      if (authType !== current.auth_type && !suppliedSecret) {
        throw new RemoteHostError(
          authType === 'key' ? 'A private key is required' : 'A password is required',
        );
      }

      // Changing the destination invalidates the key that was trusted for the
      // old one. Port matters too, since a different service can answer there.
      const destinationChanged = hostname !== current.hostname || port !== current.port;
      const suppliedPassphrase = input.passphrase === undefined ? undefined : readPassphrase(input);
      const passphrase = suppliedPassphrase === undefined
        ? current.passphrase_encrypted
        : (suppliedPassphrase ? encryptSshSecret(suppliedPassphrase) : null);

      const row = sshHostsDb.update(hostId, userId, {
        name: input.name === undefined
          ? current.name
          : displayName(readText(input.name).trim(), hostname, username),
        hostname,
        username,
        port,
        authType,
        secretEncrypted: suppliedSecret ? encryptSshSecret(suppliedSecret) : undefined,
        passphraseEncrypted: authType === 'key' ? passphrase : null,
        hostFingerprint: destinationChanged ? null : undefined,
      });
      if (!row) {
        throw new RemoteHostError('SSH host not found', 404);
      }
      return toMetadata(row);
    },

    remove(userId: number, hostId: string): void {
      if (!sshHostsDb.delete(hostId, userId)) {
        throw new RemoteHostError('SSH host not found', 404);
      }
    },

    clearFingerprint(userId: number, hostId: string): SshHostMetadata {
      requireSavedHost(hostId, userId);
      sshHostsDb.clearFingerprint(hostId, userId);
      return toMetadata(requireSavedHost(hostId, userId));
    },

    /**
     * Tests a host. With `hostId`, the saved credential and fingerprint are used
     * unless the request supplies a replacement secret, which is what the edit
     * form needs to validate a new key before saving it.
     */
    async test(userId: number, input: RemoteHostInput, hostId?: string): Promise<SshProbeResult> {
      const saved = hostId ? requireSavedHost(hostId, userId) : null;
      const hostname = input.hostname === undefined
        ? saved?.hostname ?? readHostname(input.hostname)
        : readHostname(input.hostname);
      const username = input.username === undefined
        ? saved?.username ?? readUsername(input.username)
        : readUsername(input.username);
      const port = input.port === undefined
        ? saved?.port ?? readPort(22)
        : readPort(input.port);
      const authType = input.authType === undefined
        ? saved?.auth_type ?? readAuthType('password')
        : readAuthType(input.authType);

      const suppliedSecret = readSecret({ ...input, authType });
      let secret = suppliedSecret;
      let passphrase = readPassphrase(input);
      if (!secret && saved) {
        secret = decryptSshSecret(saved.secret_encrypted);
        passphrase = saved.passphrase_encrypted
          ? decryptSshSecret(saved.passphrase_encrypted)
          : null;
      }
      if (!secret) {
        throw new RemoteHostError(
          authType === 'key' ? 'Private key is required' : 'Password is required',
        );
      }

      const savedDestinationMatches = Boolean(
        saved && saved.hostname === hostname && saved.port === port,
      );

      return probeSshHost({
        hostname,
        port,
        username,
        authType,
        secret,
        passphrase: authType === 'key' ? passphrase : null,
        expectedFingerprint: savedDestinationMatches ? saved?.host_fingerprint ?? null : null,
        onFingerprint: savedDestinationMatches
          ? (fingerprint) => sshHostsDb.rememberFingerprint(saved!.host_id, userId, fingerprint)
          : undefined,
      });
    },

    /** Resolves a saved row into what the terminal transport needs. */
    getConnectionTarget(userId: number, hostId: string): SshConnectionTarget & { name: string } {
      const row = requireSavedHost(hostId, userId);
      return { ...toConnectionTarget(row), name: row.name };
    },

    /** Returns the remote process table, scoped to one of the user's saved hosts. */
    async listProcesses(
      userId: number,
      hostId: string,
    ): Promise<{
      hostId: string;
      hostName: string;
      processes: RemoteProcessInfo[];
    }> {
      const row = requireSavedHost(hostId, userId);
      return {
        hostId: row.host_id,
        hostName: row.name,
        processes: await listRemoteProcesses(toConnectionTarget(row)),
      };
    },

    /** Sends one validated signal to a process on the user's saved host. */
    async signalProcess(
      userId: number,
      hostId: string,
      pid: number,
      signal: RemoteProcessSignal,
    ): Promise<{
      hostId: string;
      hostName: string;
      pid: number;
      signal: RemoteProcessSignal;
    }> {
      const row = requireSavedHost(hostId, userId);
      await signalRemoteProcess(toConnectionTarget(row), pid, signal);
      return { hostId: row.host_id, hostName: row.name, pid, signal };
    },

    /**
     * Imports the Claude Code projects and sessions already present on a saved
     * host into the local DB and transcript mirror. The sidebar then lists the
     * host's projects and sessions without the user having to open each one.
     */
    async syncSessions(
      userId: number,
      hostId: string,
      force = false,
    ): Promise<RemoteSessionSyncResult> {
      const row = requireSavedHost(hostId, userId);
      return syncRemoteSessions(toConnectionTarget(row), row.host_id, row.name, { force });
    },
  };
}

export type RemoteHostsService = ReturnType<typeof createRemoteHostsService>;
