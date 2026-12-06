import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as commandCleanup from '../../lib/command-cleanup.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as outcome from '../../lib/outcome.ts';
import * as scratch from '../../lib/scratch.ts';
import { attemptsOf } from '../support/execution-reads.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import { RIGHT_ADD, greenFixture } from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// A scratch Procedure's Visit gets a copy of the worktree that each of its Attempts is sent, made before its first
// Attempt and removed when the Visit ends, however it ends (ADR 0039, 3).

const greenAt = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
const finishing: fakeHarness.ScriptedResponse = {
  files: { 'lib/add.mjs': RIGHT_ADD },
  response: { ...golden.greenResponse, handoff: '' },
};
const failing = (failureClass: string): fakeHarness.ScriptedResponse => ({
  files: {},
  response: null,
  failure: { failureClass, retryAfterMs: 0 } as fakeHarness.ScriptedResponse['failure'],
});
const ZERO_POLICY = Object.fromEntries(Object.keys(outcome.DEFAULT_RESOLUTION_POLICY).map((budget) => [budget, 0]));

interface Seen {
  vertex: string;
  scratch: unknown;
  present: boolean;
}

type During = (fixture: golden.GoldenFixture, call: Parameters<golden.GoldenFixture['harness']['run']>[0]) => void;

// The golden Execution with green's implement Procedure set to scratch and green on an Agent with a contextBudget,
// whose Resolution Policy is `policy`; each call records the scratch path it was sent and whether that was a directory
// during the call, and `during` runs inside green's calls, as the agent would, given the call.
async function scratchFixture(
  t: TestContext,
  responses: fakeHarness.ScriptedResponses,
  { policy = {}, during }: { policy?: Record<string, number>; during?: During } = {},
) {
  const fixture = await greenFixture(t, { responses });
  golden.configure(fixture, (configured) => {
    configured.procedures.implement!.scratch = true;
    const budgeted = { ...configured.agents.implementer!, contextBudget: 150000, resolutionPolicy: policy };
    configured.agents.budgeted = budgeted;
    configured.flows.golden!.ticket.vertices.green!.use = 'budgeted';
  });
  const scratchRoot = tempDirectory.tempDirectory(t, 'gg-scratch-root-');
  Object.assign(fixture.options, { scratchRoot });
  const seen: Seen[] = [];
  const { run } = fixture.harness;
  fixture.harness.run = async (call, hooks) => {
    const path = call.scratch;
    seen.push({ vertex: call.vertex as string, scratch: path, present: typeof path === 'string' && existsSync(path) });
    if (call.vertex === 'green') during?.(fixture, call);
    return run(call, hooks);
  };
  const execution = fixture.executionRecord.execution;
  const greenScratch = scratch.pathOf(scratchRoot, execution, { vertex: 'green', visit: 1 });
  const gone = async () => ({
    directory: !existsSync(greenScratch),
    entries: await fixture.options.deps.git.detachedWorktrees(fixture.mainRoot),
  });
  return { fixture, seen, greenScratch, gone };
}

const UNCONFIRMED: commandCleanup.CleanupReport = {
  confirmed: false,
  survivors: [{ pid: 4242, created: '2026-12-05T00:00:00.000Z', commandLine: 'node probe.js', error: 'still running' }],
  reason: 'termination refused',
  containment: { kind: 'job' },
};

// For each row of the Transition Table that stops, a first green Attempt that fires it with every budget at 0.
const STOPS: Record<
  string,
  { response: fakeHarness.ScriptedResponse; during?: (fixture: golden.GoldenFixture) => void }
> = {
  'cleanup-unconfirmed': { response: { ...finishing, cleanup: UNCONFIRMED } },
  // The agent commits in the worktree, which moves its head.
  'integrity-violation': {
    response: finishing,
    during: (fixture) => {
      fixture.fakeIntegrity!.write(fixture.worktree, 'lib/add.mjs');
      fixture.fakeIntegrity!.commit(fixture.worktree);
    },
  },
  'transient-exhausted': { response: failing('transient') },
  'run-stop': { response: failing('auth') },
  'timeout-exhausted': { response: { ...finishing, result: { status: 'timed-out' } } },
  'unknown-failure': { response: failing('unknown') },
  'parse-exhausted': { response: { files: {}, response: null } },
  'handoff-exhausted': {
    response: { files: {}, response: { ...golden.greenResponse, claim: 'handed-off', handoff: 'run the suite' } },
  },
};

test('every row of the Transition Table that stops has a scratch Visit case', () => {
  assert.deepEqual(
    Object.keys(STOPS).sort(),
    outcome.FIXED_ROWS.filter((row) => row.direction === 'stop')
      .map((row) => row.name)
      .sort(),
  );
});

// A Pending cleanup hold removes its copy at the Visit's end too (Q6 A).
test('a scratch Visit that a Transition Table row stops had its copy during the call and removes it', async (t) => {
  const wrong: string[] = [];
  for (const [row, { response, during }] of Object.entries(STOPS)) {
    const { fixture, seen, greenScratch, gone } = await scratchFixture(
      t,
      { [greenAt(1)]: response },
      { policy: ZERO_POLICY, during },
    );
    await interpreter.runExecution(fixture.options);
    const fired = attemptsOf(fixture, 'green', 'green')[0]?.rule.row;
    if (fired !== row) wrong.push(`${row}: the script fired ${String(fired)}`);
    const green = seen.filter((call) => call.vertex === 'green');
    if (JSON.stringify(green.map((call) => [call.scratch, call.present])) !== JSON.stringify([[greenScratch, true]]))
      wrong.push(`${row}: green was sent ${JSON.stringify(green)}, not ${greenScratch} as a directory`);
    const left = await gone();
    if (!left.directory || left.entries.length) wrong.push(`${row}: left ${JSON.stringify(left)}`);
  }
  assert.deepEqual(wrong, []);
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a scratch Visit's copy is gone when it ends at its Outcome, and a Procedure without scratch is sent none", async (t) => {
  const { fixture, seen, greenScratch, gone } = await scratchFixture(t, { [greenAt(1)]: finishing });
  const result = await interpreter.runExecution(fixture.options);

  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(seen, [
    { vertex: 'red', scratch: null, present: false },
    { vertex: 'green', scratch: greenScratch, present: true },
  ]);
  assert.deepEqual(await gone(), { directory: true, entries: [] });
});

test("a scratch Visit's copy is gone when its agent claims a stop token", async (t) => {
  const blocked = {
    ...finishing,
    response: { ...golden.greenResponse, handoff: '', claim: 'blocked', diagnosis: 'x' },
  };
  const { fixture, seen, greenScratch, gone } = await scratchFixture(t, { [greenAt(1)]: blocked });
  await interpreter.runExecution(fixture.options);

  assert.equal(attemptsOf(fixture, 'green', 'green')[0]?.outcome, 'blocked');
  assert.deepEqual(seen.at(-1), { vertex: 'green', scratch: greenScratch, present: true });
  assert.deepEqual(await gone(), { directory: true, entries: [] });
});

test("a scratch Visit's copy is gone when the Visit faults", async (t) => {
  const { fixture, seen, greenScratch, gone } = await scratchFixture(t, {
    [greenAt(1)]: { throw: new Error('harness exploded') },
  });
  const result = await interpreter.runExecution(fixture.options);

  assert.equal(result.fault, true, JSON.stringify(result));
  assert.deepEqual(seen.at(-1), { vertex: 'green', scratch: greenScratch, present: true });
  assert.deepEqual(await gone(), { directory: true, entries: [] });
});

test("a scratch Visit's retry is sent the same copy, and the copy is gone after the Visit", async (t) => {
  // Each green call reads the sentinel a call before it wrote in its copy, then writes its own.
  const sentinels: (string | null)[] = [];
  const during: During = (goldenFixture, call) => {
    const sentinel = join(String(call.scratch), 'sentinel.txt');
    sentinels.push(existsSync(sentinel) ? readFileSync(sentinel, 'utf8') : null);
    writeFileSync(sentinel, `attempt ${sentinels.length}`);
  };
  const { fixture, seen, greenScratch, gone } = await scratchFixture(
    t,
    { [greenAt(1)]: failing('transient'), [greenAt(2)]: finishing },
    { during },
  );
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(
    attemptsOf(fixture, 'green', 'green').map((event) => event.rule.row),
    ['transient-retry', 'claimed'],
  );
  assert.deepEqual(
    seen.filter((call) => call.vertex === 'green'),
    [
      { vertex: 'green', scratch: greenScratch, present: true },
      { vertex: 'green', scratch: greenScratch, present: true },
    ],
  );
  assert.deepEqual(sentinels, [null, 'attempt 1'], "the retry's copy holds the first Attempt's work");
  assert.deepEqual(await gone(), { directory: true, entries: [] });
});
