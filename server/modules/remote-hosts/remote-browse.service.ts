import { normalizeRemotePath, listRemoteDirectory } from '@/modules/remote-hosts/remote-files.service.js';
import type { RemoteProjectService } from '@/modules/remote-hosts/remote-project.service.js';

const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.venv',
  '__pycache__',
]);

/**
 * Lists the subdirectories of one directory on a saved SSH host. Used by the
 * project-creation wizard so the user can pick an existing remote folder
 * without typing an absolute path.
 */
export async function browseRemoteWorkspace(input: {
  remoteProjects: RemoteProjectService;
  userId: number;
  hostId: string;
  requestedPath: string | null;
}): Promise<{
  path: string;
  suggestions: Array<{ path: string; name: string; type: 'directory' }>;
}> {
  const connectionTarget = input.remoteProjects.getHostTarget(input.userId, input.hostId);
  const absolutePath = await normalizeRemotePath(connectionTarget, input.requestedPath || '~');
  const entries = await listRemoteDirectory(connectionTarget, absolutePath);
  const suggestions = entries
    .filter((entry) => entry.type === 'directory' && !IGNORED_DIRECTORY_NAMES.has(entry.name))
    .map((entry) => ({ path: entry.path, name: entry.name, type: 'directory' as const }))
    .sort((left, right) => {
      const leftHidden = left.name.startsWith('.');
      const rightHidden = right.name.startsWith('.');
      if (leftHidden && !rightHidden) return 1;
      if (!leftHidden && rightHidden) return -1;
      return left.name.localeCompare(right.name);
    });

  return { path: absolutePath, suggestions };
}
