import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

import { useTheme } from '@/shared/context/ThemeContext';
import { useShellConnection, useShellTerminal } from '@/modules/shell';

type UseRemoteShellRuntimeOptions = {
  hostId: string | null;
  remotePath: string;
  autoConnect: boolean;
  onOutputRef?: MutableRefObject<(() => void) | null>;
};

type UseRemoteShellRuntimeResult = {
  terminalContainerRef: RefObject<HTMLDivElement>;
  terminalRef: MutableRefObject<Terminal | null>;
  wsRef: MutableRefObject<WebSocket | null>;
  isConnected: boolean;
  isInitialized: boolean;
  isConnecting: boolean;
  connectToShell: (options?: { forceRestart?: boolean }) => void;
  disconnectFromShell: (options?: { suppressAutoConnect?: boolean }) => void;
};

/**
 * Terminal runtime for an SSH host. It reuses the local shell's xterm setup and
 * websocket lifecycle, but sends a `remoteHostId` init frame and never requires
 * a local Project.
 */
export function useRemoteShellRuntime({
  hostId,
  remotePath,
  autoConnect,
  onOutputRef,
}: UseRemoteShellRuntimeOptions): UseRemoteShellRuntimeResult {
  const { isDarkMode } = useTheme();
  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const selectedProjectRef = useRef(null);
  const selectedSessionRef = useRef(null);
  const initialCommandRef = useRef<string | null>(null);
  const isPlainShellRef = useRef(true);
  const bypassPermissionsRef = useRef(false);
  const isDarkModeRef = useRef(isDarkMode);
  const onProcessCompleteRef = useRef<null>(null);
  const remoteRef = useRef<{ hostId: string; remotePath: string } | null>(null);

  useEffect(() => {
    remoteRef.current = hostId ? { hostId, remotePath } : null;
    isDarkModeRef.current = isDarkMode;
  }, [hostId, remotePath, isDarkMode]);

  const closeSocket = useCallback(() => {
    const activeSocket = wsRef.current;
    if (!activeSocket) return;
    if (
      activeSocket.readyState === WebSocket.OPEN ||
      activeSocket.readyState === WebSocket.CONNECTING
    ) {
      activeSocket.close();
    }
    wsRef.current = null;
  }, []);

  const { isInitialized, clearTerminalScreen } = useShellTerminal({
    terminalContainerRef,
    terminalRef,
    fitAddonRef,
    wsRef,
    selectedProject: null,
    minimal: false,
    isRestarting: false,
    closeSocket,
    terminalEnabled: Boolean(hostId),
    terminalKey: hostId ? `${hostId}:${remotePath}` : 'no-remote-host',
  });

  const {
    isConnected,
    isConnecting,
    connectToShell,
    disconnectFromShell,
  } = useShellConnection({
    wsRef,
    terminalRef,
    fitAddonRef,
    selectedProjectRef,
    selectedSessionRef,
    initialCommandRef,
    isPlainShellRef,
    bypassPermissionsRef,
    isDarkModeRef,
    onProcessCompleteRef,
    isInitialized,
    autoConnect,
    closeSocket,
    clearTerminalScreen,
    onOutputRef,
    remoteRef,
  });

  return {
    terminalContainerRef,
    terminalRef,
    wsRef,
    isConnected,
    isInitialized,
    isConnecting,
    connectToShell,
    disconnectFromShell,
  };
}
