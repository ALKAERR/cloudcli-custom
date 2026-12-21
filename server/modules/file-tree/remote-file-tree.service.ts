import fs from 'node:fs/promises';
import path from 'node:path';

import ignore from 'ignore';

import {
  RemoteFileError,
  listRemoteDirectory,
  lstatRemotePath,
  makeRemoteDirectory,
  normalizeRemotePath,
  openRemoteFileStream,
  readRemoteTextFile,
  removeRemotePath,
  renameRemotePath,
  statRemotePath,
  uploadRemoteFile,
  withRemoteSftp,
  writeRemoteTextFile,
  type RemoteFileEntry,
  type RemoteProjectService,
  type ResolvedRemoteProject,
} from '@/modules/remote-hosts/index.js';
import { getRequestUserId } from '@/shared/request-context.js';
import type {
  FileTreeNode,
  FileTreeLogger,
  FileTreeServices,
  FileTreeUploadedFile,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const HARD_EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules', '.git', '.svn', '.hg',
]);

const IGNORED_DIRECTORY_NAMES = new Set([
  ...HARD_EXCLUDED_DIRECTORY_NAMES,
  'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'venv', '.venv',
  'target', 'vendor',
  '.gradle', '.idea', 'coverage', '.nyc_output',
]);

const MAXIMUM_FILE_TREE_ENTRIES = 10_000;

type RemoteFileTreeDependencies = {
  localServices: FileTreeServices;
  remoteProjects: RemoteProjectService;
  getProjectPathById: (projectId: string) => Promise<string | null>;
  resolveMimeType: (filePath: string) => string;
  logger: FileTreeLogger;
};

type RemoteProjectTarget = ResolvedRemoteProject & {
  projectPath: string;
};

function createError(message: string, statusCode: number, code: string): AppError {
  return new AppError(message, { statusCode, code });
}

function mapRemoteError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  if (error instanceof RemoteFileError) {
    throw createError(error.message, error.statusCode, error.code);
  }
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : 'REMOTE_FILE_TREE_ERROR';
  const statusCode = code === 'ENOENT' ? 404 : code === 'EACCES' ? 403 : 502;
  throw createError(message || 'Remote file operation failed', statusCode, code);
}

function resolveRemotePathInsideProject(projectRoot: string, targetPath: string): string {
  if (typeof targetPath !== 'string' || targetPath.includes('\u0000')) {
    throw createError('Invalid path', 400, 'INVALID_PATH');
  }

  const resolvedPath = targetPath.startsWith('/')
    ? path.posix.resolve(targetPath)
    : path.posix.resolve(projectRoot, targetPath);
  const normalizedRoot = projectRoot.replace(/\/+$/, '') || '/';

  if (resolvedPath !== normalizedRoot && !resolvedPath.startsWith(`${normalizedRoot}/`)) {
    throw createError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
  }

  return resolvedPath;
}

function validateRemoteFilename(name: string): void {
  if (!name.trim()) {
    throw createError('Filename cannot be empty', 400, 'INVALID_FILENAME');
  }
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) {
    throw createError('Filename contains invalid characters', 400, 'INVALID_FILENAME');
  }
  if (/^\.+$/.test(name)) {
    throw createError('Filename cannot be only dots', 400, 'INVALID_FILENAME');
  }
}

function permissionBitsToRwx(permissionBits: number): string {
  return `${permissionBits & 4 ? 'r' : '-'}${permissionBits & 2 ? 'w' : '-'}${permissionBits & 1 ? 'x' : '-'}`;
}

type RemoteTreeFilter = (entry: RemoteFileEntry) => boolean;

function createRemoteGitignoreFilter(
  projectRoot: string,
  gitignoreContent: string,
): RemoteTreeFilter {
  const gitignore = ignore().add(gitignoreContent);
  return (entry) => {
    if (entry.type === 'directory' && HARD_EXCLUDED_DIRECTORY_NAMES.has(entry.name)) {
      return false;
    }
    const relativePath = path.posix.relative(projectRoot, entry.path);
    return !gitignore.ignores(entry.type === 'directory' ? `${relativePath}/` : relativePath);
  };
}

function defaultRemoteTreeFilter(entry: RemoteFileEntry): boolean {
  if (entry.type !== 'directory') {
    return true;
  }
  return !IGNORED_DIRECTORY_NAMES.has(entry.name);
}

/**
 * A directory inside the project can be unreadable by the SSH user (root-only
 * system folders, per-user homes, a path that disappeared mid-walk). That must
 * cost only that directory's children, not the whole tree: the request would
 * otherwise fail with 403/404 for a project whose other files are readable.
 *
 * Every SFTP helper wraps a failed operation in `RemoteFileError`, including
 * servers that report the failure as a generic status ("Failure") instead of
 * "Permission denied". Connection and handshake failures reject with a plain
 * `Error` before an SFTP session exists, so those still abort the walk.
 */
function isUnreadableRemoteTreeDirectory(error: unknown): boolean {
  return error instanceof RemoteFileError;
}

/**
 * Wraps the local File Tree service: every method resolves the project's stored
 * path first and only delegates to SSH when that path is a remote project.
 * Local behavior, including workspace-path validation, stays untouched.
 */
export function createRemoteAwareFileTreeServices(
  dependencies: RemoteFileTreeDependencies,
): FileTreeServices {
  const {
    localServices,
    remoteProjects,
    getProjectPathById,
    resolveMimeType,
    logger,
  } = dependencies;

  async function resolveRemoteProject(projectId: string): Promise<RemoteProjectTarget | null> {
    const projectPath = await getProjectPathById(projectId);
    if (!projectPath) {
      throw createError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }
    if (!remoteProjects.isRemoteProject(projectPath)) {
      return null;
    }

    const userId = getRequestUserId();
    if (!userId) {
      throw createError('Authentication is required', 401, 'AUTH_REQUIRED');
    }

    const remote = remoteProjects.resolve(userId, projectPath);
    if (!remote) {
      throw createError('Invalid remote project path', 400, 'INVALID_REMOTE_PROJECT_PATH');
    }
    return { ...remote, projectPath };
  }

  async function buildRemoteTree(
    project: RemoteProjectTarget,
    maximumDepth: number,
    respectGitignore: boolean,
  ): Promise<FileTreeNode[]> {
    return withRemoteSftp(project.target, async (sftp) => {
      let filter: RemoteTreeFilter = defaultRemoteTreeFilter;
      if (respectGitignore) {
        try {
          const gitignoreContent = await readRemoteTextFile(
            project.target,
            path.posix.join(project.remotePath, '.gitignore'),
            sftp,
          );
          filter = createRemoteGitignoreFilter(project.remotePath, gitignoreContent);
        } catch (error) {
          if (!(error instanceof RemoteFileError) || error.code !== 'ENOENT') {
            logger.error('Error reading remote .gitignore', error);
          }
        }
      }

      const remainingEntries = { value: MAXIMUM_FILE_TREE_ENTRIES };

      const build = async (directoryPath: string, currentDepth: number): Promise<FileTreeNode[]> => {
        const entries = await listRemoteDirectory(project.target, directoryPath, sftp);
        const visibleEntries = entries.filter((entry) => {
          if (!filter(entry)) {
            return false;
          }
          remainingEntries.value -= 1;
          if (remainingEntries.value < 0) {
            throw createError(
              `Project file tree exceeds the ${MAXIMUM_FILE_TREE_ENTRIES.toLocaleString()} entry limit. Choose a narrower project directory or add ignore rules.`,
              413,
              'FILE_TREE_TOO_LARGE',
            );
          }
          return true;
        });

        const nodes = await Promise.all(visibleEntries.map(async (entry): Promise<FileTreeNode> => {
          const ownerPermissions = (entry.mode >> 6) & 7;
          const groupPermissions = (entry.mode >> 3) & 7;
          const otherPermissions = entry.mode & 7;
          const node: FileTreeNode = {
            name: entry.name,
            path: entry.path,
            type: entry.type,
            size: entry.size,
            modified: entry.mtimeMs ? new Date(entry.mtimeMs).toISOString() : null,
            permissions: `${ownerPermissions}${groupPermissions}${otherPermissions}`,
            permissionsRwx: permissionBitsToRwx(ownerPermissions)
              + permissionBitsToRwx(groupPermissions)
              + permissionBitsToRwx(otherPermissions),
          };
          if (entry.isSymlink) {
            node.isSymlink = true;
          }

          if (entry.type === 'directory' && currentDepth < maximumDepth && !entry.isSymlink) {
            try {
              node.children = await build(entry.path, currentDepth + 1);
            } catch (error) {
              // Keep the directory visible but childless; only its own listing
              // failed. A lost connection or handshake failure is a plain Error
              // and still aborts the walk.
              if (!isUnreadableRemoteTreeDirectory(error)) {
                throw error;
              }
            }
          }
          return node;
        }));

        return nodes.sort((left, right) => {
          if (left.type !== right.type) {
            return left.type === 'directory' ? -1 : 1;
          }
          return left.name.localeCompare(right.name);
        });
      };

      return build(project.remotePath, 0);
    });
  }

  async function cleanupTemporaryFiles(files: FileTreeUploadedFile[]): Promise<void> {
    await Promise.all(files.map(async (file) => {
      try {
        await fs.unlink(file.temporaryPath);
      } catch {
        // Already moved or removed.
      }
    }));
  }

  return {
    browseWorkspace: (inputPath) => localServices.browseWorkspace(inputPath),
    createWorkspaceFolder: (folderPath) => localServices.createWorkspaceFolder(folderPath),

    async readTextFile(projectId, filePath) {
      const project = await resolveRemoteProject(projectId);
      if (!project) {
        return localServices.readTextFile(projectId, filePath);
      }

      const resolvedPath = resolveRemotePathInsideProject(project.remotePath, filePath);
      try {
        const content = await readRemoteTextFile(project.target, resolvedPath);
        return { content, path: resolvedPath };
      } catch (error) {
        mapRemoteError(error);
      }
    },

    async openFile(projectId, filePath) {
      const project = await resolveRemoteProject(projectId);
      if (!project) {
        return localServices.openFile(projectId, filePath);
      }

      const resolvedPath = resolveRemotePathInsideProject(project.remotePath, filePath);
      try {
        const stream = await openRemoteFileStream(project.target, resolvedPath);
        return { contentType: resolveMimeType(resolvedPath), stream };
      } catch (error) {
        mapRemoteError(error);
      }
    },

    async saveTextFile(projectId, filePath, content) {
      const project = await resolveRemoteProject(projectId);
      if (!project) {
        return localServices.saveTextFile(projectId, filePath, content);
      }

      const resolvedPath = resolveRemotePathInsideProject(project.remotePath, filePath);
      try {
        await writeRemoteTextFile(project.target, resolvedPath, content);
      } catch (error) {
        mapRemoteError(error);
      }
      return { success: true, path: resolvedPath, message: 'File saved successfully' };
    },

    async listProjectFiles(projectId, options) {
      const project = await resolveRemoteProject(projectId);
      if (!project) {
        return localServices.listProjectFiles(projectId, options);
      }

      try {
        const stats = await statRemotePath(project.target, project.remotePath);
        if (!stats) {
          throw createError(
            `Project path not found: ${project.remotePath}`,
            404,
            'PROJECT_PATH_NOT_FOUND',
          );
        }
        return await buildRemoteTree(project, 10, options?.respectGitignore ?? false);
      } catch (error) {
        mapRemoteError(error);
      }
    },

    async createEntry(input) {
      const project = await resolveRemoteProject(input.projectId);
      if (!project) {
        return localServices.createEntry(input);
      }

      validateRemoteFilename(input.name);
      const targetPath = input.parentPath
        ? path.posix.join(input.parentPath, input.name)
        : path.posix.join(project.remotePath, input.name);
      const resolvedPath = resolveRemotePathInsideProject(project.remotePath, targetPath);

      try {
        const existing = await lstatRemotePath(project.target, resolvedPath);
        if (existing) {
          throw createError(
            `${input.type === 'file' ? 'File' : 'Directory'} already exists`,
            409,
            'FILE_TREE_ENTRY_EXISTS',
          );
        }

        if (input.type === 'directory') {
          await makeRemoteDirectory(project.target, resolvedPath, false);
        } else {
          const parentDirectory = path.posix.dirname(resolvedPath);
          const parentStats = await statRemotePath(project.target, parentDirectory);
          if (!parentStats) {
            throw createError('Parent directory not found', 404, 'PARENT_DIRECTORY_NOT_FOUND');
          }
          await writeRemoteTextFile(project.target, resolvedPath, '');
        }
      } catch (error) {
        mapRemoteError(error);
      }

      return {
        success: true,
        path: resolvedPath,
        name: input.name,
        type: input.type,
        message: `${input.type === 'file' ? 'File' : 'Directory'} created successfully`,
      };
    },

    async renameEntry(input) {
      const project = await resolveRemoteProject(input.projectId);
      if (!project) {
        return localServices.renameEntry(input);
      }

      validateRemoteFilename(input.newName);
      const resolvedOldPath = resolveRemotePathInsideProject(project.remotePath, input.oldPath);
      try {
        const existing = await lstatRemotePath(project.target, resolvedOldPath);
        if (!existing) {
          throw createError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
        }

        const resolvedNewPath = path.posix.join(path.posix.dirname(resolvedOldPath), input.newName);
        resolveRemotePathInsideProject(project.remotePath, resolvedNewPath);
        if (await lstatRemotePath(project.target, resolvedNewPath)) {
          throw createError(
            'A file or directory with this name already exists',
            409,
            'FILE_TREE_ENTRY_EXISTS',
          );
        }

        await renameRemotePath(project.target, resolvedOldPath, resolvedNewPath);
        return {
          success: true as const,
          oldPath: resolvedOldPath,
          newPath: resolvedNewPath,
          newName: input.newName,
          message: 'Renamed successfully',
        };
      } catch (error) {
        mapRemoteError(error);
      }
    },

    async deleteEntry(input) {
      const project = await resolveRemoteProject(input.projectId);
      if (!project) {
        return localServices.deleteEntry(input);
      }

      const resolvedPath = resolveRemotePathInsideProject(project.remotePath, input.targetPath);
      if (resolvedPath === project.remotePath) {
        throw createError(
          'Cannot delete project root directory',
          403,
          'PROJECT_ROOT_DELETE_FORBIDDEN',
        );
      }

      try {
        const stats = await lstatRemotePath(project.target, resolvedPath);
        if (!stats) {
          throw createError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
        }

        await removeRemotePath(project.target, resolvedPath, {
          recursive: stats.isDirectory() && !stats.isSymbolicLink(),
        });
        return {
          success: true as const,
          path: resolvedPath,
          type: stats.isDirectory() ? 'directory' as const : 'file' as const,
          message: 'Deleted successfully',
        };
      } catch (error) {
        mapRemoteError(error);
      }
    },

    async storeUploadedFiles(input) {
      const project = await resolveRemoteProject(input.projectId);
      if (!project) {
        return localServices.storeUploadedFiles(input);
      }

      try {
        if (input.files.length === 0) {
          throw createError('No files provided', 400, 'UPLOAD_FILES_REQUIRED');
        }

        const targetDirectory = !input.targetPath || input.targetPath === '.' || input.targetPath === './'
          ? project.remotePath
          : resolveRemotePathInsideProject(project.remotePath, input.targetPath);

        const uploadedFiles = await withRemoteSftp(project.target, async (sftp) => {
          const targetStats = await statRemotePath(project.target, targetDirectory, sftp);
          if (!targetStats) {
            await makeRemoteDirectory(project.target, targetDirectory, true, sftp);
          }

          const uploaded: Array<{ name: string; path: string; size: number; mimeType: string }> = [];
          for (let index = 0; index < input.files.length; index += 1) {
            const file = input.files[index];
            const fileName = input.relativePaths[index] || file.originalName;
            const destinationPath = path.posix.join(targetDirectory, fileName);

            try {
              resolveRemotePathInsideProject(project.remotePath, destinationPath);
            } catch (error) {
              if (error instanceof AppError && error.statusCode === 403) {
                await cleanupTemporaryFiles([file]);
                continue;
              }
              throw error;
            }

            await uploadRemoteFile(project.target, file.temporaryPath, destinationPath, sftp);
            try {
              await fs.unlink(file.temporaryPath);
            } catch {
              // The remote copy succeeded; a leftover temp file is harmless.
            }
            uploaded.push({
              name: fileName,
              path: destinationPath,
              size: file.size,
              mimeType: file.mimeType,
            });
          }

          return uploaded;
        });

        return {
          success: true as const,
          files: uploadedFiles,
          uploadedCount: uploadedFiles.length,
          requestedFileCount: input.requestedFileCount,
          targetPath: targetDirectory,
          message: `Uploaded ${uploadedFiles.length} ${uploadedFiles.length === 1 ? 'file' : 'files'} successfully`,
        };
      } catch (error) {
        await cleanupTemporaryFiles(input.files);
        mapRemoteError(error);
      }
    },
  };
}

/**
 * Remote workspace browsing used by the project-creation wizard. It is exposed
 * on the remote-hosts router rather than the local browse endpoint because it
 * needs an explicit host id.
 */
