import fs from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';

import type { Client, SFTPWrapper, Stats } from 'ssh2';

import {
  assertSafeRemotePath,
  buildCdArgument,
  connectSsh,
  singleQuote,
  type SshConnectionTarget,
} from '@/modules/remote-hosts/ssh-transport.service.js';

/** One entry of a remote directory, in the shape the file tree and browser use. */
export type RemoteFileEntry = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  isSymlink: boolean;
  size: number;
  mode: number;
  mtimeMs: number;
};

export type RemoteCommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export class RemoteFileError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 500) {
    super(message);
    this.name = 'RemoteFileError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const MAX_READ_FILE_BYTES = 25 * 1024 * 1024;
const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 120_000;

function toErrorCode(error: unknown): string {
  const record = error as { code?: unknown; message?: unknown } | null;
  const rawCode = typeof record?.code === 'number' ? record.code : null;
  if (rawCode === 2) return 'ENOENT';
  if (rawCode === 3) return 'EACCES';
  const message = typeof record?.message === 'string' ? record.message : '';
  if (/no such file|not found/i.test(message)) return 'ENOENT';
  if (/permission denied/i.test(message)) return 'EACCES';
  return 'EREMOTE';
}

function toRemoteFileError(error: unknown, fallback = 'Remote file operation failed'): RemoteFileError {
  if (error instanceof RemoteFileError) {
    return error;
  }
  const code = toErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  const statusCode = code === 'ENOENT' ? 404 : code === 'EACCES' ? 403 : 500;
  return new RemoteFileError(message || fallback, code, statusCode);
}

function getSftp(client: Client): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(sftp);
    });
  });
}

/**
 * Opens one SFTP session for a group of related operations. Every helper below
 * accepts either a target (opening and closing its own connection) or an
 * already-open SFTP session, so a recursive tree walk costs one handshake.
 */
export async function withRemoteSftp<T>(
  target: SshConnectionTarget,
  operation: (sftp: SFTPWrapper) => Promise<T>,
): Promise<T> {
  const { client } = await connectSsh(target);
  try {
    const sftp = await getSftp(client);
    return await operation(sftp);
  } finally {
    try {
      client.end();
    } catch {
      // The connection may already have closed after a channel error.
    }
  }
}

export async function normalizeRemotePath(
  target: SshConnectionTarget,
  remotePath: string,
): Promise<string> {
  const requested = assertSafeRemotePath(remotePath || '~');
  return withRemoteSftp(target, async (sftp) => {
    return await new Promise<string>((resolve, reject) => {
      // SFTP sessions start in the user's home directory, so `.` is the home
      // path even on servers that do not support tilde expansion.
      const lookup = requested === '~' ? '.' : requested.startsWith('~/') ? requested.slice(2) || '.' : requested;
      sftp.realpath(lookup, (error, absolutePath) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        if (requested === '~' || requested.startsWith('~/')) {
          resolve(absolutePath);
          return;
        }
        resolve(absolutePath);
      });
    });
  });
}

/**
 * Resolves a user-entered path that may not exist yet. `~` is expanded against
 * the SFTP home directory, then the result is normalized as a POSIX path.
 */
export async function resolveRemoteUserPath(
  target: SshConnectionTarget,
  requestedPath: string,
): Promise<string> {
  const requested = assertSafeRemotePath(requestedPath || '~');
  if (requested === '~' || requested.startsWith('~/')) {
    const home = await normalizeRemotePath(target, '~');
    const remainder = requested === '~' ? '' : requested.slice(2);
    return path.posix.resolve(home, remainder);
  }
  if (!requested.startsWith('/')) {
    return path.posix.resolve('/', requested);
  }
  return path.posix.resolve(requested);
}

export async function statRemotePath(
  target: SshConnectionTarget,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<Stats | null> {
  const run = async (session: SFTPWrapper) => await new Promise<Stats | null>((resolve, reject) => {
    session.stat(remotePath, (error, stats) => {
      if (error) {
        resolve(null);
        return;
      }
      resolve(stats);
    });
  });

  if (sftp) {
    return run(sftp);
  }
  return withRemoteSftp(target, run);
}

export async function lstatRemotePath(
  target: SshConnectionTarget,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<Stats | null> {
  const run = async (session: SFTPWrapper) => await new Promise<Stats | null>((resolve, reject) => {
    session.lstat(remotePath, (error, stats) => {
      if (error) {
        resolve(null);
        return;
      }
      resolve(stats);
    });
  });

  if (sftp) {
    return run(sftp);
  }
  return withRemoteSftp(target, run);
}

export async function listRemoteDirectory(
  target: SshConnectionTarget,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<RemoteFileEntry[]> {
  const run = async (session: SFTPWrapper) => await new Promise<RemoteFileEntry[]>((resolve, reject) => {
    session.readdir(remotePath, (error, entries) => {
      if (error) {
        reject(toRemoteFileError(error));
        return;
      }

      resolve(entries.map((entry) => {
        const isDirectory = entry.attrs.isDirectory();
        return {
          name: entry.filename,
          path: path.posix.join(remotePath, entry.filename),
          type: isDirectory ? 'directory' as const : 'file' as const,
          isSymlink: entry.attrs.isSymbolicLink(),
          size: Number(entry.attrs.size) || 0,
          mode: Number(entry.attrs.mode) || 0,
          mtimeMs: Number(entry.attrs.mtime) * 1000 || 0,
        };
      }));
    });
  });

  if (sftp) {
    return run(sftp);
  }
  return withRemoteSftp(target, run);
}

export async function readRemoteTextFile(
  target: SshConnectionTarget,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<string> {
  const run = async (session: SFTPWrapper) => {
    const stats = await new Promise<Stats>((resolve, reject) => {
      session.stat(remotePath, (error, fileStats) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve(fileStats);
      });
    });

    if (stats.isDirectory()) {
      throw new RemoteFileError('Path is a directory, not a file', 'EISDIR', 400);
    }
    if (Number(stats.size) > MAX_READ_FILE_BYTES) {
      throw new RemoteFileError(
        `File is too large to open (limit ${Math.floor(MAX_READ_FILE_BYTES / 1024 / 1024)}MB)`,
        'EFBIG',
        413,
      );
    }

    return await new Promise<string>((resolve, reject) => {
      session.readFile(remotePath, 'utf8', (error, data) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve(data.toString());
      });
    });
  };

  if (sftp) {
    return run(sftp);
  }
  return withRemoteSftp(target, run);
}

/** Downloads a remote file to a local path without buffering it in memory. */
export async function downloadRemoteFile(
  target: SshConnectionTarget,
  remotePath: string,
  localPath: string,
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    await new Promise<void>((resolve, reject) => {
      session.fastGet(remotePath, localPath, (error) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve();
      });
    });
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

export async function writeRemoteTextFile(
  target: SshConnectionTarget,
  remotePath: string,
  content: string,
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    await new Promise<void>((resolve, reject) => {
      session.writeFile(remotePath, content, 'utf8', (error) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve();
      });
    });
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

export async function makeRemoteDirectory(
  target: SshConnectionTarget,
  remotePath: string,
  recursive: boolean,
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    const targetPath = path.posix.resolve(remotePath);
    const directories: string[] = [];
    let cursor = targetPath;
    while (cursor !== '/' && cursor !== '.') {
      directories.unshift(cursor);
      const parent = path.posix.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    if (recursive) {
      directories.unshift('/');
    }

    for (const directory of directories) {
      const existing = await lstatRemotePath(target, directory, session);
      if (existing) {
        if (!existing.isDirectory()) {
          throw new RemoteFileError(`"${directory}" exists and is not a directory`, 'ENOTDIR', 400);
        }
        continue;
      }
      if (!recursive && directory !== targetPath) {
        continue;
      }
      await new Promise<void>((resolve, reject) => {
        session.mkdir(directory, (error) => {
          if (error) {
            reject(toRemoteFileError(error));
            return;
          }
          resolve();
        });
      });
    }
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

export async function renameRemotePath(
  target: SshConnectionTarget,
  oldPath: string,
  newPath: string,
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    await new Promise<void>((resolve, reject) => {
      session.rename(oldPath, newPath, (error) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve();
      });
    });
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

export async function removeRemotePath(
  target: SshConnectionTarget,
  remotePath: string,
  options: { recursive: boolean },
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    const stats = await lstatRemotePath(target, remotePath, session);
    if (!stats) {
      throw new RemoteFileError('File or directory not found', 'ENOENT', 404);
    }

    if (stats.isDirectory() && !stats.isSymbolicLink()) {
      if (!options.recursive) {
        await new Promise<void>((resolve, reject) => {
          session.rmdir(remotePath, (error) => {
            if (error) {
              reject(toRemoteFileError(error));
              return;
            }
            resolve();
          });
        });
        return;
      }

      const entries = await listRemoteDirectory(target, remotePath, session);
      for (const entry of entries) {
        await removeRemotePath(target, entry.path, options, session);
      }
      await new Promise<void>((resolve, reject) => {
        session.rmdir(remotePath, (error) => {
          if (error) {
            reject(toRemoteFileError(error));
            return;
          }
          resolve();
        });
      });
      return;
    }

    await new Promise<void>((resolve, reject) => {
      session.unlink(remotePath, (error) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve();
      });
    });
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

export async function uploadRemoteFile(
  target: SshConnectionTarget,
  localPath: string,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<void> {
  const run = async (session: SFTPWrapper) => {
    const parent = path.posix.dirname(remotePath);
    await makeRemoteDirectory(target, parent, true, session);
    await new Promise<void>((resolve, reject) => {
      session.fastPut(localPath, remotePath, (error) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve();
      });
    });
  };

  if (sftp) {
    await run(sftp);
    return;
  }
  await withRemoteSftp(target, run);
}

/**
 * Streams a remote file to the HTTP response. The SSH connection stays open
 * until the stream finishes, because closing it first would cut the download.
 */
export async function openRemoteFileStream(
  target: SshConnectionTarget,
  remotePath: string,
): Promise<Readable> {
  const { client } = await connectSsh(target);
  try {
    const sftp = await getSftp(client);
    const stats = await new Promise<Stats>((resolve, reject) => {
      sftp.stat(remotePath, (error, fileStats) => {
        if (error) {
          reject(toRemoteFileError(error));
          return;
        }
        resolve(fileStats);
      });
    });
    if (stats.isDirectory()) {
      client.end();
      throw new RemoteFileError('Path is a directory, not a file', 'EISDIR', 400);
    }

    const source = sftp.createReadStream(remotePath);
    const output = new PassThrough();
    source.on('error', (error: Error) => {
      output.destroy(toRemoteFileError(error));
      client.end();
    });
    source.on('end', () => client.end());
    source.pipe(output);
    return output;
  } catch (error) {
    client.end();
    throw error;
  }
}

/** Runs one shell command on the host and collects its output. */
export async function execRemoteCommand(
  target: SshConnectionTarget,
  command: string,
  options: { timeoutMs?: number } = {},
): Promise<RemoteCommandResult> {
  const { client } = await connectSsh(target);
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;

  return await new Promise<RemoteCommandResult>((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const finish = (result: RemoteCommandResult | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.end();
      } catch {
        // Already closed.
      }
      if (result instanceof Error) {
        reject(result);
        return;
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish(new RemoteFileError('Remote command timed out', 'ETIMEDOUT', 504));
    }, timeoutMs);

    client.once('error', (error: Error) => finish(error));
    client.exec(command, (error, channel) => {
      if (error) {
        finish(new RemoteFileError(error.message, 'ESSH', 502));
        return;
      }

      channel.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes <= MAX_COMMAND_OUTPUT_BYTES) {
          stdout += chunk.toString('utf8');
        }
      });
      channel.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= MAX_COMMAND_OUTPUT_BYTES) {
          stderr += chunk.toString('utf8');
        }
      });
      channel.on('close', (code: number | null) => {
        finish({ stdout, stderr, exitCode: typeof code === 'number' ? code : 1 });
      });
      channel.on('error', (streamError: Error) => {
        finish(new RemoteFileError(streamError.message, 'ESSH', 502));
      });
    });
  });
}

/** Runs `git` in a remote directory. Each argument is quoted, never interpolated raw. */
export async function runRemoteGit(
  target: SshConnectionTarget,
  remotePath: string,
  args: string[],
  options: { timeoutMs?: number } = {},
): Promise<RemoteCommandResult> {
  const safePath = assertSafeRemotePath(remotePath);
  const innerCommand = `cd -- ${buildCdArgument(safePath)} || exit 1; exec git ${args.map(singleQuote).join(' ')}`;
  const command = 'exec "${SHELL:-/bin/sh}" -lc ' + singleQuote(innerCommand);
  return execRemoteCommand(target, command, options);
}

/** Uploads a local temporary file to a remote destination, then removes the temporary file. */
export async function moveLocalFileToRemote(
  target: SshConnectionTarget,
  localPath: string,
  remotePath: string,
  sftp?: SFTPWrapper,
): Promise<void> {
  await uploadRemoteFile(target, localPath, remotePath, sftp);
  try {
    await fs.unlink(localPath);
  } catch {
    // The destination copy succeeded; a leftover temp file is harmless.
  }
}
