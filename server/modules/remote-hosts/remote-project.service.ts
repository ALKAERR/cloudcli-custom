import type { RemoteHostsService } from '@/modules/remote-hosts/remote-hosts.service.js';
import {
  formatRemoteProjectPath,
  isRemoteProjectPath,
  parseRemoteProjectPath,
} from '@/modules/remote-hosts/project-location.js';
import {
  normalizeRemotePath,
  statRemotePath,
  type RemoteFileError,
} from '@/modules/remote-hosts/remote-files.service.js';
import type { SshConnectionTarget } from '@/modules/remote-hosts/ssh-transport.service.js';

export type ResolvedRemoteProject = {
  hostId: string;
  hostName: string;
  remotePath: string;
  target: SshConnectionTarget;
};

export class RemoteProjectError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'RemoteProjectError';
    this.status = status;
  }
}

/**
 * Bridges the virtual `ssh://host/path` project key to a saved host and the
 * SFTP transport. Every lookup is scoped to the signed-in user, so a project
 * id that references another user's host is treated as missing.
 */
export function createRemoteProjectService(remoteHosts: RemoteHostsService) {
  function resolve(userId: number, projectPath: string): ResolvedRemoteProject | null {
    const parsed = parseRemoteProjectPath(projectPath);
    if (!parsed) {
      return null;
    }

    const target = remoteHosts.getConnectionTarget(userId, parsed.hostId);
    return {
      hostId: parsed.hostId,
      hostName: target.name,
      remotePath: parsed.remotePath,
      target,
    };
  }

  return {
    isRemoteProject(projectPath: string): boolean {
      return isRemoteProjectPath(projectPath);
    },

    getHostTarget(userId: number, hostId: string): SshConnectionTarget & { name: string } {
      return remoteHosts.getConnectionTarget(userId, hostId);
    },

    resolve,

    require(userId: number, projectPath: string): ResolvedRemoteProject {
      const resolved = resolve(userId, projectPath);
      if (!resolved) {
        throw new RemoteProjectError('Project path is not a remote SSH project', 400);
      }
      return resolved;
    },

    /**
     * Registers a remote directory as a project. The directory itself is
     * created through the remote browser, so creation only verifies it.
     */
    async resolveDirectory(
      userId: number,
      hostId: string,
      requestedPath: string,
    ): Promise<{ projectPath: string; remotePath: string; hostName: string }> {
      const target = remoteHosts.getConnectionTarget(userId, hostId);
      const absolutePath = await normalizeRemotePath(target, requestedPath || '~');
      const stats = await statRemotePath(target, absolutePath);
      if (!stats) {
        throw new RemoteProjectError(
          `Remote directory does not exist: ${absolutePath}`,
          404,
        );
      }
      if (!stats.isDirectory()) {
        throw new RemoteProjectError('Remote path is not a directory', 400);
      }

      return {
        projectPath: formatRemoteProjectPath(hostId, absolutePath),
        remotePath: absolutePath,
        hostName: target.name,
      };
    },
  };
}

export type RemoteProjectService = ReturnType<typeof createRemoteProjectService>;

/** Maps a transport error to the HTTP status the remote-aware routes return. */
export function remoteErrorStatus(error: unknown): number {
  const status = (error as Partial<RemoteFileError> | null)?.statusCode;
  return typeof status === 'number' ? status : 500;
}
