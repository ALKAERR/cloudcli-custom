import path from 'node:path';

/**
 * Remote projects are stored in the same `projects.project_path` column as
 * local ones, using a virtual `ssh://<hostId>/<absolute path>` form. Keeping a
 * single unique key means sessions, routes and starred projects keep working
 * unchanged; only the services that touch the filesystem branch on the kind.
 */
export const REMOTE_PROJECT_SCHEME = 'ssh://';

const HOST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export type RemoteProjectLocation = {
  hostId: string;
  remotePath: string;
};

export function isRemoteProjectPath(value: unknown): value is string {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith(REMOTE_PROJECT_SCHEME);
}

export function isValidSshHostId(value: unknown): value is string {
  return typeof value === 'string' && HOST_ID_PATTERN.test(value);
}

export function normalizeRemoteDirectoryPath(remotePath: string): string | null {
  if (typeof remotePath !== 'string') {
    return null;
  }
  if (remotePath.includes('\u0000') || remotePath.includes('\\') || CONTROL_CHARACTERS.test(remotePath)) {
    return null;
  }

  let candidate = remotePath.trim();
  if (!candidate.startsWith('/')) {
    return null;
  }

  // Normalize `.`/`..` and duplicate separators before the path is ever used
  // for a shell command or SFTP call.
  candidate = path.posix.normalize(candidate);
  if (candidate !== '/' && candidate.endsWith('/')) {
    candidate = candidate.replace(/\/+$/, '');
  }
  if (!candidate.startsWith('/') || candidate === '/') {
    return null;
  }
  return candidate;
}

export function parseRemoteProjectPath(value: unknown): RemoteProjectLocation | null {
  if (!isRemoteProjectPath(value)) {
    return null;
  }

  const trimmed = value.trim();
  const rest = trimmed.slice(REMOTE_PROJECT_SCHEME.length);
  const separatorIndex = rest.indexOf('/');
  if (separatorIndex <= 0) {
    return null;
  }

  const hostId = rest.slice(0, separatorIndex);
  if (!isValidSshHostId(hostId)) {
    return null;
  }

  const remotePath = normalizeRemoteDirectoryPath(rest.slice(separatorIndex));
  if (!remotePath) {
    return null;
  }

  return { hostId, remotePath };
}

export function formatRemoteProjectPath(hostId: string, remotePath: string): string {
  if (!isValidSshHostId(hostId)) {
    throw new Error('Invalid SSH host id');
  }
  const normalizedPath = normalizeRemoteDirectoryPath(remotePath);
  if (!normalizedPath) {
    throw new Error('Remote project path must be an absolute directory path');
  }
  return `${REMOTE_PROJECT_SCHEME}${hostId}${normalizedPath}`;
}

/**
 * `project-location` is the single place that decides whether a project path
 * refers to this machine or to a saved SSH host.
 */
export function getProjectLocation(projectPath: string): RemoteProjectLocation | { hostId: null; remotePath: null } {
  const remote = parseRemoteProjectPath(projectPath);
  return remote ?? { hostId: null, remotePath: null };
}

export function getRemoteProjectBaseName(projectPath: string): string {
  const remote = parseRemoteProjectPath(projectPath);
  if (!remote) {
    return '';
  }
  return path.posix.basename(remote.remotePath) || remote.remotePath;
}

/** Replaces the project portion of a remote path with the host display name. */
export function formatRemoteProjectLabel(projectPath: string, hostName: string): string {
  const remote = parseRemoteProjectPath(projectPath);
  if (!remote) {
    return projectPath;
  }
  return `${hostName}:${remote.remotePath}`;
}
