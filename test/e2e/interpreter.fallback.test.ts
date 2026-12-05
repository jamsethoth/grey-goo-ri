import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as rescueFlow from '../support/rescue-flow.ts';

// An Agent's fallback starts clean (ADR 0037 point 5, #611 Q5 A): before an Attempt whose Agent differs from the last
// Attempt's in the same Action, a return to the Vertex's own Agent included, a writing Agent's work goes to a Rescue
// Ref, the worktree goes back to the Visit's baseline, and the Attempt starts a fresh Session. On real git with the
// real integrity, since a rescue's subject is git behaviour (docs/testing.md).

const ON_QUOTA = { 'failure.class': 'quota' };
const BACKUP = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
const greenAttempt = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
// What the worktree holds at green's Visit's start: red committed only its test.
const BASELINE = { 'notes.txt': null, 'lib/add.mjs': null };

// A green Attempt that writes `notes` and a wrong lib/add.mjs, then fails with `failureClass`.
const failsAfterWriting = (notes: string, failureClass: string): fakeHarness.ScriptedResponse => ({
  files: { 'notes.txt': notes, 'lib/add.mjs': goldenRun.WRONG_ADD },
  response: null,
  failure: { failureClass, retryAfterMs: 0 },
});
const RIGHT_GREEN = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD });

// One green call as it started: its Agent's model, whether it resumed a Session, and the files the worktree held.
interface Started {
  model: string;
  resumed: boolean;
  worktree: Record<string, string | null>;
}

// The green fixture with green's implementer listing the backup on a quota failure, run, with each green call as it
// started and the notes each Rescue Ref holds.
async function runWithBackup(t: TestContext, responses: fakeHarness.ScriptedResponses) {
  const fixture = await goldenRun.greenFixture(t, { responses, integrity: 'real', git: 'real' });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_QUOTA }], [BACKUP]);
  const greenCalls: Started[] = [];
  const run = fixture.harness.run;
  fixture.harness.run = (call, hooks) => {
    const read = (path: string) => {
      const file = join(String(call.cwd), path);
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    };
    if (call.vertex === 'green')
      greenCalls.push({
        model: (call.agent as { model: string }).model,
        resumed: call.resume != null,
        worktree: { 'notes.txt': read('notes.txt'), 'lib/add.mjs': read('lib/add.mjs') },
      });
    return run(call, hooks);
  };
  const { outcome } = await interpreter.runExecution(fixture.options);
  const rescued = rescueFlow.rescueRefs(fixture).map((ref) => rescueFlow.inRef(fixture, ref, 'notes.txt'));
  return { fixture, outcome, greenCalls, rescued };
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a writing Agent's work is rescued and the worktree reset to the Visit's baseline before its fallback runs", async (t) => {
  const { outcome, greenCalls, rescued } = await runWithBackup(t, {
    [greenAttempt(1)]: failsAfterWriting('what implementer tried\n', 'quota'),
    [greenAttempt(2)]: RIGHT_GREEN,
  });
  assert.deepEqual(greenCalls, [
    { model: 'model-x', resumed: false, worktree: BASELINE },
    { model: 'model-y', resumed: false, worktree: BASELINE },
  ]);
  assert.deepEqual(rescued, ['what implementer tried']);
  assert.equal(outcome, 'ready-for-qa');
});

// The rule over every change of Agent in an Action: each green Attempt whose model differs from the one before it,
// enumerated from the calls, started at the Visit's baseline in a fresh Session, the Attempt before it rescued. Here
// implementer's quota failure goes to the backup; the backup's transient failure is not caught (no entry holds), so its
// transient-retry runs as implementer again: a return, which starts clean too.
test("every change of Agent in an Action, a return to the Vertex's own included, starts clean", async (t) => {
  const responses = {
    [greenAttempt(1)]: failsAfterWriting('what implementer tried\n', 'quota'),
    [greenAttempt(2)]: failsAfterWriting('what backup tried\n', 'transient'),
    [greenAttempt(3)]: RIGHT_GREEN,
  };
  const { outcome, greenCalls, rescued } = await runWithBackup(t, responses);
  const notesOf = (attempt: number) => responses[greenAttempt(attempt)]!.files!['notes.txt']!.trim();
  const changes = greenCalls.flatMap((call, index) =>
    index > 0 && call.model !== greenCalls[index - 1]!.model
      ? [
          {
            attempt: index + 1,
            from: greenCalls[index - 1]!.model,
            to: call.model,
            resumed: call.resumed,
            atBaseline: JSON.stringify(call.worktree) === JSON.stringify(BASELINE),
            beforeRescued: rescued.includes(notesOf(index)),
          },
        ]
      : [],
  );
  assert.deepEqual(changes, [
    { attempt: 2, from: 'model-x', to: 'model-y', resumed: false, atBaseline: true, beforeRescued: true },
    { attempt: 3, from: 'model-y', to: 'model-x', resumed: false, atBaseline: true, beforeRescued: true },
  ]);
  assert.equal(outcome, 'ready-for-qa');
});
