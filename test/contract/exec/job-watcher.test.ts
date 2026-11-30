// lib/job-watcher.ts's last poll on Windows, over a stand-in job whose one member is this test process: two processes
// it starts are outside the job, one that gg opens and one closed to gg, as a process of another account is. The real
// kernel32 lists them; a copy closes the one and counts the snapshots gg's thread takes, so a case can fail one.
import { spawn } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as containment from '../../../lib/containment.ts';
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

// A job whose one member is this process, which holds what the watcher asks it to and records it held.
const standIn = (): containment.Job => ({
  members: () => [process.pid],
  leftovers: () => [],
  terminate: () => {},
  emptied: async () => {},
  hold: ({ pid, parentPid }, started) => ({ pid, created: null, commandLine: null, parentPid, started, held: true }),
  exited: () => false,
  endHeld: async () => {},
  close: () => {},
});

// The last poll with an opened and a closed process outside the job, gg's thread's snapshots counted from its first:
// closed(snapshots) says whether the closed one refuses gg, and failsFrom the snapshot whose process query fails.
async function lastPoll(t: TestContext, closed: (snapshots: number) => boolean, failsFrom = Infinity) {
  const [opened, closedPid] = [await outside(t, 'opened'), await outside(t, 'closed')];
  const real = kernel32Doubles.realKernel32!;
  let [snapshots, denied] = [0, false];
  const kernel32 = kernel32Doubles.withKernel32({
    CreateToolhelp32Snapshot: (...args) => (snapshots++, real.CreateToolhelp32Snapshot(...args)),
    NtQuerySystemInformation: (...args) =>
      snapshots >= failsFrom ? STATUS_UNSUCCESSFUL : real.NtQuerySystemInformation(...args),
    OpenProcess: (access, inherit, pid) => {
      denied = pid === closedPid && closed(snapshots);
      return denied ? 0n : real.OpenProcess(access, inherit, pid);
    },
    GetLastError: () => (denied ? ERROR_ACCESS_DENIED : real.GetLastError()),
  });
  const watcher = jobWatcher.watch(standIn(), kernel32, 3_600_000);
  watcher.poll();
  await watcher.stop();
  const linkedAs = (pid: number) => {
    const linked = watcher.linked.get(pid);
    return linked && { held: linked.held, created: linked.created, commandLine: linked.commandLine };
  };
  return { opened: linkedAs(opened), closed: linkedAs(closedPid) };
}

const HELD = { held: true, created: null, commandLine: null };
const NAMED = { held: false, created: null, commandLine: null };

// The fresh read that confirms a closed process at its listed start fails: the opened process found in the same poll is
// held all the same, and the closed one is named, so cleanup stays unconfirmed (ADR 0030 decisions 3 and 4, #583).
test(
  'the last poll holds what it found and names a closed process when its fresh read fails',
  options.WIN_CASE,
  async (t) => {
    assert.deepEqual(await lastPoll(t, () => true, 2), { opened: HELD, closed: NAMED });
  },
);

// A closed process is named from what the poll listed, never read again by its pid, which may name another process by
// then: here its pid opens once the fresh read has run, as a newcomer gg may open would (#583).
test('the last poll names a closed process without opening its pid again', options.WIN_CASE, async (t) => {
  assert.deepEqual(await lastPoll(t, (snapshots) => snapshots < 2), { opened: HELD, closed: NAMED });
});
