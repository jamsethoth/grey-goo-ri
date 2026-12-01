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
    GetLastError: () => (denied ? ERROR_ACCESS_DENIED : real.GetLastError()),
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
    GetLastError: () => (denied ? ERROR_ACCESS_DENIED : real.GetLastError()),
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
      GetLastError: () => (denied ? ERROR_ACCESS_DENIED : real.GetLastError()),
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
