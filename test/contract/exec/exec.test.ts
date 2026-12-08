// lib/exec.ts's contract on every platform: run, and runShell with the commands that finish or time out on their own.
// The descendants a timeout kills are in exec.timeout.test.ts, and the Windows job object in exec.job.test.ts.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as checks from '../../../lib/checks.ts';
import * as commandCleanup from '../../../lib/command-cleanup.ts';
import * as containment from '../../../lib/containment.ts';
import * as exec from '../../../lib/exec.ts';
import * as render from '../../../lib/render.ts';
import * as caseEnv from '../../support/case-env.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as kernel32Doubles from '../../support/kernel32-doubles.ts';
import * as manualTimers from '../../support/manual-timers.ts';
import * as processProbe from '../../support/process-probe.ts';
import * as options from '../../support/shell-case-options.ts';
import * as timedOutShell from '../../support/timed-out-shell.ts';

const scratch = mkdtempSync(join(tmpdir(), 'gg-exec-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));
const { nodeCommand } = childScripts;
const { noClock, shellOptions } = timedOutShell;

test('run: child that exits early while 5 MB of stdin is written resolves/rejects with its exit code', async () => {
  const input = 'x'.repeat(5 * 1024 * 1024);
  const args = ['-e', 'process.exit(3)'];
  const result = await exec.run(process.execPath, args, { input, allowFail: true });
  assert.equal(result.code, 3);
  await assert.rejects(exec.run(process.execPath, args, { input }), (err: exec.CommandError) => err.code === 3);
});

test('run and runShell read a multi-byte character split across chunks exactly', async (t) => {
  assert.equal(
    (await exec.run(process.execPath, [childScripts.SPLIT_CHARACTER, '200'], { timeoutMs: 60_000 })).stdout.trim(),
    '€',
  );
  assert.equal(
    (await exec.runShell(nodeCommand(t, childScripts.SPLIT_CHARACTER, '200'), { timeoutMs: 60_000 })).output.trim(),
    '€',
  );
});

// Not timed out is the promptness check: a command left waiting on stdin would run until the case timeout. A
// wall-clock bound here measured the Windows job helper's cold start (8 to 15 s early in a loaded suite), so it was
// dropped, with the owner's approval, from this ported case.
test('runShell: a command waiting for stdin EOF returns promptly', async (t) => {
  const result = await exec.runShell(
    nodeCommand(t, childScripts.STDIN_EOF, 'eof'),
    shellOptions({ timeoutMs: 20000, signal: noClock(t) }),
  );
  assert.equal(result.timedOut, undefined, result.output);
  assert.match(result.output, /eof/);
});

test('runShell with a timeout still returns the exit code and output of a command that finishes', async (t) => {
  const result = await exec.runShell(
    nodeCommand(t, childScripts.PRINTS_LINE, 'hi', '7'),
    shellOptions({ timeoutMs: 20000, signal: noClock(t) }),
  );
  assert.equal(result.code, 7);
  assert.match(result.output, /hi/);
  assert.equal(result.timedOut, undefined, result.output);
  assert.doesNotMatch(result.output, /GGJOB/);
  assert.equal(result.leftovers, undefined, 'a clean command must not report leftovers (e.g. its console host)');
});

// cmd.exe itself exits with 1 for a command it cannot find, as a failing test does (#659).
test('runShell: a command that does not exist exits with 127', async () => {
  const result = await exec.runShell('gg-no-such-command --flag', { timeoutMs: 60_000 });
  assert.equal(result.code, 127, result.output);
});

test('runShell: a command that does not exist exits with 127 when its containment is unavailable', async () => {
  const result = await exec.createExec({ kernel32: null }).runShell('gg-no-such-command', { timeoutMs: 60_000 });
  assert.equal(result.code, 127, result.output);
});

test('runShell: a missing command after one that ran exits with 127', async (t) => {
  const line = `${nodeCommand(t, childScripts.PRINTS_LINE, 'ran')} && gg-no-such-command`;
  const result = await exec.runShell(line, { timeoutMs: 60_000 });
  assert.match(result.output, /ran/);
  assert.equal(result.code, 127, result.output);
});

test('the Red Check of a command that does not exist says the runner could not start', async () => {
  const red = checks.redCheck(await exec.runShell('gg-no-such-command', { timeoutMs: 60_000 }), ['adds two numbers']);
  assert.match(red.reason ?? '', /The test runner could not start/);
  assert.equal(red.failure, undefined, 'no failure an agent can fix');
});

// Telling a missing command apart must change no other exit code, and a failing command must never come back as 0
// (#659 Q1 A).
const exits = (t: TestContext, code: number) => nodeCommand(t, childScripts.PRINTS_LINE, 'ran', String(code));
const EXIT_CODES: [string, (t: TestContext) => string, number][] = [
  ['a program that exits with 1', (t) => exits(t, 1), 1],
  ['a program that exits with -1', (t) => exits(t, -1), 4294967295],
  ['a program that exits with 9010', (t) => exits(t, 9010), 9010],
  ['a failing program before &&', (t) => `${exits(t, 3)} && echo next`, 3],
  ['a failing program before a passing echo', (t) => `${exits(t, 3)} & echo next`, 0],
  ['a missing command with a fallback that runs', (t) => `gg-no-such-command || ${exits(t, 0)}`, 0],
  ['a built-in that fails', () => 'type gg-no-such-file', 1],
  ['exit /b with a code', () => 'exit /b 5', 5],
];
for (const [command, lineOf, code] of EXIT_CODES) {
  test(`runShell: on Windows, ${command} gives exit code ${code}`, options.WIN_CASE, async (t) => {
    const result = await exec.runShell(lineOf(t), { timeoutMs: 60_000 });
    assert.equal(result.code, code, result.output);
  });
}

// cmd.exe fails these but leaves its error level at 0, so a shell that exits with its error level would pass them.
const FAILS_AT_LEVEL_0: [string, (t: TestContext) => string][] = [
  ['rd of a missing directory', () => 'rd gg-no-such-directory'],
  ['a program whose input file is missing', (t) => `${exits(t, 0)} < gg-no-such-file`],
];
for (const [command, lineOf] of FAILS_AT_LEVEL_0) {
  test(`runShell: on Windows, ${command} fails, and not as a missing command`, options.WIN_CASE, async (t) => {
    const result = await exec.runShell(lineOf(t), { timeoutMs: 60_000 });
    assert.ok(result.code !== null, result.output);
    assert.notEqual(result.code, 0, result.output);
    assert.notEqual(result.code, 127, result.output);
  });
}

// The budget is the case timeout: the command never ends on its own, so a runShell that waited for it could not pass.
test('runShell: a command outliving timeoutMs returns within budget, flagged as timed out', async (t) => {
  const result = await exec.runShell(nodeCommand(t, childScripts.LONG_LIVED, join(scratch, 'sleep.pid')), {
    timeoutMs: 500,
  });
  assert.equal(result.timedOut, true);
});

test('a timeout note names gg', async (t) => {
  const result = await exec.runShell(nodeCommand(t, childScripts.LONG_LIVED, join(scratch, 'sleep-note.pid')), {
    timeoutMs: 500,
  });
  assert.match(result.output, /\n\[gg: timed out after 500 ms\]/);
  assert.doesNotMatch(result.output, /\[ff:/);
});

test('runShell: a timed-out command returns code null and the output it printed before the timeout', async (t) => {
  const printed = join(scratch, 'sentinel.printed');
  const { result } = await timedOutShell.timeOutWhen(
    nodeCommand(t, childScripts.LONG_LIVED, printed, 'SENTINEL-BEFORE-HANG'),
    { timeoutMs: 4000 },
    () => existsSync(printed),
    t,
  );
  assert.equal(result.code, null);
  assert.equal(result.timedOut, true);
  assert.match(result.output, /SENTINEL-BEFORE-HANG/);
});

// process.kill(0, 0) signals the caller's own group, so a pid never written would read as a running process.
test('checking a process whose pid was never written fails the case', () => {
  assert.throws(() => processProbe.alive(0), /no process to check: the pid is 0/);
  assert.throws(() => processProbe.alive(NaN), /no process to check: the pid is NaN/);
});

// A pid read after its process ended can name another process by then: Windows gives a freed pid out again (#332).
// That process started after the one it replaced ended, so after its pid file was written and after its start.
function runningProcess(t: TestContext) {
  const running = spawn(process.execPath, ['-e', 'process.stdin.on("end", () => process.exit(7)).resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  t.after(() => running.kill());
  const exited = new Promise((resolve) => running.on('exit', (code) => resolve(code)));
  return { pid: running.pid as number, ranToItsEnd: () => (running.stdin.end(), exited) };
}

// The start a cleanup reports for the process under pid, read as lib reads it: the creation time on Windows, and
// elsewhere lstart from the process listing lib takes.
function cleanupStartOf(pid: number) {
  if (process.platform === 'win32') return containment.describe(kernel32Doubles.realKernel32, pid).created;
  const listing = spawnSync('ps', ['-e', '-o', 'pid=,ppid=,lstart=,pgid=,args='], {
    encoding: 'utf8',
    env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
  });
  const { processes } = commandCleanup.parseListing({
    code: listing.status,
    stdout: listing.stdout,
    stderr: listing.stderr,
  });
  return processes.find((processRow) => processRow[0] === pid)?.[2] ?? null;
}

// Every way a case records a pid's process: as the process now running under it, and as one that ran there before.
const RECORDINGS: Record<string, { itsOwn?: (pid: number) => void; anEarlier?: (pid: number) => void }> = {
  'its pid file': {
    itsOwn: (pid) => processProbe.pidIn(writtenPidFile(pid, new Date())),
    anEarlier: (pid) => processProbe.pidIn(writtenPidFile(pid, new Date(Date.now() - 60_000))),
  },
  'the start its cleanup reported': {
    itsOwn: (pid) => processProbe.remember(pid, cleanupStartOf(pid)),
    anEarlier: (pid) => processProbe.remember(pid, aSecondEarlier(cleanupStartOf(pid))),
  },
  'remember while it runs': { itsOwn: (pid) => processProbe.remember(pid) },
  'a cleanup that reported no start': { anEarlier: (pid) => processProbe.remember(pid, null) },
};

// A reported start one second before start, in its format: an ISO time, or ps lstart in UTC with lib's single spaces.
function aSecondEarlier(start: string | null) {
  assert.ok(start, 'the process has a start to report');
  const iso = /^\d{4}-/.test(start);
  const earlier = new Date(Date.parse(iso ? start : `${start} UTC`) - 1000);
  if (iso) return earlier.toISOString();
  const [weekday, day, month, year] = earlier.toUTCString().replace(',', '').split(' '); // Thu 12 Nov 2026
  return `${weekday} ${month} ${Number(day)} ${earlier.toISOString().slice(11, 19)} ${year}`;
}

function writtenPidFile(pid: number, written: Date) {
  const pidFile = join(scratch, `recorded-${pid}-${written.getTime()}.pid`);
  writeFileSync(pidFile, String(pid));
  utimesSync(pidFile, written, written);
  return pidFile;
}

for (const [recording, { itsOwn, anEarlier }] of Object.entries(RECORDINGS)) {
  if (itsOwn)
    test(`a process recorded by ${recording} reads as running until it ends`, async (t) => {
      const running = runningProcess(t);
      itsOwn(running.pid);
      assert.equal(processProbe.alive(running.pid), true, 'it runs');
      assert.equal(await running.ranToItsEnd(), 7);
      await processProbe.waitFor(() => !processProbe.alive(running.pid), t.signal); // read as running when it ended
    });
  if (anEarlier)
    test(`a later process under a pid recorded by ${recording} reads as not running, and is never ended`, async (t) => {
      const later = runningProcess(t);
      anEarlier(later.pid);
      assert.equal(processProbe.alive(later.pid), false, 'the pid names a later process');
      processProbe.endProcess(later.pid);
      assert.equal(await later.ranToItsEnd(), 7, 'the later process ran on to its own end');
    });
}

// A zombie answers a signal but runs nothing: its parent, which never reaps it, is a sleep the shell became. The child
// ends only once the shell has become that sleep, so no shell is left to reap it.
test(
  'a zombie reads as not running, however it was recorded',
  { skip: process.platform === 'win32' && 'a Windows process leaves no zombie' },
  async (t) => {
    const pidFile = join(scratch, 'zombie.pid');
    const child = `sh -c 'until [ "$(cat /proc/$PPID/comm)" = sleep ]; do sleep 0.01; done' &`;
    const parent = spawn('sh', ['-c', `${child} echo $! > "$GG_TEST_ZOMBIE_PID"; exec sleep 60`], {
      stdio: 'ignore',
      env: { ...process.env, GG_TEST_ZOMBIE_PID: pidFile },
    });
    t.after(() => parent.kill());
    await processProbe.waitFor(() => processProbe.pidIn(pidFile) > 0, t.signal);
    const zombie = processProbe.pidIn(pidFile);
    await processProbe.waitFor(() => readFileSync(`/proc/${zombie}/stat`, 'utf8').includes(') Z '), t.signal);
    assert.equal(processProbe.alive(zombie), false, 'by its pid file');
    processProbe.remember(zombie, cleanupStartOf(zombie));
    assert.equal(processProbe.alive(zombie), false, 'by the start its cleanup reported');
  },
);

// Not every script names its pid file among its arguments: a shell script reads it from a variable.
test('a process whose pid file is not among its arguments reads as running until it ends', async (t) => {
  const pidFile = join(scratch, 'named-by-a-variable.pid');
  const writer = spawn(
    process.execPath,
    [
      '-e',
      'require("fs").writeFileSync(process.env.GG_TEST_PID_FILE, String(process.pid)); setInterval(() => {}, 1000)',
    ],
    { stdio: 'ignore', env: { ...process.env, GG_TEST_PID_FILE: pidFile } },
  );
  t.after(() => writer.kill());
  const exited = new Promise((resolve) => writer.on('exit', resolve));
  await processProbe.waitFor(() => processProbe.pidIn(pidFile) > 0, t.signal);
  assert.equal(processProbe.alive(processProbe.pidIn(pidFile)), true, 'it runs');
  processProbe.endProcessIn(pidFile);
  await exited;
  assert.equal(processProbe.alive(processProbe.pidIn(pidFile)), false, 'it ended');
});

test('checking or ending a pid whose process was never recorded fails the case', (t) => {
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  t.after(() => other.kill());
  const pid = other.pid as number;
  assert.throws(() => processProbe.alive(pid), new RegExp(`no process recorded for pid ${pid}`));
  assert.throws(() => processProbe.endProcess(pid), new RegExp(`no process recorded for pid ${pid}`));
});

test("a case's environment variables are restored after the case even when it fails", async (t) => {
  caseEnv.caseEnv(t, { GG_TEST_ENV_PROBE: 'before' });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // The inner case is cancelled while its body still runs, as a timeout ends a hung runShell case.
  const cancel = new AbortController();
  await t.test('a case that is cancelled', { signal: cancel.signal, todo: 'cancelled on purpose' }, (inner) => {
    caseEnv.caseEnv(inner, { GG_TEST_ENV_PROBE: 'during' });
    cancel.abort();
    return held;
  });
  const after = process.env.GG_TEST_ENV_PROBE;
  release();
  assert.equal(after, 'before', 'the variable holds its value from before the case');
});

const POSIX_ONLY = { skip: process.platform === 'win32' && 'Windows ends them through its job: see exec.job' };

test(
  'runShell with a timeout kills and names the background processes of a command that finished on its own',
  POSIX_ONLY,
  async (t) => {
    const pidFile = join(scratch, 'leftover.pid');
    t.after(() => processProbe.endProcessIn(pidFile));
    const result = await exec.runShell(
      nodeCommand(t, childScripts.BACKGROUND_STARTER, 'ignore', '0', pidFile, childScripts.LONG_LIVED),
      shellOptions({ timeoutMs: 20000, signal: noClock(t) }),
    );
    assert.equal(result.code, 0);
    const pid = processProbe.pidIn(pidFile);
    assert.ok(result.leftovers?.includes(pid), JSON.stringify(result.leftovers));
    assert.match(result.output, new RegExp(`left running: pid ${pid}`));
    assert.match(result.output, /long-lived/);
    assert.equal(processProbe.alive(pid), false, 'the background process is gone');
    assert.equal(result.cleanup.confirmed, true, JSON.stringify(result.cleanup));
    assert.equal(result.cleanup.containment.kind, 'group');
  },
);

// A child that starts its own session leaves the process group, and the watcher may never see it: the accepted residual
// risk (L6). Whether it is still running depends on what the watcher saw, so this case says only that the call answers.
test(
  'runShell: a detached child is the accepted residual risk: the call answers and reports a confirmed cleanup',
  POSIX_ONLY,
  async (t) => {
    const pidFile = join(scratch, 'detached.pid');
    t.after(() => processProbe.endProcessIn(pidFile));
    const result = await exec.runShell(
      nodeCommand(t, childScripts.DETACHED_CHILD, 'ignore', pidFile),
      shellOptions({ timeoutMs: 20000, signal: noClock(t) }),
    );
    assert.equal(result.code, 0);
    assert.equal(result.cleanup.confirmed, true);
  },
);

// The listing that names what a command left sits in front of every Check, so one that stalls must not hold them.
test(
  'runShell: a listing that stalls after a command finished is cut short, and cleanup says it is unconfirmed',
  POSIX_ONLY,
  async (t) => {
    const pidFile = join(scratch, 'stalled-listing.pid');
    t.after(() => processProbe.endProcessIn(pidFile));
    const result = await exec.runShell(
      nodeCommand(t, childScripts.BACKGROUND_STARTER, 'ignore', '0', pidFile, childScripts.LONG_LIVED),
      shellOptions({
        timeoutMs: 20000,
        signal: noClock(t),
        leftoverListingWaitMs: 200,
        snapshotCommand: [process.execPath, [childScripts.LONG_LIVED, join(scratch, 'stalled-listing-ps.pid')]],
      }),
    );
    assert.equal(result.code, 0);
    assert.equal(result.cleanup.confirmed, false);
    assert.match(result.cleanup.reason ?? '', /process snapshot failed/);
    assert.equal(processProbe.alive(processProbe.pidIn(pidFile)), false, 'the group was killed all the same');
  },
);

// With no leftover alive every writer is gone, so the pipes close once read to their end (#245's shortcut, gone here).
test('runShell answers with the line a background process printed before it was killed', async (t) => {
  const pidFile = join(scratch, 'late-line.pid');
  t.after(() => processProbe.endProcessIn(pidFile));
  const result = await exec.runShell(
    nodeCommand(t, childScripts.BACKGROUND_STARTER, 'inherit', '0', pidFile, childScripts.LONG_LIVED, 'A-LATE-LINE'),
    shellOptions({ timeoutMs: 20000, signal: noClock(t) }),
  );
  assert.equal(result.code, 0);
  assert.match(result.output, /A-LATE-LINE/);
});

test('a command that leaves nothing behind reports a confirmed cleanup', async (t) => {
  const result = await exec.runShell(nodeCommand(t, childScripts.PRINTS_LINE, 'ran'), { timeoutMs: 60_000 });
  assert.equal(result.cleanup.confirmed, true, JSON.stringify(result.cleanup));
  assert.deepEqual(result.cleanup.survivors, []);
  assert.equal(result.cleanup.reason, null);
  assert.equal(result.leftovers, undefined);
});

test('the result names the containment it used', async (t) => {
  // built before each run, so a run after the case's timeout stops at nodeCommand's abort check
  const command = () => nodeCommand(t, childScripts.PRINTS_LINE, 'ran');
  const win = process.platform === 'win32';
  const contained: exec.ShellResult & { containmentError?: string } = await exec.runShell(command(), {
    timeoutMs: 60_000,
  });
  assert.equal(contained.containment, win ? 'job' : 'none', contained.output);
  assert.equal(contained.containmentError, undefined);
  for (const kernel32 of [null, kernel32Doubles.noJob()]) {
    const result = await exec.createExec({ kernel32 }).runShell(command(), { timeoutMs: 60_000 });
    assert.equal(result.code, 0, result.output);
    assert.equal(result.containment, 'none');
    // a Windows call that runs uncontained says so whether or not it times out
    if (win) assert.match(result.containmentError ?? '', /orphaned descendants are not contained/);
  }
});

// The case moves runShell's clock itself, and never past the timeout: a clock that waited for an abort the signal had
// already given would never fire.
test('runShell: a signal aborted before the call starts the timeout clock at the call', async (t) => {
  const pidFile = join(scratch, 'aborted-early.pid');
  t.after(() => processProbe.endProcessIn(pidFile));
  const timers = manualTimers.manualTimers();
  const running = exec.runShell(
    nodeCommand(t, childScripts.LONG_LIVED, pidFile),
    shellOptions({ timeoutMs: 7000, signal: AbortSignal.abort(), timers }),
  );
  timers.tick(7000);
  const result = await running;
  assert.equal(result.timedOut, true);
  assert.equal(timers.fired(), 1);
});

test('run: failure message keeps the child stderr when the argument list is several KB', async () => {
  const args = ['-e', 'console.error("BOOM" + "-STDERR"); process.exit(2)', ...Array(1000).fill('argument')];
  await assert.rejects(exec.run(process.execPath, args), (err: Error) => err.message.includes('BOOM-STDERR'));
});

test('run keeps complete error text and summarizes oversized argument tokens', async () => {
  const diagnostic = 'x'.repeat(3990) + '/private/worktree/secret-file';
  const argument = 'y'.repeat(290) + '/private/worktree/argument';
  await assert.rejects(
    exec.run(process.execPath, ['-e', 'process.stderr.write(process.argv[1]); process.exit(2)', diagnostic, argument]),
    (err: Error) =>
      err.message.includes(diagnostic) &&
      err.message.includes(`<${argument.length} chars>`) &&
      !err.message.includes(argument),
  );
});

test('a long commit message does not displace a failing hook reason from the fenced error', async () => {
  const repo = join(scratch, 'hook-repo');
  await exec.run('git', ['init', '-q', repo]);
  writeFileSync(
    join(repo, '.git', 'hooks', 'pre-commit'),
    '#!/bin/sh\necho "Hook rejected: run lint first" >&2\nexit 1\n',
    { mode: 0o755 },
  );
  const message = 'feat: Ticket\n\n' + 'Summary detail.\n'.repeat(230);
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=.git/hooks'];
  await assert.rejects(
    exec.run('git', [...identity, 'commit', '--allow-empty', '-q', '-m', message], { cwd: repo }),
    (err: exec.CommandError) => {
      assert.ok(err.stderr.includes('Hook rejected: run lint first'), 'the hook ran');
      assert.ok(render.fence(err.message).includes('Hook rejected: run lint first'));
      return true;
    },
  );
});

// A shell would split the argument at & and |.
test('run never spawns through a shell', async () => {
  const result = await exec.run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a&b|c']);
  assert.equal(result.stdout, 'a&b|c');
});

// L14: a process group is the containment a later Run checks, however its leader ended.
test("a survivor's child that outlives it keeps the hold", options.POSIX_CASE, async (t) => {
  const pidFile = join(scratch, 'survivor-child.pid');
  const script = 'sleep 300 & echo $! > "$1"; wait';
  const group = spawn('sh', ['-c', script, 'sh', pidFile], { detached: true, stdio: 'ignore' });
  const pgid = group.pid as number;
  t.after(() => {
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {}
  });
  const exited = new Promise((settled) => group.on('exit', settled));
  // The leader is killed only once its child exists: killed sooner, it leaves an empty group.
  await processProbe.waitFor(() => existsSync(pidFile), t.signal);
  process.kill(pgid, 'SIGKILL');
  await exited;
  assert.equal(exec.cleanupConfirmed({ kind: 'group', pgid }), false, 'its children are still in the group');
  process.kill(-pgid, 'SIGKILL');
  await processProbe.waitFor(() => exec.cleanupConfirmed({ kind: 'group', pgid }), t.signal);
});

// ADR 0030 decision 5 (#533): the containment probe starts its argv as launch does, behind the gate in a new job, and
// asks at the first line that is a pid alone whether that pid is in the job. A child the argv starts is.
test(
  "childInJob: a child the argv starts is in the argv's job at the line naming its pid",
  options.WIN_CASE,
  async () => {
    const child = 'console.log(process.pid); setTimeout(() => {}, 1500)';
    const spawnChild = `spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' })`;
    const script = `require('node:child_process').${spawnChild}`;
    const seen = await exec.createExec().childInJob({ command: process.execPath, args: ['-e', script] });
    assert.equal(seen.failure, null);
    assert.equal(typeof seen.pid, 'number', JSON.stringify(seen));
    assert.notEqual(seen.pid, process.pid);
    assert.equal(seen.inJob, true, JSON.stringify(seen));
  },
);

// A process outside the job, as Windows starts a packaged app's, stands in here as this test's own process.
test("childInJob: a pid outside the argv's job reads as outside it", options.WIN_CASE, async () => {
  const seen = await exec
    .createExec()
    .childInJob({ command: process.execPath, args: ['-e', `console.log(${process.pid})`] });
  assert.deepEqual(seen, { lines: [String(process.pid)], pid: process.pid, inJob: false, failure: null });
});

test('childInJob: an argv that ends printing no pid says so, with what it printed', options.WIN_CASE, async () => {
  const seen = await exec.createExec().childInJob({ command: process.execPath, args: ['-e', "console.log('no pid')"] });
  assert.deepEqual(
    { ...seen, failure: typeof seen.failure },
    { lines: ['no pid'], pid: null, inJob: null, failure: 'string' },
  );
});

// A Harness never rejects for an expected failure (docs/interfaces/harness.md), so a refused cleanup is the probe's
// failure.
test(
  'childInJob: a job that refuses termination gives a failure naming it, not a rejection',
  options.WIN_CASE,
  async () => {
    const seen = await exec
      .createExec({ kernel32: kernel32Doubles.withKernel32({ TerminateJobObject: () => 0 }) })
      .childInJob({ command: process.execPath, args: ['-e', 'console.log(process.pid)'] });
    assert.equal(seen.pid, null, JSON.stringify(seen));
    assert.equal(seen.inJob, null);
    assert.match(seen.failure ?? '', /TerminateJobObject/);
  },
);
