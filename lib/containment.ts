// A Windows command held in a job object gg creates through node:ffi (ADR 0021): started inside it, listed, named,
// terminated and confirmed empty. A process the command starts outside the job, as Windows starts a packaged app's, is
// held open once the watcher links it, and adopted or ended (ADR 0030 decision 3). A Linux cgroup backend (#128)
// belongs here.
import { spawn, type ChildProcess } from 'node:child_process';
import type * as ffi from 'node:ffi';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as commandCleanup from './command-cleanup.ts';
import * as processList from './process-list.ts';

export { processes } from './process-list.ts';

// The struct offsets below are 64-bit Windows', the only Windows Node 26 is built for (x64 and arm64).
const SIGNATURES = {
  CreateJobObjectW: { arguments: ['pointer', 'pointer'], return: 'pointer' },
  SetInformationJobObject: { arguments: ['pointer', 'int32', 'buffer', 'uint32'], return: 'int32' },
  QueryInformationJobObject: { arguments: ['pointer', 'int32', 'buffer', 'uint32', 'pointer'], return: 'int32' },
  AssignProcessToJobObject: { arguments: ['pointer', 'pointer'], return: 'int32' },
  TerminateJobObject: { arguments: ['pointer', 'uint32'], return: 'int32' },
  TerminateProcess: { arguments: ['pointer', 'uint32'], return: 'int32' },
  IsProcessInJob: { arguments: ['pointer', 'pointer', 'buffer'], return: 'int32' },
  WaitForSingleObject: { arguments: ['pointer', 'uint32'], return: 'uint32' },
  GetExitCodeProcess: { arguments: ['pointer', 'buffer'], return: 'int32' },
  OpenProcess: { arguments: ['uint32', 'int32', 'uint32'], return: 'pointer' },
  CloseHandle: { arguments: ['pointer'], return: 'int32' },
  GetLastError: { arguments: [], return: 'uint32' },
  GetProcessTimes: { arguments: ['pointer', 'buffer', 'buffer', 'buffer', 'buffer'], return: 'int32' },
} as const;
// kernel32 gives no other process's command line, nor the start of a process gg cannot open, nor a call's own status.
const NTDLL = {
  NtOpenProcess: { arguments: ['buffer', 'uint32', 'buffer', 'buffer'], return: 'int32' },
  NtQueryInformationProcess: { arguments: ['pointer', 'int32', 'buffer', 'uint32', 'pointer'], return: 'int32' },
  NtQuerySystemInformation: { arguments: ['int32', 'buffer', 'uint32', 'buffer'], return: 'int32' },
} as const;

// The kernel32 functions gg calls, opened once in bin/gg.ts and passed down; a test passes null or a patched copy.
export type Kernel32 = ffi.DynamicLibraryResult<typeof SIGNATURES & typeof NTDLL>['functions'] &
  Pick<typeof ffi, 'getRawPointer'>;

// A bare cmd.exe or taskkill.exe is looked up in the child's working directory before PATH (libuv's search_path), and
// an agent can write there.
export const SYSTEM32 = `${process.env['SystemRoot'] ?? 'C:\\Windows'}\\System32`;

// Alone, with no breakaway limit: a child that asks to break away fails to start, so Git Bash's children stay in the
// job (ADR 0030).
const KILL_ON_JOB_CLOSE = 0x2000;
const EXTENDED_LIMIT_INFORMATION = 9; // 144 bytes, LimitFlags at byte 16
const BASIC_PROCESS_ID_LIST = 3; // the processes assigned and those listed, counted, then an 8-byte pid per listed one
const PROCESS_SET_QUOTA_AND_TERMINATE = 0x0100 | 0x0001; // what AssignProcessToJobObject needs
const PROCESS_QUERY_LIMITED = 0x1000; // what GetProcessTimes, IsProcessInJob and the command line query need
const SYNCHRONIZE = 0x10_0000; // what WaitForSingleObject needs
const PROCESS_HELD = PROCESS_SET_QUOTA_AND_TERMINATE | PROCESS_QUERY_LIMITED | SYNCHRONIZE;
const [WAIT_OBJECT_0, WAIT_TIMEOUT] = [0, 0x102];
const STILL_ACTIVE = 259; // the exit code of a process not yet ending
const COMMAND_LINE_INFORMATION = 60; // a UNICODE_STRING of 16 bytes, its characters following it
const COMMAND_LINE_ROOM = 16 + 65_536;
const FILETIME_TO_UNIX_MS = 11_644_473_600_000n; // a FILETIME counts 100 ns from 1601
const [STATUS_ACCESS_DENIED, STATUS_INVALID_CID] = [0xc000_0022, 0xc000_000b]; // closed, gone

// Printed only: Node can overwrite the thread's error before this reads it, so no decision rests on it (#638).
const failure = (kernel32: Kernel32, call: string) => new Error(`${call}: win32 error ${kernel32.GetLastError()}`);

// The kernel32 functions, or null off Windows and where node:ffi is missing: a Node built without it, or run with
// --no-experimental-ffi.
export function openKernel32(): Kernel32 | null {
  if (process.platform !== 'win32') return null;
  // node:ffi is experimental and warns on first use, a line gg would print on every Run
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {};
  try {
    const { dlopen, getRawPointer } = process.getBuiltinModule('node:ffi');
    return { ...dlopen('kernel32.dll', SIGNATURES).functions, ...dlopen('ntdll.dll', NTDLL).functions, getRawPointer };
  } catch {
    return null;
  } finally {
    process.emitWarning = emitWarning;
  }
}

// The pids still linked to rootPid through parent pids, each started no earlier than its parent, for the fallback that
// has no job to list. Throws when the command's own start cannot be read, since no link to it can then be checked.
export function linkedDescendants(kernel32: Kernel32, rootPid: number): number[] {
  const started = startOf(kernel32, rootPid);
  if (typeof started !== 'bigint') throw new Error(`command pid ${rootPid} is ${started ? 'closed to gg' : 'gone'}`);
  const entries = processList.processes(kernel32);
  return commandCleanup.linkedPids(rootPid, entries, process.pid, (pid) => startOf(kernel32, pid));
}

// A process's start as a FILETIME; 'closed' for one running gg may not open, null for one gone, else throws (#588).
export function startOf(kernel32: Kernel32, pid: number): bigint | 'closed' | null {
  const handle = openToQuery(kernel32, pid);
  if (typeof handle !== 'bigint') return handle;
  const started = creationTime(kernel32, handle);
  const unread = started === null && failure(kernel32, `GetProcessTimes of pid ${pid}`);
  kernel32.CloseHandle(handle);
  if (unread) throw unread;
  return started;
}

// A handle to pid, 'closed' for one gg may not open, or null for a pid no process has, by the open's own status (#638
// Q1 A); any other failure proves neither, so it throws (#588 D2 A).
function openToQuery(kernel32: Kernel32, pid: number): bigint | 'closed' | null {
  const [handle, attributes, client] = [Buffer.alloc(8), Buffer.alloc(48), Buffer.alloc(16)];
  attributes.writeUInt32LE(attributes.length); // OBJECT_ATTRIBUTES: its own length, and nothing else asked
  client.writeBigUInt64LE(BigInt(pid)); // CLIENT_ID: the pid, then no thread
  const status = kernel32.NtOpenProcess(handle, PROCESS_QUERY_LIMITED, attributes, client) >>> 0;
  if (status === 0) return handle.readBigUInt64LE();
  if (status === STATUS_ACCESS_DENIED) return 'closed';
  if (status === STATUS_INVALID_CID) return null;
  throw new Error(`NtOpenProcess of pid ${pid}: status 0x${status.toString(16)}`);
}

function creationTime(kernel32: Kernel32, handle: bigint): bigint | null {
  const [creation, exit, inKernel, inUser] = [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)];
  if (!kernel32.GetProcessTimes(handle, creation, exit, inKernel, inUser)) return null;
  return creation.readBigUInt64LE();
}

function createdAt(kernel32: Kernel32, handle: bigint): string | null {
  const created = creationTime(kernel32, handle);
  return created === null ? null : new Date(Number(created / 10_000n - FILETIME_TO_UNIX_MS)).toISOString();
}

function commandLineOf(kernel32: Kernel32, handle: bigint): string | null {
  const info = Buffer.alloc(COMMAND_LINE_ROOM);
  if (kernel32.NtQueryInformationProcess(handle, COMMAND_LINE_INFORMATION, info, info.length, 0n) !== 0) return null;
  return info.toString('utf16le', 16, 16 + info.readUInt16LE(0)) || null;
}

// A process as a human can recognise it; what the system will not say is null, with no kernel32 or for a pid gone.
export function describe(kernel32: Kernel32 | null, pid: number): commandCleanup.NamedProcess {
  const handle = kernel32?.OpenProcess(PROCESS_QUERY_LIMITED, 0, pid);
  if (!kernel32 || !handle) return { pid, created: null, commandLine: null };
  try {
    return { pid, created: createdAt(kernel32, handle), commandLine: commandLineOf(kernel32, handle) };
  } finally {
    kernel32.CloseHandle(handle);
  }
}

export type Job = {
  // the pids in the job; throws when the job cannot be read, which must never pass for an empty job
  members(): number[];
  // the members once the command has exited, less the console host its spawn gave it
  leftovers(commandPid: number): number[];
  terminate(): void;
  // resolves once a terminated job is empty, however long a loaded machine takes to finish the exits
  emptied(): Promise<void>;
  // A process the watcher linked outside the job's members, held by a handle gg keeps open, so its pid names no other
  // process while it is, and adopted through it: into this job, else a new kill-on-close job, else ended (ADR 0030
  // decision 3). One gg cannot open is not held, and named as far as the system will say, only while it runs at its
  // linked start; one ended, or whose start is not the start it was linked at, another process under a reused pid, is
  // null, and left alone. With 'end', it is ended through its handle, never adopted, as after a failed save of its
  // call's containment (#532 Q2 A). One whose start cannot be read, or closed to gg since, throws (#588 D2 A).
  hold(
    entry: commandCleanup.ProcessEntry,
    started: bigint,
    fate?: 'adopt' | 'end',
  ): commandCleanup.LinkedProcess | null;
  // whether pid is still at started and outside this job, where an ended process stays, though gone from members
  // (#564); a failed read once opened counts it outside (#588 Q2 A); a failed open throws unless it is gone (D2 A)
  outside(pid: number, started: bigint): boolean;
  // whether a held process's handle has signalled; never for one gg does not hold, which it cannot see end
  exited(pid: number): boolean;
  // ends each held pid through its adopted job and handle, and resolves once each ended one exits or fails its wait
  endHeld(pids: number[]): Promise<void>;
  // closes the job, each job it adopted a process into, whose kill-on-close then fires, and each held handle
  close(): void;
};

// A new job with kill-on-close: gg holds its only handle, so the job's processes die with gg too.
function killOnCloseJob(kernel32: Kernel32): bigint {
  const handle = kernel32.CreateJobObjectW(0n, 0n);
  if (!handle) throw failure(kernel32, 'CreateJobObjectW');
  const limits = Buffer.alloc(144);
  limits.writeUInt32LE(KILL_ON_JOB_CLOSE, 16);
  if (kernel32.SetInformationJobObject(handle, EXTENDED_LIMIT_INFORMATION, limits, limits.length)) return handle;
  const error = failure(kernel32, 'SetInformationJobObject');
  kernel32.CloseHandle(handle);
  throw error;
}

// The processes a watcher linked outside gg's job, each held by its handle, and the jobs gg adopted them into.
function linkedHoldings(kernel32: Kernel32, ggJob: bigint) {
  const held = new Map<number, { handle: bigint; job: bigint | null }>();
  const exited = (pid: number) => {
    const holding = held.get(pid);
    return holding !== undefined && kernel32.WaitForSingleObject(holding.handle, 0) === WAIT_OBJECT_0;
  };
  // Windows nests a new job in any job the process is already in, so that job's limits still hold. Gives the new job.
  const adopt = (handle: bigint): bigint | null => {
    const inJob = Buffer.alloc(4);
    if (kernel32.IsProcessInJob(handle, ggJob, inJob) && inJob.readInt32LE()) return null;
    if (kernel32.AssignProcessToJobObject(ggJob, handle)) return null;
    let job: bigint | null = null;
    try {
      job = killOnCloseJob(kernel32);
      if (kernel32.AssignProcessToJobObject(job, handle)) return job;
    } catch {} // no new job: it is ended below
    if (job) kernel32.CloseHandle(job);
    kernel32.TerminateProcess(handle, 1); // refused, it stays held, and its cleanup names it
    return null;
  };
  const hold = (
    { pid, parentPid }: commandCleanup.ProcessEntry,
    started: bigint,
    fate: 'adopt' | 'end' = 'adopt',
  ): commandCleanup.LinkedProcess | null => {
    const handle = kernel32.OpenProcess(PROCESS_HELD, 0, pid);
    const now = handle ? creationTime(kernel32, handle) : startOf(kernel32, pid);
    // Ended, or its pid named another process when it was linked, reused since: not the watcher's (#531, #583).
    if (now !== started) {
      if (handle) kernel32.CloseHandle(handle);
      if (now === 'closed' || (handle && now === null)) throw new Error(`could not read the start of pid ${pid}`);
      return null;
    }
    if (!handle) return { ...describe(kernel32, pid), parentPid, started: null, held: false };
    const named = { pid, created: createdAt(kernel32, handle), commandLine: commandLineOf(kernel32, handle) };
    if (fate === 'end') kernel32.TerminateProcess(handle, 1); // refused, it stays held, and its cleanup names it
    held.set(pid, { handle, job: fate === 'adopt' ? adopt(handle) : null });
    return { ...named, parentPid, started, held: true };
  };
  // A process already ending, as a terminated job's are, refuses TerminateProcess, but its handle signals soon after.
  const endingAlready = (handle: bigint) => {
    const code = Buffer.alloc(4);
    return kernel32.GetExitCodeProcess(handle, code) !== 0 && code.readUInt32LE() !== STILL_ACTIVE;
  };
  const endHeld = async (pids: number[]) => {
    const ending = pids.filter((pid) => {
      const holding = held.get(pid);
      if (!holding) return false;
      const jobEnded = holding.job !== null && kernel32.TerminateJobObject(holding.job, 1) !== 0;
      return kernel32.TerminateProcess(holding.handle, 1) !== 0 || jobEnded || endingAlready(holding.handle);
    });
    while (ending.some((id) => kernel32.WaitForSingleObject(held.get(id)!.handle, 0) === WAIT_TIMEOUT)) await sleep(20);
  };
  const close = () => {
    for (const { job } of held.values()) if (job) kernel32.CloseHandle(job);
    for (const { handle } of held.values()) kernel32.CloseHandle(handle);
    held.clear();
  };
  return { hold, exited, endHeld, close };
}

// Puts in the job each process pid started before it joined: the console host CREATE_NO_WINDOW gives a gated root
// starts with it, outside the job when it beats the assignment, and the watcher would report it (#564 Q1 A). A list
// that cannot be read leaves the host where it is.
function assignOwnProcesses(kernel32: Kernel32, job: bigint, pid: number) {
  let listed: ReturnType<typeof processList.processes>;
  try {
    listed = processList.processes(kernel32);
  } catch {
    return;
  }
  const rootStart = listed.find((entry) => entry.pid === pid)?.started;
  if (rootStart === undefined) return;
  // one started before its parent names a reused parent pid, another process's
  for (const { pid: ownPid, parentPid, started } of listed) {
    if (parentPid !== pid || started < rootStart) continue;
    const handle = kernel32.OpenProcess(PROCESS_SET_QUOTA_AND_TERMINATE | PROCESS_QUERY_LIMITED, 0, ownPid);
    if (!handle) continue;
    // one already in the job, as most are, or whose pid names another process since the list was read, is left alone
    const inJob = Buffer.alloc(4);
    const ownStart = creationTime(kernel32, handle) === started;
    if (ownStart && kernel32.IsProcessInJob(handle, job, inJob) && !inJob.readInt32LE())
      kernel32.AssignProcessToJobObject(job, handle);
    kernel32.CloseHandle(handle);
  }
}

function outsideJob(kernel32: Kernel32, job: bigint, pid: number, started: bigint): boolean {
  const [target, inJob] = [openToQuery(kernel32, pid), Buffer.alloc(4)];
  if (target === null) return false; // gone since its start was read
  if (target === 'closed') throw new Error(`NtOpenProcess of pid ${pid}: closed to gg since its start was read`);
  const created = creationTime(kernel32, target);
  const inThisJob = () => kernel32.IsProcessInJob(target, job, inJob) !== 0 && inJob.readInt32LE() !== 0;
  const isOutside = created === null || (created === started && !inThisJob());
  kernel32.CloseHandle(target);
  return isOutside;
}

// A job holding pid, with kill-on-close. The suite launcher holds one around itself (scripts/run-suite.ts).
export function createJob(kernel32: Kernel32, pid: number): Job {
  const handle = killOnCloseJob(kernel32);
  try {
    const processHandle = kernel32.OpenProcess(PROCESS_SET_QUOTA_AND_TERMINATE, 0, pid);
    if (!processHandle) throw failure(kernel32, 'OpenProcess');
    try {
      if (!kernel32.AssignProcessToJobObject(handle, processHandle))
        throw failure(kernel32, 'AssignProcessToJobObject');
    } finally {
      kernel32.CloseHandle(processHandle);
    }
  } catch (err) {
    kernel32.CloseHandle(handle);
    throw err;
  }
  assignOwnProcesses(kernel32, handle, pid);
  const holdings = linkedHoldings(kernel32, handle);
  // Closed once: a handle's number can come to name another object, so a second close could close that.
  let open = true;
  const members = () => {
    for (let room = 64, attempt = 0; attempt < 6; attempt++) {
      const list = Buffer.alloc(8 + 8 * room);
      if (kernel32.QueryInformationJobObject(handle, BASIC_PROCESS_ID_LIST, list, list.length, 0n))
        return Array.from({ length: list.readUInt32LE(4) }, (_, i) => Number(list.readBigUInt64LE(8 + 8 * i)));
      if (list.readUInt32LE(0) <= list.readUInt32LE(4)) throw failure(kernel32, 'QueryInformationJobObject');
      room = Math.max(2 * room, list.readUInt32LE(0) + 16); // outgrown: any other failure leaves both counts 0
    }
    throw new Error('QueryInformationJobObject: the job kept growing past its list');
  };
  return {
    ...holdings,
    members,
    leftovers(commandPid) {
      const left = members();
      return left.length ? commandCleanup.leftoverPids(left, processList.processes(kernel32), commandPid) : left;
    },
    terminate() {
      if (!kernel32.TerminateJobObject(handle, 1)) throw failure(kernel32, 'TerminateJobObject');
    },
    async emptied() {
      while (members().length) await sleep(20);
    },
    outside: (pid, started) => outsideJob(kernel32, handle, pid, started),
    close() {
      if (open) kernel32.CloseHandle(handle);
      open = false;
      holdings.close();
    },
  };
}

// The command, running; its job, or null with the reason it runs uncontained.
export type Started = { child: ChildProcess; job: Job | null; containmentError?: string };

// child put in a new job: with no kernel32, or a job that cannot be set up, it runs uncontained.
function contain(kernel32: Kernel32 | null, child: ChildProcess): Started {
  let job: Job | null = null;
  let reason: string | undefined = kernel32 ? undefined : 'node:ffi is unavailable';
  if (kernel32 && child.pid !== undefined)
    try {
      job = createJob(kernel32, child.pid);
    } catch (err) {
      reason = (err as Error).message;
    }
  if (!reason) return { child, job };
  return { child, job, containmentError: `job object unavailable (${reason}): orphaned descendants are not contained` };
}

// Starts commandLine through cmd.exe, which waits on a gate line of stdin, puts cmd.exe in a new job, and then opens
// the gate, so the command starts inside the job, as does each process it starts that Windows does not start outside
// it, as it does a packaged app's (ADR 0030 decision 3). The gate swallows any stdin written with it, so the
// command reads only EOF. The gate line is not empty, since an empty one leaves the error level at 1, and the gate
// variable is cleared, so the command starts as in a fresh cmd.exe. With no kernel32, or a job that cannot be set up,
// the command runs uncontained.
export function start(kernel32: Kernel32 | null, commandLine: string, cwd: string | undefined): Started {
  const gated = `"set /p GG_GATE= & set "GG_GATE=" & ${commandLine}"`;
  const child = spawn(`${SYSTEM32}\\cmd.exe`, ['/d', '/s', '/c', gated], {
    cwd,
    windowsHide: true,
    windowsVerbatimArguments: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const started = contain(kernel32, child);
  child.stdin.on('error', () => {}); // cmd.exe already gone: its exit reports it
  child.stdin.end('go\n');
  return started;
}

const GATE = fileURLToPath(new URL('./containment-gate.ts', import.meta.url));

// An argv started with no shell: the node gate (lib/containment-gate.ts) starts first, is put in a new job, and only
// then is sent the argv, which it starts on its own stdio, so the argv starts inside the job, as start's command does.
// spawned settles once the gate has answered: null when the argv started, else the error that stopped it. Uncontained
// as start is.
export function startArgv(
  kernel32: Kernel32 | null,
  argv: { command: string; args: string[] },
  { cwd, env }: { cwd?: string; env?: NodeJS.ProcessEnv },
): Started & { spawned: Promise<Error | null> } {
  const child = spawn(process.execPath, [GATE], {
    cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const spawned = new Promise<Error | null>((answer) => {
    child.on('message', (message) => {
      const { error } = message as { error?: { message: string; code?: string } };
      answer(error ? Object.assign(new Error(error.message), { code: error.code }) : null);
    });
    child.on('disconnect', () => answer(new Error(`the launch gate ended before it started ${argv.command}`)));
    child.on('error', answer);
  });
  const started = contain(kernel32, child);
  if (child.connected) child.send(argv);
  return { ...started, spawned };
}
