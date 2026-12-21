import express from 'express';

import { browseRemoteWorkspace } from '@/modules/remote-hosts/remote-browse.service.js';
import { createRemoteProjectService } from '@/modules/remote-hosts/remote-project.service.js';
import {
  RemoteHostError,
  type RemoteHostInput,
  type RemoteHostsService,
} from '@/modules/remote-hosts/remote-hosts.service.js';
import {
  isRemoteProcessSignal,
  RemoteProcessError,
} from '@/modules/remote-hosts/remote-processes.service.js';
import {
  makeRemoteDirectory,
  resolveRemoteUserPath,
} from '@/modules/remote-hosts/remote-files.service.js';

type AuthenticatedRequest = express.Request & { user?: { id?: number | string; userId?: number | string } };

function readUserId(request: express.Request): number {
  const user = (request as AuthenticatedRequest).user;
  const rawUserId = user?.id ?? user?.userId;
  const userId = Number(rawUserId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new RemoteHostError('Authentication is required', 401);
  }
  return userId;
}

function handleRouteError(
  error: unknown,
  res: express.Response,
  next: express.NextFunction,
): void {
  if (error instanceof RemoteHostError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof RemoteProcessError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode <= 599) {
    res.status(statusCode).json({ error: error instanceof Error ? error.message : String(error) });
    return;
  }
  next(error);
}

function readPath(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Creates the authenticated Remote Hosts REST surface. */
export function createRemoteHostsRouter(service: RemoteHostsService): express.Router {
  const router = express.Router();
  const remoteProjects = createRemoteProjectService(service);

  router.get('/', (req, res, next) => {
    try {
      res.json({ hosts: service.list(readUserId(req)) });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/test', async (req, res, next) => {
    try {
      const body = req.body as RemoteHostInput & { hostId?: unknown };
      const hostId = typeof body.hostId === 'string' ? body.hostId : undefined;
      res.json({ result: await service.test(readUserId(req), body, hostId) });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      res.status(201).json({ host: service.create(readUserId(req), req.body as RemoteHostInput) });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.get('/:hostId', (req, res, next) => {
    try {
      res.json({ host: service.get(readUserId(req), req.params.hostId) });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.put('/:hostId', (req, res, next) => {
    try {
      res.json({
        host: service.update(readUserId(req), req.params.hostId, req.body as RemoteHostInput),
      });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.delete('/:hostId', (req, res, next) => {
    try {
      service.remove(readUserId(req), req.params.hostId);
      res.json({ success: true });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/:hostId/test', async (req, res, next) => {
    try {
      res.json({
        result: await service.test(
          readUserId(req),
          req.body as RemoteHostInput,
          req.params.hostId,
        ),
      });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/:hostId/reset-host-key', (req, res, next) => {
    try {
      res.json({ host: service.clearFingerprint(readUserId(req), req.params.hostId) });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  /** Browses directories on a saved host for the project-creation wizard. */
  router.get('/:hostId/browse', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : null;
      res.json(await browseRemoteWorkspace({
        remoteProjects,
        userId: readUserId(req),
        hostId: req.params.hostId,
        requestedPath,
      }));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  /** Creates a directory on a saved host, optionally below a parent folder. */
  router.post('/:hostId/folders', async (req, res, next) => {
    try {
      const body = (typeof req.body === 'object' && req.body !== null
        ? req.body
        : {}) as Record<string, unknown>;
      const userId = readUserId(req);
      const target = service.getConnectionTarget(userId, req.params.hostId);
      const directPath = readPath(body.path).trim();
      const parentPath = readPath(body.parentPath).trim();
      const name = readPath(body.name).trim();

      if (!directPath && !name) {
        throw new RemoteHostError('Folder name or path is required');
      }
      if (name && /[/\\\0]/.test(name)) {
        throw new RemoteHostError('Folder name is not valid');
      }

      const requestedPath = directPath || `${parentPath || '~'}/${name}`;
      // Resolve to an absolute path before creating it so the response is the
      // canonical path the wizard should submit.
      const absolutePath = await resolveRemoteUserPath(target, requestedPath);
      await makeRemoteDirectory(target, absolutePath, true);
      res.status(201).json({ path: absolutePath });
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  /** Lists the live process table of a saved host for the process manager. */
  router.get('/:hostId/processes', async (req, res, next) => {
    try {
      res.json(await service.listProcesses(readUserId(req), req.params.hostId));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  /** Sends a validated signal to one process on a saved host. */
  router.post('/:hostId/processes/:pid/signal', async (req, res, next) => {
    try {
      const body = (typeof req.body === 'object' && req.body !== null
        ? req.body
        : {}) as Record<string, unknown>;
      const pid = Number.parseInt(req.params.pid, 10);
      const rawSignal = readPath(body.signal).toUpperCase() || 'TERM';
      if (!isRemoteProcessSignal(rawSignal)) {
        throw new RemoteHostError('Signal is not allowed');
      }

      res.json(await service.signalProcess(
        readUserId(req),
        req.params.hostId,
        pid,
        rawSignal,
      ));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  /** Imports the host's existing Claude projects/sessions into the local DB. */
  router.post('/:hostId/sync', async (req, res, next) => {
    try {
      const body = (typeof req.body === 'object' && req.body !== null
        ? req.body
        : {}) as Record<string, unknown>;
      const force = req.query.force === 'true' || body.force === true;
      res.json(await service.syncSessions(readUserId(req), req.params.hostId, force));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  return router;
}
