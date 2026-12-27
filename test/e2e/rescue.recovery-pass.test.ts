// A crash in a recovery pass costs no finished work (#822, Q1 C): the retry finds the worktree as the interrupted
// Attempt found it, the pass before's uncommitted files included, and the Rescue Ref keeps what the cut-off call left.
// A first pass still goes back to the Visit's start (#68), which test/e2e/reconcile.test.ts holds.
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as exec from '../../lib/exec.ts';
import type * as effectErrors from '../../lib/effect-errors.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import * as gitShell from '../support/git-shell.ts';
import * as golden from '../support/golden.ts';
import * as interruptedCall from '../support/interrupted-call.ts';
import * as rescueFlow from '../support/rescue-flow.ts';

type GoldenFixture = golden.GoldenFixture;
type Place = readonly [action: string, attempt: number, point: effectErrors.CrashPointName];
const { FINISHED } = interruptedCall;

// red's recovery pass was cut off in its first call, and gg died again in the next Run, at `place` of its recovery.
async function crashedAgain(t: TestContext, [action, attempt, point]: Place): Promise<GoldenFixture> {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  const marker = golden.markerOf(fixture.executionRecord, 'red', 1, action, 1, attempt);
  await interruptedCall.crashed(fixture, { crashAt: { marker, point } });
  return fixture;
}
const BEFORE_RESTORE: Place = ['interrupted-reset', 1, 'after-completion'];

const held = (fixture: GoldenFixture) => {
  const { terminalReason, terminalStop } = executionReads.loadTicket(fixture);
  assert.equal(terminalReason?.decidedBy.hold, 'interrupted-attempt', terminalReason?.text);
  return { reason: terminalReason?.text ?? '', advice: terminalStop?.advice ?? '' };
};

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a crash in a recovery pass leaves the retry the finished pass's files, and the cut-off pass's changes in a Rescue Ref", async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  const found = interruptedCall.foundByNextCall(fixture);
  const result = await interruptedCall.resumed(fixture);

  const ref = interruptedCall.refOf(fixture, 1, 1);
  assert.deepEqual(rescueFlow.rescueRefs(fixture), [ref]);
  assert.equal(rescueFlow.inRef(fixture, ref, 'half.txt'), 'half a thought', 'a file of its own');
  assert.equal(rescueFlow.inRef(fixture, ref, 'test/add.test.mjs'), '// cut off', 'a finished file it had changed');
  assert.deepEqual(found.files, FINISHED);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a recovery pass cut off before it wrote anything keeps the finished pass's files and makes no Rescue Ref", async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' }, { files: {} });
  await interruptedCall.crashed(fixture);
  const found = interruptedCall.foundByNextCall(fixture);
  await interruptedCall.resumed(fixture);

  assert.deepEqual(found.files, FINISHED);
  assert.deepEqual(rescueFlow.rescueRefs(fixture), []);
});

test('a later Attempt cut off in a recovery pass goes back to where that Attempt started', async (t) => {
  // Attempt 1 of the recovery pass leaves uncommitted work and a response that fails to parse.
  const parseFailure = { files: { 'first.txt': 'what attempt 1 left\n' }, response: 'not json' };
  const earlier = { [interruptedCall.recoveryCallOf(1)]: parseFailure };
  const fixture = await interruptedCall.recoveryPassFixture(t, { 2: 'job' }, { earlier });
  await interruptedCall.crashed(fixture);
  const found = interruptedCall.foundByNextCall(fixture);
  await interruptedCall.resumed(fixture);

  assert.deepEqual(found.files, { ...FINISHED, 'first.txt': 'what attempt 1 left\n' });
});

// Every point where a second death can cut the recovery short.
const SECOND_DEATHS: Place[] = [
  ['interrupted-rescue', 1, 'before-effect'],
  ['interrupted-rescue', 1, 'after-effect'],
  ['interrupted-reset', 1, 'before-intent'],
  ['interrupted-reset', 1, 'before-effect'],
  ['interrupted-reset', 1, 'after-effect'],
  BEFORE_RESTORE,
  ['interrupted-rescue', 1, 'after-completion'],
  ['red', 2, 'before-intent'],
];
for (const place of SECOND_DEATHS)
  test(`the retry finds the finished pass's files after a second crash: ${place.join(' ')}`, async (t) => {
    const fixture = await crashedAgain(t, place);
    const found = interruptedCall.foundByNextCall(fixture);
    await interruptedCall.resumed(fixture);

    assert.deepEqual(found.files, FINISHED);
    assert.deepEqual(rescueFlow.rescueRefs(fixture), [interruptedCall.refOf(fixture, 1, 1)]);
  });

test("a crash with only some of the finished pass's files put back puts back the rest", async (t) => {
  const fixture = await crashedAgain(t, BEFORE_RESTORE);
  writeFileSync(join(fixture.worktree, 'notes.txt'), FINISHED['notes.txt']!);
  const found = interruptedCall.foundByNextCall(fixture);
  await interruptedCall.resumed(fixture);

  assert.deepEqual(found.files, FINISHED);
});

// Nothing is discarded (ADR 0011): the Rescue Ref was made before this change, so only the worktree has it.
test("a change made between the recovery's reset and the next Run holds, and is not overwritten", async (t) => {
  const fixture = await crashedAgain(t, BEFORE_RESTORE);
  writeFileSync(join(fixture.worktree, 'package.json'), '{ "name": "changed by hand" }\n');
  const result = await interruptedCall.resumed(fixture);

  assert.equal(result.held, true, JSON.stringify(result));
  held(fixture);
  assert.equal(readFileSync(join(fixture.worktree, 'package.json'), 'utf8'), '{ "name": "changed by hand" }\n');
});

// git's tree cannot see an ignored file, so only the recovery's own check keeps it.
test("an ignored Protected File written between the recovery's reset and the next Run holds and is kept", async (t) => {
  const fixture = await crashedAgain(t, BEFORE_RESTORE);
  const settings = join(fixture.worktree, '.claude', 'settings.local.json');
  mkdirSync(dirname(settings), { recursive: true });
  writeFileSync(join(dirname(settings), '.gitignore'), '*\n');
  writeFileSync(settings, '{ "by": "hand" }\n');
  await interruptedCall.resumed(fixture);

  assert.match(held(fixture).reason, / failed: \.claude\/\S+ was changed since the reset/);
  assert.equal(readFileSync(settings, 'utf8'), '{ "by": "hand" }\n');
});

// The reset puts the ignored test back while the .gitignore that hides it is still gone, which is no change by hand.
test('a test the finished pass ignores in a .gitignore of its own is put back with it', async (t) => {
  const files = { ...FINISHED, '.gitignore': 'test/own.test.mjs\n', 'test/own.test.mjs': '// ignored\n' };
  const earlier = { [interruptedCall.callOf(1)]: { files, response: golden.redResponse } };
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' }, { earlier });
  await interruptedCall.crashed(fixture);
  const found = interruptedCall.foundByNextCall(fixture);
  await interruptedCall.resumed(fixture);

  assert.deepEqual(found.files, { ...FINISHED, '.gitignore': 'test/own.test.mjs\n' });
  assert.equal(readFileSync(join(fixture.worktree, 'test', 'own.test.mjs'), 'utf8'), '// ignored\n');
});

test('the History says the worktree went back to where the cut-off Attempt of a recovery pass started', async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  await interruptedCall.resumed(fixture);

  const rescued = executionReads.loadTicket(fixture).history.filter((item) => item.kind === 'rescued');
  assert.equal(rescued.length, 1);
  assert.ok(rescued[0]!.text.includes(interruptedCall.refOf(fixture, 1, 1)), rescued[0]!.text);
  assert.match(rescued[0]!.text, /the worktree was reset to that Attempt's baseline head\.$/);
});

test("the hold once a recovery pass's crash retry is spent says where the worktree is", async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job', 2: 'job' });
  await interruptedCall.crashed(fixture);
  await interruptedCall.crashed(fixture);
  await interruptedCall.resumed(fixture);

  const { reason, advice } = held(fixture);
  assert.match(reason, /again after its crash retry/);
  assert.match(advice, /^The worktree is where that Attempt started\b/);
  assert.doesNotMatch(reason + advice, /Visit's baseline/);
  assert.match(advice, /`git show` a Rescue Ref above/);
  assert.deepEqual(interruptedCall.uncommitted(fixture), FINISHED);
});

test('the hold of a recovery pass cut off twice with nothing written points at no Rescue Ref', async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job', 2: 'job' }, { files: {} });
  await interruptedCall.crashed(fixture);
  await interruptedCall.crashed(fixture);
  await interruptedCall.resumed(fixture);

  const { reason, advice } = held(fixture);
  assert.match(advice, /^The worktree is where that Attempt started\b/);
  assert.deepEqual(rescueFlow.rescueRefs(fixture), []);
  assert.doesNotMatch(reason + advice, /Rescue Ref/);
});

// A change of Agent moves the finished pass's files to a Rescue Ref (#611), so the next Attempt starts without them.
test('the hold of a recovery pass cut off twice after a Fallback promises no files of the pass before', async (t) => {
  const quota = { files: {}, response: null, failure: { failureClass: 'quota', retryAfterMs: 0 } } as const;
  const earlier = { [interruptedCall.recoveryCallOf(1)]: quota };
  const fixture = await interruptedCall.recoveryPassFixture(t, { 2: 'job', 3: 'job' }, { files: {}, earlier });
  const backup = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
  fallbackFlow.withFallback(fixture, 'red', [{ use: 'backup', when: { 'failure.class': 'quota' } }], [backup]);
  await interruptedCall.crashed(fixture);
  await interruptedCall.crashed(fixture);
  await interruptedCall.resumed(fixture);

  const { advice } = held(fixture);
  assert.deepEqual(interruptedCall.uncommitted(fixture), {});
  assert.match(advice, /^The worktree is where that Attempt started\b/);
  assert.doesNotMatch(advice, /pass before/);
});

test("an index moved in a recovery pass's cut-off call holds, naming the Attempt's baseline", async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  gitShell.sh(fixture.worktree, 'add', 'half.txt');
  await interruptedCall.resumed(fixture);

  assert.match(held(fixture).reason, /^HEAD or the index moved since the Attempt's baseline when /);
  assert.deepEqual(rescueFlow.rescueRefs(fixture), []);
});

test("a restore of the finished pass's files that fails holds, naming the Rescue Ref", async (t) => {
  const fixture = await interruptedCall.recoveryPassFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  fixture.options.deps.git = {
    ...fixture.options.deps.git,
    restoreTree: async () => {
      throw new exec.CommandError('git restore failed', {
        code: 128,
        stdout: '',
        stderr: 'fatal: unable to read tree',
      });
    },
  };
  const result = await interruptedCall.resumed(fixture);

  assert.equal(result.held, true, JSON.stringify(result));
  const { reason } = held(fixture);
  const ref = interruptedCall.refOf(fixture, 1, 1);
  assert.match(reason, /git restore failed/);
  const rescued = executionReads.loadTicket(fixture).history.find((item) => item.kind === 'rescued');
  assert.match(rescued?.text ?? '', /the worktree was reset to that Attempt's baseline head\.$/);
  assert.ok(reason.includes(ref), reason);
  assert.equal(rescueFlow.inRef(fixture, ref, 'notes.txt'), 'what the first pass found');
});
