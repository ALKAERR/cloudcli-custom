import path from 'node:path';

import { projectsDb } from '@/modules/database/index.js';
import {
  RemoteProjectError,
  formatRemoteProjectPath,
  parseRemoteProjectPath,
  type RemoteProjectService,
} from '@/modules/remote-hosts/index.js';
import { AppError } from '@/shared/utils.js';

type RemoteProjectInput = {
  projectPath: string;
  customName?: string | null;
  userId: number;
  hostId?: string | null;
};

type RemoteProjectApiView = {
  projectId: string;
  path: string;
  fullPath: string;
  displayName: string;
  customName: string | null;
  isArchived: boolean;
  isStarred: boolean;
  isRemote: true;
  sessions: [];
  sessionMeta: { hasMore: false; total: 0 };
};

/**
 * Registers an existing remote directory as a first-class project. The remote
 * path is stored as a virtual `ssh://` key and never touches the local FS.
 */
export async function createRemoteProject(
  input: RemoteProjectInput,
  remoteProjects: RemoteProjectService,
): Promise<{ outcome: 'created' | 'reactivated_archived'; project: RemoteProjectApiView }> {
  const parsed = parseRemoteProjectPath(input.projectPath);
  const hostId = input.hostId || parsed?.hostId || '';
  const requestedPath = parsed?.remotePath || input.projectPath;

  if (!hostId) {
    throw new AppError('hostId is required for a remote project', {
      code: 'REMOTE_HOST_REQUIRED',
      statusCode: 400,
    });
  }

  let resolved: { projectPath: string; remotePath: string };
  try {
    resolved = await remoteProjects.resolveDirectory(input.userId, hostId, requestedPath);
  } catch (error) {
    if (error instanceof RemoteProjectError) {
      throw new AppError(error.message, {
        code: error.status === 404 ? 'REMOTE_DIRECTORY_NOT_FOUND' : 'INVALID_REMOTE_PROJECT_PATH',
        statusCode: error.status,
      });
    }
    throw error;
  }

  const canonicalPath = formatRemoteProjectPath(hostId, resolved.remotePath);
  const customName = typeof input.customName === 'string' ? input.customName.trim() : '';
  const displayName = customName
    || path.posix.basename(resolved.remotePath)
    || resolved.remotePath;

  const persisted = projectsDb.createProjectPath(canonicalPath, displayName);
  if (persisted.outcome === 'active_conflict') {
    throw new AppError('Project path already exists and is active', {
      code: 'PROJECT_ALREADY_EXISTS',
      statusCode: 409,
      details: `Project path already exists: ${canonicalPath}`,
    });
  }

  const projectRow = persisted.project ?? projectsDb.getProjectPath(canonicalPath);
  if (!projectRow) {
    throw new AppError('Failed to resolve project after creation', {
      code: 'PROJECT_CREATE_FAILED',
      statusCode: 500,
    });
  }

  return {
    outcome: persisted.outcome,
    project: {
      projectId: projectRow.project_id,
      path: projectRow.project_path,
      fullPath: projectRow.project_path,
      displayName: projectRow.custom_project_name || displayName,
      customName: projectRow.custom_project_name,
      isArchived: Boolean(projectRow.isArchived),
      isStarred: Boolean(projectRow.isStarred),
      isRemote: true,
      sessions: [],
      sessionMeta: { hasMore: false, total: 0 },
    },
  };
}
