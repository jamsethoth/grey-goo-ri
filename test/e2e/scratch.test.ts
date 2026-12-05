// A scratch Procedure's Visit on real git (ADR 0039): its copy is a git worktree of its own, so git in it never
// touches the Ticket's index, and a Visit a later Run resumes after gg's exit gets a fresh copy at the same path.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import * as scratch from '../../lib/scratch.ts';
import { attemptsOf } from '../support/execution-reads.ts';
import * as gitShell from '../support/git-shell.ts';
import * as golden from '../support/golden.ts';
import * as interruptedCall from '../support/interrupted-call.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// red's tests-fail Procedure set to scratch, under a scratch root of the case's own; gives red's first Visit's path.
function scratchRed(t: TestContext, fixture: golden.GoldenFixture) {
  golden.configure(fixture, (configured) => {
    configured.procedures['tests-fail']!.scratch = true;
  });
  const scratchRoot = tempDirectory.tempDirectory(t, 'gg-scratch-root-');
  Object.assign(fixture.options, { scratchRoot });
  return scratch.pathOf(scratchRoot, fixture.executionRecord.execution, { vertex: 'red', visit: 1 });
}

// Runs `during` inside each red call, with the scratch path it was sent, before the Harness answers.
function duringRed(fixture: golden.GoldenFixture, during: (sent: string | null) => void) {
  const { run } = fixture.harness;
  fixture.harness.run = async (call, hooks) => {
    if (call.vertex === 'red') during(typeof call.scratch === 'string' ? call.scratch : null);
    return run(call, hooks);
  };
}

test("a git add in a Visit's copy stages in the copy's index and leaves the Ticket's alone", async (t) => {
  const fixture = await golden.fixture(t, { git: 'real', integrity: 'real' });
  const path = scratchRed(t, fixture);
  const staged: { sent: string | null; copy: string; ticket: string }[] = [];
  duringRed(fixture, (sent) => {
    if (sent === null) return void staged.push({ sent, copy: '', ticket: '' });
    writeFileSync(join(sent, 'probe.mjs'), 'export const probe = true;\n');
    gitShell.sh(sent, 'add', 'probe.mjs');
    const cached = (cwd: string) => gitShell.sh(cwd, 'diff', '--cached', '--name-only');
    staged.push({ sent, copy: cached(sent), ticket: cached(fixture.worktree) });
  });
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(staged, [{ sent: path, copy: 'probe.mjs', ticket: '' }]);
  assert.equal(attemptsOf(fixture, 'red', 'red')[0]?.outcome, 'ok', 'no Integrity Violation');
  assert.equal(existsSync(path), false, 'the copy is gone after the Visit');
});

test('a resumed Interrupted Attempt gets a fresh copy at the same path', async (t) => {
  const fixture = await interruptedCall.interruptedFixture(t, { 1: 'job' });
  const path = scratchRed(t, fixture);
  const seen: { sent: string | null; leftover: boolean }[] = [];
  duringRed(fixture, (sent) => {
    seen.push({ sent, leftover: sent !== null && existsSync(join(sent, 'probe.mjs')) });
    if (sent !== null) writeFileSync(join(sent, 'probe.mjs'), 'written by an Attempt\n');
  });
  await interruptedCall.crashed(fixture);
  const leftByExit = existsSync(join(path, 'probe.mjs'));
  await interruptedCall.resumed(fixture);

  assert.deepEqual(seen, [
    { sent: path, leftover: false },
    { sent: path, leftover: false },
  ]);
  assert.ok(leftByExit, "gg's exit left the first copy, as a killed gg leaves it");
  assert.equal(existsSync(path), false, 'the copy is gone after the Visit');
});
