// lib/job-watcher.ts's last poll on Windows, run by its cleanup (terminate), over a stand-in job whose one member is
// this test process: two processes it starts are outside the job, one that gg opens and one closed to gg, as a process
// of another account is. The real kernel32 lists them; a copy closes the one and counts the snapshots gg's thread
// takes, so a case can fail one.
import { spawn } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as containment from '../../../lib/containment.ts';
import * as containmentReport from '../../../lib/containment-report.ts';
import * as jobWatcher from '../../../lib/job-watcher.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as kernel32Doubles from '../../support/kernel32-doubles.ts';
import * as processProbe from '../../support/process-probe.ts';
import * as options from '../../support/shell-case-options.ts';

const ERROR_ACCESS_DENIED = 5;
const STATUS_UNSUCCESSFUL = 0xc000_0001;

// A running process this test starts, by its pid, ended after the case.
async function outside(t: TestContext, name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'gg-watcher-'));
  const pidFile = join(directory, `${name}.pid`);
  spawn(process.execPath, [childScripts.LONG_LIVED, pidFile], { stdio: 'ignore' }).unref();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.after(() => processProbe.endProcessIn(pidFile));
  await processProbe.waitFor(() => processProbe.pidIn(pidFile) > 0, t.signal);
  return processProbe.pidIn(pidFile);
}

// Ends pid and waits, at most 10 s, until the system's list no longer gives it at its start, since TerminateProcess
// returns before the process has left it (CI run 46492419005); the real kernel32's snapshots are not counted. Whether
// it left in time.
function endUnlisted(pid: number, real: containment.Kernel32) {
  const listedStart = () => containment.processes(real).find((entry) => entry.pid === pid)?.started;
  const started = listedStart();
  process.kill(pid);
  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    if (started === undefined || listedStart() !== started) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return false;
}

// A job whose one member is this process, which holds what the watcher asks it to and records it held, or with holds
// false, holds nothing, as for a process ended before its hold.
const standIn = (holds = true): containment.Job => ({
  members: () => [process.pid],
  leftovers: () => [],
  terminate: () => {},
  emptied: async () => {},
  hold: ({ pid, parentPid }, started) =>
    holds ? { pid, created: null, commandLine: null, parentPid, started, held: true } : null,
  outside: () => true,
  exited: () => false,
  endHeld: async () => {},
  close: () => {},
});

// Cleanup's last poll with an opened and a closed process outside the job, gg's thread's snapshots counted from its
// first: closed(snapshots) says whether the closed one refuses gg, failsFrom the snapshot whose process query fails,
// and endsAt the snapshot before which the closed one ends and leaves the list; without holds the job holds no process,
// so the closed one is the only escapee left to link. memberReads is how many reads of the job's members still give
// this process, as a starter that leaves the job; periodic runs the watcher's polls every 50 ms and waits for a second
// members read, a poll after the first one's fresh read, before cleanup. unread is whether cleanup's errors give the
// failed read, and containment the cleanup report's under a job.
async function cleanupOf(
  t: TestContext,
  closed: (snapshots: number) => boolean,
  { failsFrom = Infinity, endsAt = Infinity, holds = true, memberReads = Infinity, periodic = false } = {},
) {
  const [opened, closedPid] = [await outside(t, 'opened'), await outside(t, 'closed')];
  const real = kernel32Doubles.realKernel32!;
  let [snapshots, denied, unlisted] = [0, false, endsAt === Infinity];
  const kernel32 = kernel32Doubles.withKernel32({
    CreateToolhelp32Snapshot: (...args) => {
      if (++snapshots === endsAt) unlisted = endUnlisted(closedPid, real);
      return real.CreateToolhelp32Snapshot(...args);
    },
    NtQuerySystemInformation: (...args) =>
      snapshots >= failsFrom ? STATUS_UNSUCCESSFUL : real.NtQuerySystemInformation(...args),
    OpenProcess: (access, inherit, pid) => {
      denied = pid === closedPid && closed(snapshots);
      return denied ? 0n : real.OpenProcess(access, inherit, pid);
    },
    GetLastError: () => (denied ? ((denied = false), ERROR_ACCESS_DENIED) : real.GetLastError()),
  });
  let reads = 0;
  const job = { ...standIn(holds), members: () => (++reads <= memberReads ? [process.pid] : []) };
  const watcher = jobWatcher.watch(job, kernel32, periodic ? 50 : 3_600_000);
  if (periodic) await processProbe.waitFor(() => reads >= 2, t.signal);
  const cleanup = await jobWatcher.terminate(job, process.pid, kernel32, watcher);
  const unread = cleanup.cleanupErrors.some((error) => error.startsWith('could not confirm a closed process'));
  const started = { job: null } as unknown as containment.Started;
  const report = containmentReport.reportOf(started, { kind: 'job' }, cleanup, watcher);
  assert.ok(unlisted, 'the closed process was still listed 10 s after it was ended');
  const linkedAs = (pid: number) => {
    const linked = watcher.linked.get(pid);
    return linked && { held: linked.held, created: linked.created, commandLine: linked.commandLine };
  };
  return { opened: linkedAs(opened), closed: linkedAs(closedPid), unread, containment: report.containment.kind };
}

// Cleanup's last poll as cleanupOf gives it, with the opened process, less the report's containment.
async function lastPoll(
  t: TestContext,
  closed: (snapshots: number) => boolean,
  failsFrom = Infinity,
  endsAt = Infinity,
) {
  const { opened, closed: closedLinked, unread } = await cleanupOf(t, closed, { failsFrom, endsAt });
  return { opened, closed: closedLinked, unread };
}

const HELD = { held: true, created: null, commandLine: null };
const NAMED = { held: false, created: null, commandLine: null };

// The fresh read that confirms a closed process at its listed start fails: the opened process found in the same poll is
// held all the same, and the closed one is not named, since no read confirmed its start; the poll gives the failed
// read, which cleanup records as a cleanup error, so it stays unconfirmed (ADR 0030 decisions 3 and 4, #583 D3 A).
test(
  'the last poll holds what it found and gives the failed read in place of a closed process when its fresh read fails',
  options.WIN_CASE,
  async (t) => {
    assert.deepEqual(await lastPoll(t, () => true, 2), { opened: HELD, closed: undefined, unread: true });
  },
);

// A closed process is named from what the poll listed, never read again by its pid, which may name another process by
// then: here its pid opens once the fresh read has run, as a newcomer gg may open would (#583).
test('the last poll names a closed process without opening its pid again', options.WIN_CASE, async (t) => {
  assert.deepEqual(await lastPoll(t, (snapshots) => snapshots < 2), { opened: HELD, closed: NAMED, unread: false });
});

// The closed process ends before the fresh read: it is not named, since no read at link time showed it at its start
// (#583 D2 A).
test('the last poll does not name a closed process that ended before its fresh read', options.WIN_CASE, async (t) => {
  assert.equal((await lastPoll(t, () => true, Infinity, 2)).closed, undefined);
});

// The fresh read fails and the job holds no process, so nothing is linked, but gg saw the closed one and could not
// confirm it, so the cleanup reports none and the Ticket waits for a person, not for a later Run to confirm it under
// the job (ADR 0030 decision 4, #583 D5 A).
test(
  'a cleanup whose fresh read fails for a closed process, with nothing linked, reports containment none',
  options.WIN_CASE,
  async (t) => {
    assert.deepEqual(await cleanupOf(t, () => true, { failsFrom: 2, holds: false }), {
      opened: undefined,
      closed: undefined,
      unread: true,
      containment: 'none',
    });
  },
);

// Each way a closed process a poll saw could go unchecked, its starter leaving the job between the poll's sight of it
// and its fresh read: it is named all the same, and the cleanup reports none (#583 D5 A). The other ways are the cases
// above: cleanup's fresh read failing, and the process ending before it. A periodic poll's fresh read failing is not
// reachable here, since the snapshot thread reads with its own kernel32 (lib/snapshot-worker.ts).
const SEEN_ROUTES = [
  { route: "cleanup's last poll", periodic: false },
  { route: 'a periodic poll', periodic: true },
];
for (const { route, periodic } of SEEN_ROUTES) {
  test(
    `a closed process ${route} saw is named when its starter leaves the job before its fresh read`,
    options.WIN_CASE,
    async (t) => {
      assert.deepEqual(await cleanupOf(t, () => true, { holds: false, memberReads: 1, periodic }), {
        opened: undefined,
        closed: NAMED,
        unread: false,
        containment: 'none',
      });
    },
  );
}

// A closed process a periodic poll saw waits for its fresh read, but the watcher stops before it, as lib/exec.ts stops
// it before cleanup; cleanup's last poll then opens the process and holds it, and that poll's fresh read does not put a
// named one in its place, which cleanup would not end (#583).
test('cleanup ends a process its last poll held that a periodic poll saw closed', options.WIN_CASE, async (t) => {
  const closedPid = await outside(t, 'closed');
  const real = kernel32Doubles.realKernel32!;
  let [snapshots, denied] = [0, false];
  const kernel32 = kernel32Doubles.withKernel32({
    CreateToolhelp32Snapshot: (...args) => (snapshots++, real.CreateToolhelp32Snapshot(...args)),
    OpenProcess: (access, inherit, pid) => {
      denied = pid === closedPid && snapshots === 0;
      return denied ? 0n : real.OpenProcess(access, inherit, pid);
    },
    GetLastError: () => (denied ? ((denied = false), ERROR_ACCESS_DENIED) : real.GetLastError()),
  });
  let watcher: jobWatcher.JobWatcher | undefined;
  let stopped: Promise<void> | undefined;
  const ended: number[] = [];
  const job: containment.Job = {
    ...standIn(),
    // the periodic poll's own read of the members stops the watcher before its fresh read
    members: () => ((stopped ??= watcher!.stop()), [process.pid]),
    endHeld: async (pids) => void ended.push(...pids),
  };
  watcher = jobWatcher.watch(job, kernel32, 50);
  await processProbe.waitFor(() => stopped !== undefined, t.signal);
  await stopped;
  await jobWatcher.terminate(job, process.pid, kernel32, watcher);
  assert.equal(watcher.linked.get(closedPid)?.held, true);
  assert.ok(ended.includes(closedPid));
});

// As above, but the last poll's fresh read fails: the held process no longer waits for it, so no read is needed and
// none is recorded as a cleanup error, which would leave the cleanup unconfirmed for nothing (#583 D9 A).
test(
  'cleanup needs no fresh read for a process its last poll held that a periodic poll saw closed',
  options.WIN_CASE,
  async (t) => {
    const closedPid = await outside(t, 'closed');
    const real = kernel32Doubles.realKernel32!;
    let [snapshots, denied] = [0, false];
    const kernel32 = kernel32Doubles.withKernel32({
      CreateToolhelp32Snapshot: (...args) => (snapshots++, real.CreateToolhelp32Snapshot(...args)),
      NtQuerySystemInformation: (...args) =>
        snapshots >= 2 ? STATUS_UNSUCCESSFUL : real.NtQuerySystemInformation(...args),
      OpenProcess: (access, inherit, pid) => {
        denied = pid === closedPid && snapshots === 0;
        return denied ? 0n : real.OpenProcess(access, inherit, pid);
      },
      GetLastError: () => (denied ? ((denied = false), ERROR_ACCESS_DENIED) : real.GetLastError()),
    });
    let watcher: jobWatcher.JobWatcher | undefined;
    let stopped: Promise<void> | undefined;
    const ended: number[] = [];
    const job: containment.Job = {
      ...standIn(),
      members: () => ((stopped ??= watcher!.stop()), [process.pid]),
      endHeld: async (pids) => void ended.push(...pids),
    };
    watcher = jobWatcher.watch(job, kernel32, 50);
    await processProbe.waitFor(() => stopped !== undefined, t.signal);
    await stopped;
    const cleanup = await jobWatcher.terminate(job, process.pid, kernel32, watcher);
    assert.deepEqual(cleanup.cleanupErrors, []);
    assert.equal(watcher.unconfirmed, false);
    assert.equal(watcher.linked.get(closedPid)?.held, true);
    assert.ok(ended.includes(closedPid));
  },
);

const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
const ERROR_NO_SYSTEM_RESOURCES = 1450;
const [ERROR_INVALID_HANDLE, ERROR_GEN_FAILURE] = [6, 31];
// What each read the last poll makes throws when it fails: a snapshot of the system's processes, its first entry or one
// after the third, or the job's members.
const READ_FAILURES = {
  'process list': `CreateToolhelp32Snapshot: win32 error ${ERROR_NO_SYSTEM_RESOURCES}`,
  'first entry': `Process32FirstW/Process32NextW: win32 error ${ERROR_INVALID_HANDLE}`,
  'fourth entry': `Process32FirstW/Process32NextW: win32 error ${ERROR_GEN_FAILURE}`,
  'job members': 'QueryInformationJobObject: win32 error 6',
};
type LastPollRead = keyof typeof READ_FAILURES;

// Cleanup over a job that holds nothing, with an opened and a closed process outside it: each read of the system's
// process list and of the job's members its last poll makes, in order, with the one at failing failed, and the cleanup
// errors and the report's containment under a job.
async function lastPollReads(t: TestContext, failing = -1) {
  await outside(t, 'opened');
  const closedPid = await outside(t, 'closed');
  const real = kernel32Doubles.realKernel32!;
  const reads: LastPollRead[] = [];
  let [polled, entries, lastError] = [false, 0, 0];
  // A read failed or denied sets the error the next GetLastError answers, once, as the thread's own last error does.
  const fails = (read: LastPollRead, error = 0) =>
    !polled && reads.push(read) - 1 === failing && ((lastError = error), true);
  const kernel32 = kernel32Doubles.withKernel32({
    CreateToolhelp32Snapshot: (...args) =>
      fails('process list', ERROR_NO_SYSTEM_RESOURCES) ? INVALID_HANDLE : real.CreateToolhelp32Snapshot(...args),
    Process32FirstW: (...args) =>
      ((entries = 1), fails('first entry', ERROR_INVALID_HANDLE)) ? 0 : real.Process32FirstW(...args),
    Process32NextW: (...args) =>
      ++entries === 4 && fails('fourth entry', ERROR_GEN_FAILURE) ? 0 : real.Process32NextW(...args),
    OpenProcess: (access, inherit, pid) =>
      pid === closedPid ? ((lastError = ERROR_ACCESS_DENIED), 0n) : real.OpenProcess(access, inherit, pid),
    GetLastError: () => {
      const error = lastError;
      lastError = 0;
      return error || real.GetLastError();
    },
  });
  const job: containment.Job = {
    ...standIn(false),
    members: () => {
      if (fails('job members')) throw new Error(READ_FAILURES['job members']);
      return [process.pid];
    },
    terminate: () => void (polled = true),
  };
  const watcher = jobWatcher.watch(job, kernel32, 3_600_000);
  const cleanup = await jobWatcher.terminate(job, process.pid, kernel32, watcher);
  const started = { job: null } as unknown as containment.Started;
  const report = containmentReport.reportOf(started, { kind: 'job' }, cleanup, watcher);
  return { reads, errors: cleanup.cleanupErrors, confirmed: report.confirmed, containment: report.containment.kind };
}

// Each read the last poll makes, failed in turn: an escapee it would have seen may still run outside the job, so the
// cleanup records the failed read as a cleanup error and is not confirmed, and reports containment none, as a failed
// fresh read already does (#588 Q1 A, #583 D3 A and D5 A).
test(
  'each read the last poll makes that fails leaves cleanup unconfirmed under containment none',
  options.WIN_CASE,
  async (t) => {
    const { reads, errors } = await lastPollReads(t);
    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(reads)].sort(), Object.keys(READ_FAILURES).sort(), `the last poll's reads: ${reads}`);
    const outcomes = [];
    for (const [failing, read] of reads.entries()) {
      const cleanup = await lastPollReads(t, failing);
      const recorded = cleanup.errors.some((error) => error.includes(READ_FAILURES[read]));
      outcomes.push({ failing, read, recorded, confirmed: cleanup.confirmed, containment: cleanup.containment });
    }
    const unconfirmed = { recorded: true, confirmed: false, containment: 'none' };
    assert.deepEqual(
      outcomes,
      reads.map((read, failing) => ({ failing, read, ...unconfirmed })),
    );
  },
);

// A periodic poll runs before a process leaves the job, which holds nothing; the last poll's own snapshot then fails,
// so no poll saw the process. Cleanup is not confirmed, gives the snapshot's failure, and reports containment none
// (#588 Q1 A).
test(
  "cleanup is not confirmed when the last poll's snapshot fails after a periodic poll",
  options.WIN_CASE,
  async (t) => {
    let [reads, failed] = [0, false];
    const kernel32 = kernel32Doubles.withKernel32({
      CreateToolhelp32Snapshot: () => ((failed = true), INVALID_HANDLE),
      GetLastError: () =>
        failed ? ((failed = false), ERROR_NO_SYSTEM_RESOURCES) : kernel32Doubles.realKernel32!.GetLastError(),
    });
    const job = { ...standIn(false), members: () => (reads++, [process.pid]) };
    const watcher = jobWatcher.watch(job, kernel32, 50);
    await processProbe.waitFor(() => reads >= 1, t.signal);
    await watcher.stop();
    await outside(t, 'escapee');
    const cleanup = await jobWatcher.terminate(job, process.pid, kernel32, watcher);
    const report = containmentReport.reportOf(
      { job: null } as unknown as containment.Started,
      { kind: 'job' },
      cleanup,
      watcher,
    );
    assert.deepEqual(
      {
        recorded: cleanup.cleanupErrors.some((error) => error.includes(READ_FAILURES['process list'])),
        confirmed: report.confirmed,
        containment: report.containment.kind,
      },
      { recorded: true, confirmed: false, containment: 'none' },
    );
  },
);

// An escapee the last poll first holds has started a child closed to gg: the poll's holds make the escapee a seed, so
// the child is linked through it, confirmed by the poll's fresh read and named a survivor, though no later poll runs
// (#588, closedLinked after the holds).
test('the last poll names a closed child of an escapee it first holds a survivor', options.WIN_CASE, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gg-watcher-'));
  const pidFile = join(directory, 'child.pid');
  const starter = spawn(process.execPath, [childScripts.CHILD_STARTER, childScripts.LONG_LIVED, pidFile], {
    stdio: 'ignore',
  });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.after(() => starter.kill());
  t.after(() => processProbe.endProcessIn(pidFile));
  await processProbe.waitFor(() => processProbe.pidIn(pidFile) > 0, t.signal);
  const [escapee, child] = [starter.pid ?? 0, processProbe.pidIn(pidFile)];
  const real = kernel32Doubles.realKernel32!;
  let denied = false;
  const kernel32 = kernel32Doubles.withKernel32({
    OpenProcess: (access, inherit, pid) => ((denied = pid === child) ? 0n : real.OpenProcess(access, inherit, pid)),
    GetLastError: () => (denied ? ((denied = false), ERROR_ACCESS_DENIED) : real.GetLastError()),
  });
  const job = standIn();
  const watcher = jobWatcher.watch(job, kernel32, 3_600_000);
  const cleanup = await jobWatcher.terminate(job, process.pid, kernel32, watcher);
  assert.deepEqual(
    {
      escapee: watcher.linked.get(escapee)?.held,
      child: watcher.linked.get(child)?.held,
      survivor: cleanup.survivors.find(({ pid }) => pid === child)?.error,
    },
    { escapee: true, child: false, survivor: 'gg could not open it, so it is not verified gone' },
  );
});

// A member's child listed running and ended before the job's members are read, gone from them but still open to gg, is
// in the job, not an escapee (#564, #583 D10 D).
test('the last poll sights no ended child of a member, which is still in the job', options.WIN_CASE, async (t) => {
  const real = kernel32Doubles.realKernel32!;
  // on a line of stdin, starts a child that ends after 700 ms, prints its pid, and stays running
  const parentScript =
    "process.stdin.once('data',()=>{const c=require('child_process').spawn(process.execPath,['-e'," +
    "'setTimeout(()=>{},700)']);console.log(c.pid);setTimeout(()=>{},30000)})";
  const parent = spawn(process.execPath, ['-e', parentScript], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => parent.kill());
  await new Promise((started) => parent.on('spawn', started));
  const realJob = containment.createJob(real, parent.pid!);
  t.after(() => realJob.close());
  const childPid: number = await new Promise((answer) => {
    parent.stdout!.once('data', (line) => answer(Number(String(line).trim())));
    parent.stdin!.write('go\n');
  });
  const handle = real.OpenProcess(0x1000 | 0x10_0000, 0, childPid); // keeps the ended child open, as its parent may
  t.after(() => real.CloseHandle(handle));
  // the members are read once the child, listed running, has ended
  const job = { ...realJob, members: () => (real.WaitForSingleObject(handle, 10_000), realJob.members()) };
  let sightings = 0;
  const watcher = jobWatcher.watch(job, real, 60_000, () => void sightings++);
  watcher.poll();
  await watcher.stop();
  assert.equal(sightings, 0);
  assert.equal(watcher.linked.has(childPid), false);
});

// Cleanup over a real job around a holder whose members also give this process, so an escapee this test starts is
// linked outside it at the last poll, through the kernel32 doubles give for the escapee's pid; arm runs once the
// watcher is set up. The cleanup errors, the report's confirmation and containment under a job, and whether the
// escapee still runs after cleanup, which then ends it.
async function escapeeCleanup(
  t: TestContext,
  doubles: (escapee: number) => { kernel32: containment.Kernel32; arm?: () => void },
) {
  const [holder, escapee] = [await outside(t, 'holder'), await outside(t, 'escapee')];
  const { kernel32, arm = () => {} } = doubles(escapee);
  const realJob = containment.createJob(kernel32, holder);
  const job = { ...realJob, members: () => [...realJob.members(), process.pid] };
  const watcher = jobWatcher.watch(job, kernel32, 3_600_000);
  arm();
  const cleanup = await jobWatcher.terminate(job, holder, kernel32, watcher);
  const started = { job: null } as unknown as containment.Started;
  const report = containmentReport.reportOf(started, { kind: 'job' }, cleanup, watcher);
  const alive = processProbe.alive(escapee);
  realJob.close();
  processProbe.endProcess(escapee);
  const {
    confirmed,
    containment: { kind },
  } = report;
  return { escapee, errors: cleanup.cleanupErrors, survivors: cleanup.survivors, confirmed, containment: kind, alive };
}

// How the escapee's reads fail: the error its opens give, by the access asked and the opens before it, and the read of
// its start from which each fails.
type EscapeeReads = { openFails?: (access: number, opens: number) => number; startFailsFrom?: number };
const PROCESS_QUERY_LIMITED = 0x1000;
const ESCAPEE_READ_FAILURES: Record<string, EscapeeReads> = {
  'its start read fails': { startFailsFrom: 0 },
  'its start read fails after the first': { startFailsFrom: 1 },
  'its open fails with an error other than access denied': { openFails: () => ERROR_GEN_FAILURE },
  'its open is denied after its start was read': { openFails: (_access, opens) => (opens ? ERROR_ACCESS_DENIED : 0) },
  'its hold is denied, then its start read fails': {
    openFails: (access) => (access === PROCESS_QUERY_LIMITED ? 0 : ERROR_ACCESS_DENIED),
    startFailsFrom: 2,
  },
};

// A kernel32 whose reads of the escapee fail as reads says, each setting the error GetLastError answers next, once.
const failingEscapee = (reads: EscapeeReads) => (escapee: number) => {
  const real = kernel32Doubles.realKernel32!;
  const handles = new Set<unknown>();
  let [opens, starts, lastError] = [0, 0, 0];
  const kernel32 = kernel32Doubles.withKernel32({
    OpenProcess: (access, inherit, pid) => {
      lastError = pid === escapee ? (reads.openFails?.(access, opens++) ?? 0) : 0;
      const handle = lastError ? 0n : real.OpenProcess(access, inherit, pid);
      if (pid === escapee && handle) handles.add(handle);
      return handle;
    },
    GetProcessTimes: (handle, ...times) => {
      if (!handles.has(handle) || starts++ < (reads.startFailsFrom ?? Infinity))
        return real.GetProcessTimes(handle, ...times);
      lastError = ERROR_GEN_FAILURE;
      return 0;
    },
    CloseHandle: (handle) => (handles.delete(handle), real.CloseHandle(handle)),
    GetLastError: () => {
      const error = lastError;
      lastError = 0;
      return error || real.GetLastError();
    },
  });
  return { kernel32 };
};

// Each way the last poll's open or start read of an escapee can fail with anything but access denied before its start
// was read, or no such process: it proves neither that the escapee is gone nor that it is closed to gg, so the last
// poll records it as a cleanup error naming the escapee, and cleanup is not confirmed (#588 D2 A, Q1 A).
for (const [failure, reads] of Object.entries(ESCAPEE_READ_FAILURES))
  test(`cleanup is not confirmed when the last poll finds an escapee and ${failure}`, options.WIN_CASE, async (t) => {
    const cleanup = await escapeeCleanup(t, failingEscapee(reads));
    const named = cleanup.errors.some(
      (error) => error.startsWith('could not look for escapees') && error.includes(`pid ${cleanup.escapee}`),
    );
    assert.deepEqual(
      { named, confirmed: cleanup.confirmed, containment: cleanup.containment },
      { named: true, confirmed: false, containment: 'none' },
    );
  });

// The ntdll queries answer 0 for success, so recordedCalls' 0 fails neither; recordedCalls' 0 is a BOOL call's
// failure, and FAILED_ANSWERS models the rest.
const NTSTATUS_CALLS = new Set(['NtQueryInformationProcess', 'NtQuerySystemInformation']);
// What each kernel32 call that does not return a BOOL answers when it fails; a handle 0 reads as 0n where gg tests it.
const FAILED_ANSWERS: Record<string, unknown> = {
  CreateToolhelp32Snapshot: 0xffff_ffff_ffff_ffffn, // INVALID_HANDLE_VALUE
  WaitForSingleObject: 0xffff_ffff, // WAIT_FAILED
};
const BOOL_OR_HANDLE = new Set([
  'Process32FirstW',
  'Process32NextW',
  'CloseHandle',
  'QueryInformationJobObject',
  'OpenProcess',
  'GetProcessTimes',
  'IsProcessInJob',
  'AssignProcessToJobObject',
  'TerminateJobObject',
  'TerminateProcess',
  'GetExitCodeProcess',
  'CreateJobObjectW',
  'SetInformationJobObject',
]);

// Cleanup over escapeeCleanup's job with every call of the kernel32 function failing named failed from the watcher's
// setup on (recordedCalls), the error GetLastError answers right after it set; with the names of the calls it made.
async function recordedCleanup(t: TestContext, failing?: string) {
  const { kernel32: recording, calls } = kernel32Doubles.recordedCalls();
  calls.failing = failing;
  const real = kernel32Doubles.realKernel32!;
  const lastError = () =>
    failing !== undefined && calls.names.at(-1) === failing ? ERROR_GEN_FAILURE : real.GetLastError();
  const answers = Object.entries(FAILED_ANSWERS).map(([name, value]) => {
    const call = (recording as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
    return [
      name,
      (...args: unknown[]) => {
        const answer = call(...args);
        return calls.on && calls.failing === name ? value : answer;
      },
    ];
  });
  const kernel32 = { ...recording, ...Object.fromEntries(answers), GetLastError: lastError } as containment.Kernel32;
  const cleanup = await escapeeCleanup(t, () => ({ kernel32, arm: () => void (calls.on = true) }));
  calls.on = false;
  return { ...cleanup, names: [...new Set(calls.names)] };
}

// Each kernel32 function cleanup calls, failed in turn at every call: an escapee a failed read hid is never left
// running under a confirmed cleanup; it is ended, or cleanup is not confirmed (#588 D2 A, Q1 A).
test(
  'each kernel32 call cleanup makes that fails leaves no escapee running under a confirmed cleanup',
  options.WIN_CASE,
  async (t) => {
    const { names, confirmed } = await recordedCleanup(t);
    assert.equal(confirmed, true);
    assert.ok(names.includes('GetProcessTimes') && names.includes('OpenProcess'), `cleanup's calls: ${names}`);
    const failing = names.filter((name) => !NTSTATUS_CALLS.has(name));
    const unmodelled = failing.filter((name) => !BOOL_OR_HANDLE.has(name) && !(name in FAILED_ANSWERS));
    assert.deepEqual(unmodelled, [], 'each failed call answers its own failure value');
    const outcomes = [];
    for (const name of failing) {
      const cleanup = await recordedCleanup(t, name);
      outcomes.push({ failing: name, escapeeRuns: cleanup.confirmed && cleanup.alive });
    }
    assert.deepEqual(
      outcomes,
      failing.map((name) => ({ failing: name, escapeeRuns: false })),
    );
  },
);

// A held escapee whose wait fails was never seen to exit, nor seen running once ended: its survivor says only the
// first (#588 D3 A).
test('a held escapee whose wait fails is a survivor cleanup never saw exit', options.WIN_CASE, async (t) => {
  const cleanup = await recordedCleanup(t, 'WaitForSingleObject');
  assert.deepEqual(
    cleanup.survivors.map(({ pid, error }) => ({ pid, error })),
    [{ pid: cleanup.escapee, error: 'not verified gone: cleanup never saw it exit' }],
  );
});
