// The golden Execution whose red agent calls are interrupted: the Harness writes its files and gg dies before the
// call returns, as a killed gg process leaves it. `resumed` runs the next Execution on the record as saved.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import * as rescue from '../../lib/rescue.ts';
import type * as commandCleanup from '../../lib/command-cleanup.ts';
import * as executionReads from './execution-reads.ts';
import type * as fakeHarness from './fake-harness.ts';
import * as gitShell from './git-shell.ts';
import * as golden from './golden.ts';
import * as goldenRun from './golden-run.ts';
import * as keys from './keys.ts';

export const callOf = (attempt: number) => keys.responseKey({ vertex: 'red', visit: 1, action: 'red', attempt });

// What an interrupted Attempt leaves: a tracked change, an untracked file, an untracked test and an ignored Protected
// File, which only the rescue's own restore keeps.
export const LEFT: Record<string, string> = {
  'package.json': '{ "name": "changed by red" }\n',
  'notes.txt': 'what red tried\n',
  'test/add.test.mjs': "import { add } from '../lib/add.mjs';\n",
  '.claude/settings.local.json': '{ "left": true }\n',
};
const BASE_FILES = { '.gitignore': '.claude/settings.local.json\n' };

const uncontained: commandCleanup.CleanupReport = {
  confirmed: true,
  survivors: [],
  reason: null,
  containment: { kind: 'none' },
};

// How each interrupted call ends: `job` or `none`, reported before gg dies, or `unsaved`, gg dying before the Harness
// reports its containment.
export type Interruption = 'job' | 'none' | 'unsaved';

type Scripted = { files?: Record<string, string>; earlier?: fakeHarness.ScriptedResponses };

// red's responses: each interrupted Attempt writes `files`, and the one after the last completes. `earlier` scripts the
// Attempts before an interrupted one, by response key.
export function interruptedResponses(
  interrupted: Record<number, Interruption>,
  { files = LEFT, earlier = {} }: Scripted = {},
): fakeHarness.ScriptedResponses {
  const responses: fakeHarness.ScriptedResponses = { ...structuredClone(golden.firstVisitResponses), ...earlier };
  const completed = structuredClone(golden.firstVisitResponses)[callOf(1)]!;
  for (const [attempt, how] of Object.entries(interrupted))
    responses[callOf(Number(attempt))] = {
      ...completed,
      files: { ...completed.files, ...files },
      ...(how === 'none' && { cleanup: uncontained }),
    };
  const last = Math.max(...Object.keys(interrupted).map(Number));
  responses[callOf(last + 1)] = completed;
  return responses;
}

// gg dies during each interrupted red call, once the Harness has written its files; with `phase`, only in that phase.
export function interrupting(
  harness: fakeHarness.FakeHarness,
  interrupted: Record<number, Interruption>,
  phase?: 'recover',
) {
  const run = harness.run;
  harness.run = (async (call: Record<string, unknown>, ...hooks: unknown[]) => {
    const ours = call.vertex === 'red' && (!phase || call.phase === phase);
    const how = ours ? interrupted[call.attempt as number] : undefined;
    if (!how) return (run as (...args: unknown[]) => Promise<unknown>)(call, ...hooks);
    await (run as (...args: unknown[]) => Promise<unknown>)(call, ...(how === 'unsaved' ? [] : hooks));
    throw new interpreter.CrashError(`gg was killed during ${call.marker as string}`);
  }) as typeof run;
}

export async function interruptedFixture(
  t: TestContext,
  interrupted: Record<number, Interruption>,
  scripted: Scripted = {},
) {
  const responses = interruptedResponses(interrupted, scripted);
  const fixture = await golden.fixture(t, { responses, integrity: 'real', git: 'real', baseFiles: BASE_FILES });
  interrupting(fixture.harness, interrupted);
  return fixture;
}

// What red's finished first pass leaves uncommitted: a tracked change, an untracked file and an untracked test, with a
// lib/add.mjs that makes the tests pass, so red-check answers `recover`.
export const FINISHED: Record<string, string> = {
  'lib/add.mjs': goldenRun.RIGHT_ADD,
  'notes.txt': 'what the first pass found\n',
  'package.json': '{ "name": "changed by the first pass" }\n',
  'test/add.test.mjs': "import { add } from '../lib/add.mjs';\n",
};
// What the recovery pass's interrupted call leaves over it: the first pass's files changed, and two of its own.
export const CUT_OFF: Record<string, string> = {
  'lib/add.mjs': '// cut off',
  'half.txt': 'half a thought\n',
  'package.json': '{ "name": "cut off" }\n',
  'test/add.test.mjs': '// cut off',
  'test/half.test.mjs': '// cut off',
};
export const recoveryCallOf = (attempt: number) =>
  keys.responseKey({ vertex: 'red', visit: 1, action: 'red', recovery: 1, attempt });

// The golden Execution whose red finishes its first pass with `FINISHED` and whose recovery pass's calls are
// interrupted, each writing `files`; the Attempt after the last one corrects lib/add.mjs. `earlier` scripts the
// recovery's Attempts before an interrupted one, by response key. It runs nothing.
export async function recoveryPassFixture(
  t: TestContext,
  interrupted: Record<number, Interruption>,
  { files = CUT_OFF, earlier = {} }: Scripted = {},
) {
  const attempts = Object.keys(interrupted).map(Number);
  const responses: fakeHarness.ScriptedResponses = {
    [callOf(1)]: { files: FINISHED, response: golden.redResponse },
    ...earlier,
    [recoveryCallOf(Math.max(...attempts) + 1)]: {
      files: { 'lib/add.mjs': goldenRun.WRONG_ADD },
      response: golden.redResponse,
    },
  };
  for (const attempt of attempts)
    responses[recoveryCallOf(attempt)] = {
      files,
      response: golden.redResponse,
      ...(interrupted[attempt] === 'none' && { cleanup: uncontained }),
    };
  const fixture = await goldenRun.greenFixture(t, { responses, integrity: 'real', git: 'real' });
  interrupting(fixture.harness, interrupted, 'recover');
  return fixture;
}

// The worktree's uncommitted files by path, null for a deleted one. git may write a restored file with the machine's
// line endings, which it does not count as a change, so neither does this.
export function uncommitted(fixture: golden.GoldenFixture): Record<string, string | null> {
  const listed = gitShell.sh(fixture.worktree, 'ls-files', '--modified', '--others', '--exclude-standard');
  const contentOf = (path: string) => {
    const full = join(fixture.worktree, path);
    return existsSync(full) ? readFileSync(full, 'utf8').replaceAll('\r\n', '\n') : null;
  };
  return Object.fromEntries(
    listed
      .split('\n')
      .filter(Boolean)
      .map((path) => [path, contentOf(path)]),
  );
}

// The uncommitted files as the next Harness call finds them, null until one is made.
export function foundByNextCall(fixture: golden.GoldenFixture): { files: Record<string, string | null> | null } {
  const found: ReturnType<typeof foundByNextCall> = { files: null };
  const run = fixture.harness.run;
  fixture.harness.run = (...args) => {
    found.files ??= uncommitted(fixture);
    return run(...args);
  };
  return found;
}

// One Execution that gg's death ends mid-call.
export async function crashed(fixture: golden.GoldenFixture, options: Partial<interpreter.ExecutionOptions> = {}) {
  await assert.rejects(
    interpreter.runExecution({ ...fixture.options, record: executionReads.loadTicket(fixture), ...options }),
    (err) => err instanceof interpreter.CrashError,
  );
}

export const resumed = (fixture: golden.GoldenFixture) =>
  interpreter.runExecution({ ...fixture.options, record: executionReads.loadTicket(fixture) });

// The Rescue Ref of red's interrupted Attempt `attempt`, in its first pass unless `recovery` says otherwise.
export const refOf = (fixture: golden.GoldenFixture, attempt: number, recovery = 0) =>
  rescue.rescueRef(golden.markerOf(fixture.executionRecord, 'red', 1, 'interrupted-rescue', recovery, attempt));

// The red Attempts the Harness was called for, with the Session each resumed.
export const redCalls = (fixture: golden.GoldenFixture) =>
  fixture.harness.calls.filter((call) => call.marker?.includes(':red:') ?? false);

// The crash budget spent on red's Action, as saved.
export const crashBudget = (fixture: golden.GoldenFixture): number | undefined =>
  executionReads.loadTicket(fixture).retries[
    marker.actionKeyOf({ vertex: 'red', visit: 1, action: 'red', recovery: 0 })
  ]?.crash;
