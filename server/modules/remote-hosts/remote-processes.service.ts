import {
  execRemoteCommand,
  type RemoteCommandResult,
} from '@/modules/remote-hosts/remote-files.service.js';
import {
  singleQuote,
  type SshConnectionTarget,
} from '@/modules/remote-hosts/ssh-transport.service.js';

/** One process row as reported by the remote host's `ps`. */
export type RemoteProcessInfo = {
  pid: number;
  ppid: number;
  user: string;
  stat: string;
  /** Elapsed wall-clock time in `ps` format (`[[dd-]hh:]mm:ss`). */
  elapsed: string;
  cpuPercent: number;
  memoryPercent: number;
  command: string;
};

/** Signals the UI may send. Deliberately excludes realtime and job-control signals. */
export type RemoteProcessSignal = 'TERM' | 'KILL' | 'INT' | 'HUP' | 'STOP' | 'CONT';

const ALLOWED_SIGNALS = new Set<RemoteProcessSignal>(['TERM', 'KILL', 'INT', 'HUP', 'STOP', 'CONT']);
const MAX_PROCESS_ROWS = 2_000;
const MAX_PID = 4_194_304;
const SIGNAL_TIMEOUT_MS = 15_000;

export class RemoteProcessError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'RemoteProcessError';
    this.status = status;
  }
}

export function isRemoteProcessSignal(value: unknown): value is RemoteProcessSignal {
  return typeof value === 'string' && ALLOWED_SIGNALS.has(value as RemoteProcessSignal);
}

export function isValidRemotePid(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value > 1
    && value <= MAX_PID;
}

/**
 * Parses `ps -eo pid=,ppid=,user=,stat=,etime=,pcpu=,pmem=,args=` output.
 *
 * The `=` suffix suppresses the header on GNU ps, but BusyBox and BSD variants
 * may still emit one, so a leading `PID` line is ignored. A line that does not
 * match the fixed leading columns is skipped rather than failing the whole
 * listing: `ps` output can be truncated or interleaved with a warning on some
 * hosts, and a partial process list is still useful.
 */
export function parseRemoteProcessOutput(output: string): RemoteProcessInfo[] {
  const processes: RemoteProcessInfo[] = [];
  const seen = new Set<number>();

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || /^PID\b/i.test(line)) {
      continue;
    }

    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }

    const pid = Number.parseInt(match[1], 10);
    if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) {
      continue;
    }
    seen.add(pid);

    processes.push({
      pid,
      ppid: Number.parseInt(match[2], 10) || 0,
      user: match[3],
      stat: match[4],
      elapsed: match[5],
      cpuPercent: Number.parseFloat(match[6]) || 0,
      memoryPercent: Number.parseFloat(match[7]) || 0,
      command: match[8].trim(),
    });

    if (processes.length >= MAX_PROCESS_ROWS) {
      break;
    }
  }

  return processes.sort((left, right) => (
    right.cpuPercent - left.cpuPercent || left.pid - right.pid
  ));
}

function buildPsCommand(): string {
  // GNU ps understands the `=` column suffixes; the fallback covers hosts whose
  // ps rejects them. Both are fixed commands with no interpolated user input.
  const script = 'ps -eo pid=,ppid=,user=,stat=,etime=,pcpu=,pmem=,args= 2>/dev/null || '
    + 'ps -eo pid,ppid,user,stat,etime,pcpu,pmem,args';
  return 'exec "${SHELL:-/bin/sh}" -lc ' + singleQuote(script);
}

async function runProcessCommand(
  target: SshConnectionTarget,
  command: string,
  timeoutMs: number,
): Promise<RemoteCommandResult> {
  try {
    return await execRemoteCommand(target, command, { timeoutMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new RemoteProcessError(`Could not reach the remote process list: ${message}`, 502);
  }
}

/** Reads the live process table from a saved SSH host. */
export async function listRemoteProcesses(
  target: SshConnectionTarget,
): Promise<RemoteProcessInfo[]> {
  const result = await runProcessCommand(target, buildPsCommand(), SIGNAL_TIMEOUT_MS);
  if (result.exitCode !== 0 && !result.stdout.trim()) {
    const detail = result.stderr.trim();
    throw new RemoteProcessError(
      detail || 'The remote host did not return a process list',
      detail ? 502 : 500,
    );
  }
  return parseRemoteProcessOutput(result.stdout);
}

/**
 * Sends one validated signal to one remote process. The pid and signal are
 * checked and interpolated as a number and a fixed token, never as free text.
 */
export async function signalRemoteProcess(
  target: SshConnectionTarget,
  pid: number,
  signal: RemoteProcessSignal,
): Promise<void> {
  if (!isValidRemotePid(pid)) {
    throw new RemoteProcessError('Process id is not valid');
  }
  if (!isRemoteProcessSignal(signal)) {
    throw new RemoteProcessError('Signal is not allowed');
  }

  const script = `kill -s ${signal} ${pid}`;
  const result = await runProcessCommand(
    target,
    'exec "${SHELL:-/bin/sh}" -lc ' + singleQuote(script),
    SIGNAL_TIMEOUT_MS,
  );

  if (result.exitCode === 0) {
    return;
  }

  const detail = result.stderr.trim() || result.stdout.trim();
  const status = /operation not permitted|permission denied/i.test(detail)
    ? 403
    : /no such process/i.test(detail)
      ? 404
      : 400;
  throw new RemoteProcessError(detail || `Could not send ${signal} to process ${pid}`, status);
}
