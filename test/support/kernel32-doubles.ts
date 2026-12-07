// The real kernel32 functions (null off Windows), and copies with some replaced, as a job call that fails would answer.
import * as containment from '../../lib/containment.ts';
import * as processProbe from './process-probe.ts';

export const realKernel32 = containment.openKernel32();

type Replaced = {
  [Name in keyof containment.Kernel32]?: (
    ...args: Parameters<containment.Kernel32[Name]>
  ) => ReturnType<containment.Kernel32[Name]>;
};

const ERROR_ACCESS_DENIED = 5;
const STATUS_ACCESS_DENIED = 0xc000_0022;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;
// A failed ntdll call's answer that gives no reason gg knows, as an int32.
export const STATUS_UNSUCCESSFUL = 0xc000_0001 | 0;

// An NtOpenProcess that answers as a replaced OpenProcess does, so a case that refuses an open refuses it through
// either call (#638 Q1 A). A pid that does not really open keeps the real status; a refused one is access denied when
// that is the error lastError gives, else unsuccessful.
const ntOpenOver =
  (open: NonNullable<Replaced['OpenProcess']>, lastError: () => number): Replaced['NtOpenProcess'] =>
  (handle, access, attributes, client) => {
    const status = realKernel32!.NtOpenProcess(handle, access, attributes, client);
    if (status !== 0) return status;
    const opened = handle as Buffer;
    realKernel32!.CloseHandle(opened.readBigUInt64LE());
    const answer = open(access, 0, Number((client as Buffer).readBigUInt64LE()));
    opened.writeBigUInt64LE(answer);
    if (answer) return 0;
    return lastError() === ERROR_ACCESS_DENIED ? STATUS_ACCESS_DENIED | 0 : STATUS_UNSUCCESSFUL;
  };

export const withKernel32 = (replaced: Replaced) =>
  ({
    ...realKernel32,
    ...(replaced.OpenProcess && {
      NtOpenProcess: ntOpenOver(replaced.OpenProcess, replaced.GetLastError ?? (() => 0)),
    }),
    ...replaced,
  }) as containment.Kernel32;

// The system's process list as NtQuerySystemInformation reads it, for withKernel32: started runs as each read starts,
// given its number from 1, and a read it gives a status fails with it, though the list was filled. A list refused for
// its room is read again as the same read.
export function eachListRead(
  started: (read: number) => number | undefined,
): NonNullable<Replaced['NtQuerySystemInformation']> {
  let [read, again] = [0, false];
  let failure: number | undefined;
  return (...query) => {
    if (!again) failure = started(++read);
    const status = realKernel32!.NtQuerySystemInformation(...query);
    again = status >>> 0 === STATUS_INFO_LENGTH_MISMATCH;
    return again ? status : (failure ?? status);
  };
}

// A kernel32 over base, the real one unless given, whose first OpenProcess, the one that puts a command's root in its
// new job, waits until the root's console host has started, as a loaded machine lets it start first (#285, #564). The
// wait is bounded because node:test cannot time out a case that never yields. Its first AssignProcessToJobObject, the
// root's, throws unless the root's console host is then outside the job, so no case through it passes without the race.
export function afterConsoleHost(base: containment.Kernel32 = realKernel32!) {
  const real = realKernel32!;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let [first, rootPid] = [true, 0];
  return {
    ...base,
    OpenProcess(access, inherit, pid) {
      for (let tries = 0; first && tries < 6000 && !containment.linkedDescendants(real, pid).length; tries++)
        Atomics.wait(pause, 0, 0, 10);
      if (first) rootPid = pid;
      first = false;
      return base.OpenProcess(access, inherit, pid);
    },
    AssignProcessToJobObject(job, handle) {
      const assigned = base.AssignProcessToJobObject(job, handle);
      if (!rootPid) return assigned;
      const outside = containment.linkedDescendants(real, rootPid).filter((pid) => {
        const host = real.OpenProcess(PROCESS_QUERY_LIMITED, 0, pid);
        const inJob = Buffer.alloc(4);
        const isOutside = host !== 0n && real.IsProcessInJob(host, job, inJob) !== 0 && !inJob.readInt32LE();
        if (host) real.CloseHandle(host);
        return isOutside;
      });
      rootPid = 0;
      if (outside.length) return assigned;
      // createJob catches this throw and runs the command uncontained, so it is thrown again outside gg, as the case's
      // own failure
      const missed = new Error('afterConsoleHost: no console host outside the job, no race');
      process.nextTick(() => {
        throw missed;
      });
      throw missed;
    },
  } as containment.Kernel32;
}

// A kernel32 that cannot create a job, as when the job object is refused.
export const noJob = () => withKernel32({ CreateJobObjectW: () => 0n });

// A kernel32 over the real one that, while calls.on, records each Windows function called by name, and answers the one
// named calls.failing with 0, a failed BOOL call's answer, so a case can fail each read a job's call makes in turn. A
// function of node:ffi's own beside them, which has no address in a Windows library, cannot fail and is left as it is.
export function recordedCalls() {
  const calls = { on: false, names: [] as string[], failing: undefined as string | undefined };
  const real = realKernel32 as unknown as Record<string, (...args: unknown[]) => unknown>;
  const kernel32 = Object.fromEntries(
    Object.entries(real).map(([name, call]) => {
      const recorded = (...args: unknown[]) => {
        if (calls.on) calls.names.push(name);
        return calls.on && name === calls.failing ? 0 : call(...args);
      };
      return [name, 'pointer' in call ? recorded : call];
    }),
  );
  return { kernel32: kernel32 as unknown as containment.Kernel32, calls };
}

// What gg may do with a process outside its job, in the order it tries them (ADR 0030 decision 3): put it in gg's job,
// in a new job of its own, or terminate it.
export type Adoption = 'gg-job' | 'new-job' | 'terminate';

const EXTENDED_LIMIT_INFORMATION = 9; // LimitFlags at byte 16
const BREAKAWAY_OK = 0x800;
const PROCESS_QUERY_LIMITED = 0x1000;
// A handle as kernel32's functions take one.
type Handle = Parameters<containment.Kernel32['CloseHandle']>[0];

// Whether pid is the console host Windows started with gg's root, which createJob puts in gg's job as part of gg's own
// start (#564), so never an escapee: a conhost.exe whose parent is the root, as leftoverPids tells the command's own.
const rootsHost = (rootPid: number, pid: number) =>
  containment
    .processes(realKernel32!)
    .some((listed) => listed.pid === pid && listed.parentPid === rootPid && listed.exe.toLowerCase() === 'conhost.exe');

// A kernel32 whose jobs let a child break away, as gg's did before #530, so Git Bash's node leaves gg's job as a
// packaged app's child does (ADR 0021's replaced-function seam, #531). attempts records by pid each Adoption gg tries
// for a process outside gg's own start, and each Adoption in refused fails for it; refused 'terminate' fails every
// job's termination but gg's too. gg's job is the first job made, and its own start the first process put in one with
// that process's console host, which createJob puts in gg's job too when it started first (#564). With closedOutside,
// once gg's start is in its job, every process outside that job but the test's own and that host is closed to gg, as
// one run under another account is: its OpenProcess fails with access denied.
export function breakawayJobs(refused: Adoption[] = [], { closedOutside = false } = {}) {
  const real = realKernel32!;
  const attempts = new Map<number, Adoption[]>();
  const pids = new Map<Handle, number>();
  let ggJob: Handle | undefined;
  let started = false;
  let rootPid = 0;
  let denied = false;
  const outsideGgJob = (pid: number) => {
    const probe = real.OpenProcess(PROCESS_QUERY_LIMITED, 0, pid);
    if (!probe) return false;
    const inJob = Buffer.alloc(4);
    const outside = real.IsProcessInJob(probe, ggJob ?? 0n, inJob) !== 0 && inJob.readInt32LE() === 0;
    real.CloseHandle(probe);
    return outside;
  };
  const tried = (handle: Handle, adoption: Adoption) => {
    const pid = pids.get(handle) ?? 0;
    if (!attempts.has(pid)) processProbe.remember(pid); // held by gg's handle, so the pid is still this process
    attempts.set(pid, [...(attempts.get(pid) ?? []), adoption]);
    return !refused.includes(adoption);
  };
  const kernel32 = withKernel32({
    CreateJobObjectW: (...create) => {
      const job = real.CreateJobObjectW(...create);
      ggJob ??= job;
      return job;
    },
    SetInformationJobObject: (job, kind, limits, length) => {
      const flags = limits as Buffer;
      if (kind === EXTENDED_LIMIT_INFORMATION) flags.writeUInt32LE(flags.readUInt32LE(16) | BREAKAWAY_OK, 16);
      return real.SetInformationJobObject(job, kind, limits, length);
    },
    OpenProcess: (access, inherit, pid) => {
      denied = closedOutside && started && pid !== process.pid && outsideGgJob(pid) && !rootsHost(rootPid, pid);
      if (denied) return 0n;
      const handle = real.OpenProcess(access, inherit, pid);
      if (handle) pids.set(handle, pid);
      return handle;
    },
    GetLastError: () => (denied ? ((denied = false), ERROR_ACCESS_DENIED) : real.GetLastError()),
    CloseHandle: (handle) => {
      pids.delete(handle);
      return real.CloseHandle(handle);
    },
    AssignProcessToJobObject: (job, handle) => {
      if (!started) rootPid = pids.get(handle) ?? 0;
      const ggStart = !started || (job === ggJob && rootsHost(rootPid, pids.get(handle) ?? 0));
      started = true;
      if (ggStart || tried(handle, job === ggJob ? 'gg-job' : 'new-job'))
        return real.AssignProcessToJobObject(job, handle);
      return 0;
    },
    TerminateProcess: (handle, code) => (tried(handle, 'terminate') ? real.TerminateProcess(handle, code) : 0),
    TerminateJobObject: (job, code) =>
      job !== ggJob && refused.includes('terminate') ? 0 : real.TerminateJobObject(job, code),
  });
  return { kernel32, attempts };
}

// A kernel32 whose job refuses termination, with the pids the job listed, so a case can see they all end. Each is
// recorded as the job lists it, while it runs.
export function refusedTermination() {
  const members = new Set<number>();
  const kernel32 = withKernel32({
    TerminateJobObject: () => 0,
    QueryInformationJobObject: (...query) => {
      const answered = realKernel32?.QueryInformationJobObject(...query) ?? 0;
      const list = query[2] as Buffer;
      if (answered)
        for (let i = 0; i < list.readUInt32LE(4); i++) {
          const pid = Number(list.readBigUInt64LE(8 + 8 * i));
          if (!members.has(pid)) processProbe.remember(pid);
          members.add(pid);
        }
      return answered;
    },
  });
  return { kernel32, members };
}
