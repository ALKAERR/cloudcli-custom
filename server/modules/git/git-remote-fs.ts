import { getRemoteGitContext } from '@/modules/git/git-remote-context.js';
import {
  listRemoteDirectory,
  readRemoteTextFile,
  removeRemotePath,
  statRemotePath,
} from '@/modules/remote-hosts/index.js';

type LocalFileSystem = typeof import('node:fs/promises');

function createFileSystemError(code: string, message: string, targetPath: string): NodeJS.ErrnoException {
  const error = new Error(`${message}: ${targetPath}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/**
 * The Git routes only touch a small filesystem surface. When a request has a
 * remote context, that surface is served through SFTP; otherwise calls go to
 * the injected local filesystem unchanged.
 */
export function createRemoteAwareGitFileSystem(localFileSystem: LocalFileSystem): LocalFileSystem {
  return {
    ...localFileSystem,

    async access(targetPath: string) {
      const remote = getRemoteGitContext();
      if (!remote) {
        return localFileSystem.access(targetPath);
      }
      const stats = await statRemotePath(remote.target, targetPath);
      if (!stats) {
        throw createFileSystemError('ENOENT', 'ENOENT', targetPath);
      }
    },

    async stat(targetPath: string) {
      const remote = getRemoteGitContext();
      if (!remote) {
        return localFileSystem.stat(targetPath);
      }
      const stats = await statRemotePath(remote.target, targetPath);
      if (!stats) {
        throw createFileSystemError('ENOENT', 'ENOENT', targetPath);
      }
      return stats as unknown as Awaited<ReturnType<LocalFileSystem['stat']>>;
    },

    async readFile(targetPath: string) {
      const remote = getRemoteGitContext();
      if (!remote) {
        return localFileSystem.readFile(targetPath, 'utf8') as Promise<never>;
      }
      const content = await readRemoteTextFile(remote.target, targetPath);
      return content as never;
    },

    async rm(targetPath: string, options?: { recursive?: boolean; force?: boolean }) {
      const remote = getRemoteGitContext();
      if (!remote) {
        return localFileSystem.rm(targetPath, options);
      }
      try {
        await removeRemotePath(remote.target, targetPath, {
          recursive: Boolean(options?.recursive),
        });
      } catch (error) {
        if (options?.force && (error as { code?: string }).code === 'ENOENT') {
          return;
        }
        throw error;
      }
    },

    async unlink(targetPath: string) {
      const remote = getRemoteGitContext();
      if (!remote) {
        return localFileSystem.unlink(targetPath);
      }
      await removeRemotePath(remote.target, targetPath, { recursive: false });
    },
  } as LocalFileSystem;
}

/** Lists remote directory names for callers that only need entry names. */
export async function readRemoteDirectoryNames(targetPath: string): Promise<string[]> {
  const remote = getRemoteGitContext();
  if (!remote) {
    throw new Error('No remote git context');
  }
  const entries = await listRemoteDirectory(remote.target, targetPath);
  return entries.map((entry) => entry.name);
}
