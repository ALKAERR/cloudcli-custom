import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen, Loader2, Server } from 'lucide-react';

import { Button, Input } from '@/shared/ui';
import { api } from '@/shared/api';
import WorkspacePathField from '@/modules/project-creation-wizard/WorkspacePathField';
import RemoteFolderBrowserModal from '@/modules/project-creation-wizard/RemoteFolderBrowserModal';
import type { RemoteHost } from '@/shared/types';

const REMOTE_PROJECT_PATTERN = /^ssh:\/\/([A-Za-z0-9._-]{1,128})(\/.*)$/i;

function splitRemoteProjectPath(value: string): { hostId: string; remotePath: string } | null {
  const match = REMOTE_PROJECT_PATTERN.exec(value.trim());
  return match ? { hostId: match[1], remotePath: match[2] } : null;
}

type WorkspaceLocationFieldProps = {
  value: string;
  disabled?: boolean;
  onChange: (path: string) => void;
  onAdvanceToConfirm: () => void;
};

/**
 * Chooses between a local folder and a folder on a saved SSH host. Both are
 * stored in the project's single path column; remote folders become
 * `ssh://<hostId>/<absolute path>` project paths that every workspace tab
 * understands.
 */
export default function WorkspaceLocationField({
  value,
  disabled = false,
  onChange,
  onAdvanceToConfirm,
}: WorkspaceLocationFieldProps) {
  const { t } = useTranslation();
  const [initialRemote] = useState(() => splitRemoteProjectPath(value));
  const [remoteMode, setRemoteMode] = useState(initialRemote !== null);
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  const [hostsLoading, setHostsLoading] = useState(false);
  const [hostsError, setHostsError] = useState<string | null>(null);
  const [hostId, setHostId] = useState(initialRemote?.hostId ?? '');
  const [remotePath, setRemotePath] = useState(initialRemote?.remotePath ?? '');
  const [showRemoteBrowser, setShowRemoteBrowser] = useState(false);
  const lastLocalPathRef = useRef(initialRemote ? '' : value);

  // Remember the local path so toggling to SSH and back does not discard it.
  useEffect(() => {
    if (!remoteMode) {
      lastLocalPathRef.current = value;
    }
  }, [remoteMode, value]);

  useEffect(() => {
    let cancelled = false;

    const loadHosts = async () => {
      setHostsLoading(true);
      setHostsError(null);
      try {
        const response = await api.remoteHosts.list();
        const data = (await response.json()) as { hosts?: RemoteHost[]; error?: string };
        if (!response.ok) {
          throw new Error(data.error || t('remoteWorkspace.loadHostsFailed'));
        }
        if (cancelled) {
          return;
        }
        const loadedHosts = data.hosts ?? [];
        setHosts(loadedHosts);
        if (!hostId && loadedHosts.length > 0) {
          setHostId(loadedHosts[0].host_id);
        }
      } catch (error) {
        if (!cancelled) {
          setHostsError(error instanceof Error ? error.message : t('remoteWorkspace.loadHostsFailed'));
        }
      } finally {
        if (!cancelled) {
          setHostsLoading(false);
        }
      }
    };

    void loadHosts();
    return () => {
      cancelled = true;
    };
    // Loaded once for the wizard; the host list rarely changes mid-creation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedHost = hosts.find((host) => host.host_id === hostId);

  const composeRemotePath = useCallback((nextHostId: string, nextPath: string) => {
    const normalizedPath = nextPath.trim().replace(/\/+$/, '') || '/';
    if (!nextHostId || !normalizedPath.startsWith('/')) {
      return '';
    }
    return `ssh://${nextHostId}${normalizedPath}`;
  }, []);

  const updateRemotePath = useCallback(
    (nextPath: string) => {
      setRemotePath(nextPath);
      onChange(composeRemotePath(hostId, nextPath));
    },
    [composeRemotePath, hostId, onChange],
  );

  const handleHostChange = useCallback(
    (nextHostId: string) => {
      setHostId(nextHostId);
      onChange(composeRemotePath(nextHostId, remotePath));
    },
    [composeRemotePath, onChange, remotePath],
  );

  const handleRemoteFolderSelected = useCallback(
    (folderPath: string) => {
      setShowRemoteBrowser(false);
      updateRemotePath(folderPath);
    },
    [updateRemotePath],
  );

  const enableRemoteMode = () => {
    setRemoteMode(true);
    onChange(composeRemotePath(hostId, remotePath));
  };

  const disableRemoteMode = () => {
    setRemoteMode(false);
    onChange(lastLocalPathRef.current);
  };

  return (
    <div className="space-y-3">
      <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-1 dark:border-gray-700 dark:bg-gray-900/50">
        <button
          type="button"
          onClick={disableRemoteMode}
          disabled={disabled}
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            !remoteMode
              ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
              : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
          }`}
        >
          {t('remoteWorkspace.localTab')}
        </button>
        <button
          type="button"
          onClick={enableRemoteMode}
          disabled={disabled}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            remoteMode
              ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
              : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
          }`}
        >
          <Server className="h-3.5 w-3.5" />
          {t('remoteWorkspace.sshTab')}
        </button>
      </div>

      {!remoteMode ? (
        <>
          <WorkspacePathField
            value={value}
            disabled={disabled}
            onChange={onChange}
            onAdvanceToConfirm={onAdvanceToConfirm}
          />
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t('projectWizard.step2.newHelp')}
          </p>
        </>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
              {t('remoteWorkspace.hostLabel')}
            </label>
            {hostsLoading ? (
              <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('remoteWorkspace.loadingHosts')}
              </div>
            ) : hosts.length === 0 ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200">
                {t('remoteWorkspace.noHosts')}
              </p>
            ) : (
              <select
                value={hostId}
                onChange={(event) => handleHostChange(event.target.value)}
                disabled={disabled}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
              >
                {hosts.map((host) => (
                  <option key={host.host_id} value={host.host_id}>
                    {host.name} — {host.username}@{host.hostname}:{host.port}
                  </option>
                ))}
              </select>
            )}
            {hostsError && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{hostsError}</p>
            )}
          </div>

          <div>
            <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
              {t('remoteWorkspace.pathLabel')}
            </label>
            <div className="relative flex gap-2">
              <Input
                type="text"
                value={remotePath}
                onChange={(event) => updateRemotePath(event.target.value)}
                placeholder="/home/user/project"
                className="w-full font-mono text-sm"
                disabled={disabled || !hostId}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowRemoteBrowser(true)}
                className="px-3"
                title={t('remoteWorkspace.browse')}
                disabled={disabled || !hostId}
              >
                <FolderOpen className="h-4 w-4" />
              </Button>
            </div>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {t('remoteWorkspace.pathHelp')}
            </p>
          </div>

          {value && (
            <div className="flex items-center gap-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-900/50">
              <Server className="h-3.5 w-3.5 shrink-0 text-gray-400" />
              <code className="truncate font-mono text-xs text-gray-600 dark:text-gray-300">{value}</code>
            </div>
          )}
        </div>
      )}

      <RemoteFolderBrowserModal
        isOpen={showRemoteBrowser}
        hostId={hostId}
        hostName={selectedHost?.name}
        initialPath={remotePath || '~'}
        onClose={() => setShowRemoteBrowser(false)}
        onFolderSelected={handleRemoteFolderSelected}
      />
    </div>
  );
}
