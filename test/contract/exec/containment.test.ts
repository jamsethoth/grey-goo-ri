import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as containment from '../../../lib/containment.ts';
import * as exec from '../../../lib/exec.ts';
import * as runSuite from '../../../scripts/run-suite.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as kernel32Doubles from '../../support/kernel32-doubles.ts';
import * as processProbe from '../../support/process-probe.ts';
import * as options from '../../support/shell-case-options.ts';

const { pidIn } = processProbe;
const ascending = (left: number, right: number) => left - right;

// Each way gg starts a Windows command behind a gate in a new job, here a sleeper that writes pidFile: through cmd.exe,
// or through the node gate.
type Starter = (t: TestContext, kernel32: containment.Kernel32 | null, pidFile: string) => containment.Started;
const STARTERS: Record<'start' | 'startArgv', Starter> = {
  start: (t, kernel32, pidFile) =>
    containment.start(kernel32, childScripts.nodeCommand(t, childScripts.LONG_LIVED, pidFile), undefined),
  startArgv: (_t, kernel32, pidFile) =>
    containment.startArgv(kernel32, { command: process.execPath, args: [childScripts.LONG_LIVED, pidFile] }, {}),
};

// A shell (or the node gate) in a job, with a sleeper it started: the job, and the two pids in ascending order.
async function shellWithSleeper(t: TestContext, kernel32: containment.Kernel32 | null, starter = STARTERS.start) {
  const directory = mkdtempSync(join(tmpdir(), 'gg-containment-'));
  const pidFile = join(directory, 'sleeper.pid');
  const { child, job } = starter(t, kernel32, pidFile);
  // first in, first out: the processes are gone before their directory is removed, which a job not set up leaves too
  t.after(async () => {
    job?.terminate();
    await job?.emptied();
    job?.close();
  });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.ok(job, 'the job was not set up');
  child.stdout?.resume();
  child.stderr?.resume();
  // a sleeper that never starts fails at the case timeout
  await processProbe.waitFor(() => pidIn(pidFile) > 0, t.signal);
  return { job, shellPid: child.pid ?? 0, held: [child.pid ?? 0, pidIn(pidFile)].sort(ascending) };
}

// While the shell runs, its job holds the shell and the sleeper, and the console host CREATE_NO_WINDOW gave it, put in
// the job with the shell when it started first (#564). All are alive, so only the host's name and parent tell it apart.
test('a job names the processes it holds, leaving out the console host of its shell', options.WIN_CASE, async (t) => {
  const { job, shellPid, held } = await shellWithSleeper(t, kernel32Doubles.realKernel32);
  const others = job.members().filter((pid) => !held.includes(pid));
  assert.ok(others.length <= 1, `besides the shell and the sleeper, at most the console host: ${others}`);
  assert.deepEqual(job.leftovers(shellPid).sort(ascending), held);
});

// The console host CREATE_NO_WINDOW gives a gated root starts as the root does, so it can beat the job to it: 4 of 150
// starts on a loaded machine (#285), 4 of 840 (#564). Each starter puts the root's own processes in its job before it
// opens the gate, so nothing the root started is outside the job once the command runs (#564 Q1 A); cleanup's
// leftovers still leave the host out.
for (const [name, starter] of Object.entries(STARTERS))
  test(
    `${name}: a console host that started before the job was set up is put in the job`,
    options.WIN_CASE,
    async (t) => {
      const real = kernel32Doubles.realKernel32 as containment.Kernel32;
      const { job, shellPid, held } = await shellWithSleeper(t, kernel32Doubles.afterConsoleHost(), starter);
      const rootStart = containment.startOf(real, shellPid) as bigint;
      const own = containment
        .processes(real)
        .filter(({ parentPid, started }) => parentPid === shellPid && started !== undefined && started >= rootStart);
      const members = job.members();
      assert.deepEqual(
        {
          hosts: own.filter(({ exe }) => exe.toLowerCase() === 'conhost.exe').length,
          outside: own.filter(({ pid }) => !members.includes(pid)).map(({ pid, exe }) => `${exe} ${pid}`),
        },
        { hosts: 1, outside: [] },
      );
      assert.deepEqual(job.leftovers(shellPid).sort(ascending), held);
    },
  );

test('describe names a running process by its start time and command line', options.WIN_CASE, async (t) => {
  const kernel32 = containment.openKernel32();
  const { shellPid } = await shellWithSleeper(t, kernel32);
  const named = containment.describe(kernel32, shellPid);
  assert.equal(named.pid, shellPid);
  assert.match(named.created ?? '', /^\d{4}-\d{2}-\d{2}T/);
  assert.match(named.commandLine ?? '', /cmd\.exe/);
});

test('describe of a pid that is gone, or with no kernel32, names only the pid', options.WIN_CASE, () => {
  assert.deepEqual(containment.describe(containment.openKernel32(), 0xfffffffc), {
    pid: 0xfffffffc,
    created: null,
    commandLine: null,
  });
  assert.deepEqual(containment.describe(null, 7), { pid: 7, created: null, commandLine: null });
});

// A process closed to gg, as csrss.exe is to a user who is not elevated, refuses OpenProcess, yet the system's process
// list gives its start (#583). Every process is closed here, since a runner may hold no process closed to its user.
test('the snapshot gives the start of a process gg cannot open, read without opening it', options.WIN_CASE, () => {
  const real = kernel32Doubles.realKernel32 as containment.Kernel32;
  let denied = false;
  const closed = kernel32Doubles.withKernel32({
    OpenProcess: () => ((denied = true), 0n),
    GetLastError: () => (denied ? ((denied = false), 5) : real.GetLastError()),
  });
  assert.equal(containment.startOf(closed, process.pid), 'closed');
  const entry = containment.processes(closed).find(({ pid }) => pid === process.pid);
  assert.equal(entry?.started, containment.startOf(real, process.pid));
});

// The system's process list is refused when its room is too small, so a snapshot that started small every time would
// read it twice. Here it needs 2 MiB, forced on any machine.
test('a snapshot starts the process list at the room the last one fitted in', options.WIN_CASE, () => {
  const real = kernel32Doubles.realKernel32 as containment.Kernel32;
  const twoMiB = 2 << 20;
  let calls = 0;
  const kernel32 = kernel32Doubles.withKernel32({
    NtQuerySystemInformation: (kind, list, room, needed) => {
      calls++;
      if (room >= twoMiB) return real.NtQuerySystemInformation(kind, list, room, needed);
      (needed as Buffer).writeUInt32LE(twoMiB);
      return 0xc0000004 | 0;
    },
  });
  containment.processes(kernel32);
  calls = 0;
  containment.processes(kernel32);
  assert.equal(calls, 1);
});

// A process list that never fits its room is not read forever.
test('a snapshot gives up on a process list that keeps outgrowing its room', options.WIN_CASE, () => {
  let calls = 0;
  const growing = kernel32Doubles.withKernel32({
    NtQuerySystemInformation: (_kind, _list, room, needed) => {
      calls++;
      (needed as Buffer).writeUInt32LE(room + 1);
      return 0xc0000004 | 0;
    },
  });
  assert.throws(() => containment.processes(growing), /kept growing past its room/);
  assert.ok(calls <= 6, `${calls} reads`);
});

// The watcher linked a pid at one start; by the hold its pid names a process with another start, which is not the
// watcher's to adopt or end (#531). The same process at its own start is held and adopted into the job.
test('a job holds a process only at the start it was linked at', options.WIN_CASE, async (t) => {
  const kernel32 = containment.openKernel32() as containment.Kernel32;
  const { job } = await shellWithSleeper(t, kernel32);
  const directory = mkdtempSync(join(tmpdir(), 'gg-hold-'));
  const pidFile = join(directory, 'outside.pid');
  spawn(process.execPath, [childScripts.LONG_LIVED, pidFile], { stdio: 'ignore' }).unref();
  t.after(() => processProbe.endProcessIn(pidFile));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await processProbe.waitFor(() => pidIn(pidFile) > 0, t.signal);
  const entry = { pid: pidIn(pidFile), parentPid: process.pid, exe: 'node.exe' };
  const started = containment.startOf(kernel32, entry.pid) as bigint;
  assert.equal(job.hold(entry, started + 1n), null);
  assert.ok(!job.members().includes(entry.pid), 'not adopted');
  assert.ok(processProbe.alive(entry.pid), 'not ended');
  assert.equal(job.hold(entry, started)?.held, true);
  assert.ok(job.members().includes(entry.pid), 'adopted into the job');
});

// Each way a job's hold meets a pid the watcher linked: gg opens it with the held rights, or it refuses them, as a
// process of another account does, and grants only the limited query. Either way a pid that has ended, or that names a
// process at another start, is not linked; one running at its linked start is, held or named (#531, #583).
const PROCESS_QUERY_LIMITED = 0x1000;
const HOLD_ENTRANCES = { opens: false, 'is refused': true };
for (const [entrance, refuses] of Object.entries(HOLD_ENTRANCES))
  test(
    `a job's hold of a pid gg ${entrance} links it only while it runs at its linked start`,
    options.WIN_CASE,
    async (t) => {
      const refused = new Set<number>();
      const kernel32 = kernel32Doubles.withKernel32({
        OpenProcess: (access, inherit, pid) =>
          refused.has(pid) && access !== PROCESS_QUERY_LIMITED
            ? 0n
            : kernel32Doubles.realKernel32!.OpenProcess(access, inherit, pid),
      });
      const { job } = await shellWithSleeper(t, kernel32);
      const ended = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
      const endedEntry = { pid: ended.pid ?? 0, parentPid: process.pid, exe: 'node.exe' };
      if (refuses) refused.add(endedEntry.pid);
      const endedStart = containment.startOf(kernel32, endedEntry.pid) as bigint;
      ended.kill();
      await once(ended, 'exit');
      const directory = mkdtempSync(join(tmpdir(), 'gg-hold-'));
      const pidFile = join(directory, 'outside.pid');
      spawn(process.execPath, [childScripts.LONG_LIVED, pidFile], { stdio: 'ignore' }).unref();
      t.after(() => processProbe.endProcessIn(pidFile));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      await processProbe.waitFor(() => pidIn(pidFile) > 0, t.signal);
      const entry = { pid: pidIn(pidFile), parentPid: process.pid, exe: 'node.exe' };
      if (refuses) refused.add(entry.pid);
      const started = containment.startOf(kernel32, entry.pid) as bigint;
      const linked = job.hold(entry, started);
      assert.deepEqual(
        {
          ended: job.hold(endedEntry, endedStart),
          anotherStart: job.hold(entry, started - 1n),
          ownStart: linked && { held: linked.held, named: linked.created !== null },
        },
        { ended: null, anotherStart: null, ownStart: { held: !refuses, named: true } },
      );
    },
  );

// Each fate of a job's hold takes its own step on the held process and no other's, by the kernel32 calls it makes: the
// process's state after it cannot tell them apart, since an ended process is no job member either (#532 F7).
const HOLD_STEPS = {
  adopt: ['AssignProcessToJobObject'],
  end: ['TerminateProcess'],
} satisfies Record<NonNullable<Parameters<containment.Job['hold']>[2]>, string[]>;
for (const [fate, steps] of Object.entries(HOLD_STEPS) as [keyof typeof HOLD_STEPS, string[]][])
  test(`a job's hold to ${fate} a process takes only its own step`, options.WIN_CASE, async (t) => {
    const real = kernel32Doubles.realKernel32 as containment.Kernel32;
    const calls: string[] = [];
    const kernel32 = kernel32Doubles.withKernel32({
      AssignProcessToJobObject: (job, handle) => (
        calls.push('AssignProcessToJobObject'),
        real.AssignProcessToJobObject(job, handle)
      ),
      TerminateProcess: (handle, code) => (calls.push('TerminateProcess'), real.TerminateProcess(handle, code)),
    });
    const { job } = await shellWithSleeper(t, kernel32);
    const directory = mkdtempSync(join(tmpdir(), 'gg-hold-'));
    const pidFile = join(directory, 'outside.pid');
    spawn(process.execPath, [childScripts.LONG_LIVED, pidFile], { stdio: 'ignore' }).unref();
    t.after(() => processProbe.endProcessIn(pidFile));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    await processProbe.waitFor(() => pidIn(pidFile) > 0, t.signal);
    const entry = { pid: pidIn(pidFile), parentPid: process.pid, exe: 'node.exe' };
    calls.length = 0;
    assert.equal(job.hold(entry, containment.startOf(kernel32, entry.pid) as bigint, fate)?.held, true);
    assert.deepEqual(calls, steps);
  });

// After a failed none save the watcher holds an escapee to end it, never to adopt it (#532 Q2 A).
test("a job's hold to end a process ends it, unadopted", options.WIN_CASE, async (t) => {
  const real = kernel32Doubles.realKernel32 as containment.Kernel32;
  const assigned: unknown[] = [];
  const kernel32 = kernel32Doubles.withKernel32({
    AssignProcessToJobObject: (job, handle) => (assigned.push(handle), real.AssignProcessToJobObject(job, handle)),
  });
  const { job } = await shellWithSleeper(t, kernel32);
  assigned.length = 0;
  const directory = mkdtempSync(join(tmpdir(), 'gg-hold-'));
  const pidFile = join(directory, 'outside.pid');
  spawn(process.execPath, [childScripts.LONG_LIVED, pidFile], { stdio: 'ignore' }).unref();
  t.after(() => processProbe.endProcessIn(pidFile));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await processProbe.waitFor(() => pidIn(pidFile) > 0, t.signal);
  const entry = { pid: pidIn(pidFile), parentPid: process.pid, exe: 'node.exe' };
  assert.equal(job.hold(entry, containment.startOf(kernel32, entry.pid) as bigint, 'end')?.held, true);
  assert.ok(!job.members().includes(entry.pid), 'not adopted');
  assert.deepEqual(assigned, [], 'never put in a job');
  const gone = AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]);
  await processProbe.waitFor(() => !processProbe.alive(entry.pid), gone).catch(() => {});
  assert.equal(processProbe.alive(entry.pid), false, 'ended');
});

// Every job gg creates, for a Check's shell runner, a launch and the suite launcher, sets kill-on-close alone, so a
// child that asks to break away fails to start (ADR 0030 decision 1). Each entry gives the limit flags of every job it
// set up. The suite launcher's job is never given this test process, as in test/contract/exec/run-suite.test.ts.
test('every job gg creates sets kill-on-close alone, with no breakaway', options.WIN_CASE, async (t) => {
  const real = kernel32Doubles.realKernel32 as containment.Kernel32;
  const flagsOf = async (
    enter: (kernel32: containment.Kernel32) => Promise<unknown>,
    replaced: Parameters<typeof kernel32Doubles.withKernel32>[0] = {},
  ) => {
    const flags: number[] = [];
    const recorded = kernel32Doubles.withKernel32({
      SetInformationJobObject: (...call) => {
        flags.push((call[2] as Buffer).readUInt32LE(16)); // the limit flags, at byte 16 of the extended limits
        return real.SetInformationJobObject(...call);
      },
      ...replaced,
    });
    await enter(recorded);
    return flags;
  };
  let stageJob = 0n;
  t.after(() => real.CloseHandle(stageJob));
  const killOnJobClose = 0x2000;
  assert.deepEqual(
    {
      "a Check's shell runner": await flagsOf((kernel32) =>
        exec
          .createExec({ kernel32 })
          .runShell(childScripts.nodeCommand(t, childScripts.PRINTS_LINE, 'ran'), { timeoutMs: 60_000 }),
      ),
      'a launch': await flagsOf((kernel32) =>
        exec.createExec({ kernel32 }).launch({ command: process.execPath, args: ['-e', ''], wallMs: 60_000 }),
      ),
      'the suite launcher': await flagsOf((kernel32) => runSuite.holdStage(kernel32), {
        CreateJobObjectW: (...args) => (stageJob = real.CreateJobObjectW(...args)),
        AssignProcessToJobObject: () => 1,
      }),
    },
    {
      "a Check's shell runner": [killOnJobClose],
      'a launch': [killOnJobClose],
      'the suite launcher': [killOnJobClose],
    },
  );
});

test('a job says a process is outside it only at its linked start', options.WIN_CASE, async (t) => {
  const kernel32 = containment.openKernel32() as containment.Kernel32;
  const { job, held } = await shellWithSleeper(t, kernel32);
  const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  t.after(() => outsider.kill());
  const pid = outsider.pid ?? 0;
  const started = containment.startOf(kernel32, pid) as bigint;
  assert.equal(job.outside(pid, started), true);
  assert.equal(job.outside(pid, started + 1n), false);
  const member = held[1]!;
  assert.equal(job.outside(member, containment.startOf(kernel32, member) as bigint), false);
});

// Each read a job's outside makes of the process it opened, failed in turn, as its read of whether the process is in
// the job (IsProcessInJob) may fail: the process counts outside, member or not, as the hold's adoption counts it when
// that read fails, so an escapee a read fails on is still held, adopted and reported (#588 Q2 A). The handle's open is
// not a read of it: a process gone since counts inside, and one gg can no longer open throws (#588 D2 A).
test(
  "a job counts a process outside it when a read of it fails, as its hold's adoption does",
  options.WIN_CASE,
  async (t) => {
    const { kernel32, calls } = kernel32Doubles.recordedCalls();
    const { job, held } = await shellWithSleeper(t, kernel32);
    const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
    t.after(() => outsider.kill());
    const [member, pid] = [held[1]!, outsider.pid ?? 0];
    const [memberStart, started] = [member, pid].map((each) => containment.startOf(kernel32, each) as bigint);
    calls.on = true;
    job.outside(pid, started!);
    const reads = calls.names.filter((name) => !['OpenProcess', 'NtOpenProcess', 'CloseHandle'].includes(name));
    assert.ok(reads.includes('IsProcessInJob'), `outside's reads: ${reads}`);
    const counted = reads.map((failing) => {
      calls.failing = failing;
      return { failing, member: job.outside(member, memberStart!), outsider: job.outside(pid, started!) };
    });
    assert.deepEqual(
      counted,
      reads.map((failing) => ({ failing, member: true, outsider: true })),
    );
    calls.failing = 'IsProcessInJob';
    const entry = { pid, parentPid: process.pid, exe: 'node.exe' };
    assert.equal(job.hold(entry, started!)?.held, true);
    calls.on = false;
    assert.ok(job.members().includes(pid), 'adopted into the job');
  },
);

// Windows keeps a failed call's error with the thread, and Node runs on that thread before gg can read it, where a
// garbage collection can leave it 0 (#638). Each case below reads with that error overwritten, or left as another
// call's, and the answer must come from the call itself.
const { realKernel32, STATUS_UNSUCCESSFUL, withKernel32 } = kernel32Doubles;
const STATUS_ACCESS_DENIED = 0xc000_0022 | 0;
const NO_PROCESS = 0xffff_fffc; // a pid no process has
const overwritten = { GetLastError: () => 0 };
// Every open refused, with its status, and the thread's error left at error.
const refusedOpens = (status: number, error: number) =>
  withKernel32({ OpenProcess: () => 0n, NtOpenProcess: () => status, GetLastError: () => error });
// What a read answers, or the message it throws.
const answerOf = <T>(read: () => T) => {
  try {
    return read();
  } catch (err) {
    return `throws ${(err as Error).message}`;
  }
};

test("the process list is given whole when the thread's error is overwritten", options.WIN_CASE, () => {
  const listed = answerOf(() => containment.processes(withKernel32(overwritten)));
  assert.ok(Array.isArray(listed), `the list: ${listed}`);
  const own = { pid: process.pid, parentPid: process.ppid, exe: basename(process.execPath) };
  assert.deepEqual(
    listed.find(({ pid }) => pid === process.pid),
    { ...own, started: containment.startOf(realKernel32!, process.pid) },
  );
});

test("a process gone or closed to gg is told when the thread's error is overwritten", options.WIN_CASE, () => {
  assert.deepEqual(
    {
      gone: answerOf(() => containment.startOf(withKernel32(overwritten), NO_PROCESS)),
      closed: answerOf(() => containment.startOf(refusedOpens(STATUS_ACCESS_DENIED, 0), process.pid)),
    },
    { gone: null, closed: 'closed' },
  );
});

// A process that ended, or closed to gg, after its start was read (#588 D2 A).
test(
  "a job tells a process gone since from one closed to gg when the thread's error is overwritten",
  options.WIN_CASE,
  async (t) => {
    let refuses = false;
    const kernel32 = withKernel32({
      ...overwritten,
      OpenProcess: (...open) => (refuses ? 0n : realKernel32!.OpenProcess(...open)),
      NtOpenProcess: (...open) => (refuses ? STATUS_ACCESS_DENIED : realKernel32!.NtOpenProcess(...open)),
    });
    const { job } = await shellWithSleeper(t, kernel32);
    const gone = answerOf(() => job.outside(NO_PROCESS, 1n));
    refuses = true;
    const closed = String(answerOf(() => job.outside(process.pid, 1n)));
    assert.equal(gone, false);
    assert.match(closed, /closed to gg since its start was read/);
  },
);

// The job's first list is given room for one pid, so Windows itself refuses it and fills its header.
test(
  "a job that outgrew its list is listed whole when the thread's error is overwritten",
  options.WIN_CASE,
  async (t) => {
    const real = realKernel32!;
    const [firstRoom, onePid] = [8 + 8 * 64, 8 + 8];
    let outgrown = false;
    const kernel32 = withKernel32({
      QueryInformationJobObject: (...[handle, kind, list, length, returned]) =>
        real.QueryInformationJobObject(handle, kind, list, outgrown && length <= firstRoom ? onePid : length, returned),
      GetLastError: () => (outgrown ? 0 : real.GetLastError()),
    });
    const { job, held } = await shellWithSleeper(t, kernel32);
    outgrown = true;
    const listed = answerOf(() => job.members());
    outgrown = false;
    assert.ok(Array.isArray(listed), `the members: ${listed}`);
    assert.deepEqual(listed.filter((pid) => held.includes(pid)).sort(ascending), held);
  },
);

// The other way round: an error another call left there explains no failure of this one (#588 D2 A).
test("an open that fails for no reason gg knows throws, whatever the thread's error says", options.WIN_CASE, () => {
  const started = (error: number) =>
    String(answerOf(() => containment.startOf(refusedOpens(STATUS_UNSUCCESSFUL, error), process.pid)));
  const failed = new RegExp(`^throws .*pid ${process.pid}\\b.*0xc0000001`);
  assert.match(started(5), failed); // ERROR_ACCESS_DENIED, which would read as closed
  assert.match(started(87), failed); // ERROR_INVALID_PARAMETER, which would read as gone
});

test(
  "a job whose list cannot be read throws at once, though the thread's error says the job outgrew it",
  options.WIN_CASE,
  async (t) => {
    let [fails, reads] = [false, 0];
    const kernel32 = withKernel32({
      QueryInformationJobObject: (...query) =>
        fails ? (reads++, 0) : realKernel32!.QueryInformationJobObject(...query),
      GetLastError: () => (fails ? 234 : realKernel32!.GetLastError()), // ERROR_MORE_DATA
    });
    const { job } = await shellWithSleeper(t, kernel32);
    fails = true;
    const listed = String(answerOf(() => job.members()));
    fails = false;
    assert.match(listed, /^throws QueryInformationJobObject/);
    assert.equal(reads, 1);
  },
);

// The listing with no job needs the command's own start. An open's status sets no thread error, so the message gives
// what the open told.
test('a listing says whether a command whose start it cannot read is gone or closed to gg', options.WIN_CASE, () => {
  const closed = refusedOpens(STATUS_ACCESS_DENIED, 5);
  assert.throws(() => containment.linkedDescendants(realKernel32!, NO_PROCESS), /command pid \d+\b.*\bgone\b/);
  assert.throws(() => containment.linkedDescendants(closed, process.pid), /command pid \d+\b.*\bclosed to gg\b/);
});
