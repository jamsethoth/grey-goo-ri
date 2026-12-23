import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as events from '../../lib/events.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as exampleRun from '../support/example-run.ts';
import type * as fakeHarnessModule from '../support/fake-harness.ts';
import * as fullTerminalReason from '../support/full-terminal-reason.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import { editRuns } from '../support/suite-runs.ts';

// The example Flow `gg init` writes (#120), run end to end over the fakes; its rescues run on real git in
// test/e2e/doctor.test.ts.
const { call, requires, PASSED } = exampleRun;
const advanced = (vertex: string, action: string) => ({ vertex, action, recovery: 0, attempt: 1, outcome: 'ok' });
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test("golden: the example Flow's first-visit pass", async (t) => {
  const fixture = await exampleRun.runExample(t);
  assert.equal(fixture.result.outcome, 'ready-for-qa');
  assert.deepEqual(golden.trace(fixture.events), [
    advanced('baseline', 'setup'),
    advanced('baseline', 'test'),
    golden.visitEnded('baseline', 'red'),
    advanced('red', 'red'),
    advanced('red', 'red-check'),
    advanced('red', 'commit'),
    golden.visitEnded('red', 'green'),
    advanced('green', 'green'),
    advanced('green', 'test'),
    advanced('green', 'commit'),
    advanced('green', 'push'),
    advanced('green', 'pr'),
    golden.visitEnded('green', 'reviewer'),
    advanced('reviewer', 'review'),
    advanced('reviewer', 'review-pass'),
    advanced('reviewer', 'repeat'),
    advanced('reviewer', 'class-repeat'),
    advanced('reviewer', 'new-findings'),
    advanced('reviewer', 'comment'),
    advanced('reviewer', 'pr'),
    golden.visitEnded('reviewer', 'publish', { rule: { table: 'passed', row: 0 } }),
    advanced('publish', 'test'),
    advanced('publish', 'pr'),
    advanced('publish', 'pr-ready'),
    golden.visitEnded('publish', 'ready-for-qa'),
    advanced('ready-for-qa', 'end-comment'),
    advanced('ready-for-qa', 'end-label'),
  ]);
});

test('golden: two retests and senior-red reach ready-for-qa within the Action Cap', async (t) => {
  const red = (visit: number, name: string, vertex = 'red') => ({
    [call(vertex, visit, 'red')]: {
      files: { [`test/${name}.test.mjs`]: requires('lib/add.mjs', name) },
      response: exampleRun.redResponse([name]),
    },
  });
  const green = (visit: number, ...names: string[]) => ({
    [call('green', visit, 'green')]: {
      files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ${names.join(' ')}\n` },
      response: exampleRun.greenResponse(),
    },
  });
  const fixture = await exampleRun.runExample(t, {
    responses: {
      ...exampleRun.firstPass(),
      [call('reviewer', 1, 'review')]: exampleRun.needsTest('no negative case'),
      ...red(2, 'negatives'),
      ...green(2, 'negatives'),
      [call('reviewer', 2, 'review')]: exampleRun.needsTest('no zero case'),
      ...red(3, 'zeros'),
      ...green(3, 'negatives', 'zeros'),
      [call('reviewer', 3, 'review')]: exampleRun.needsTest('no float case'),
      ...red(1, 'floats', 'senior-red'),
      ...green(4, 'negatives', 'zeros', 'floats'),
      [call('reviewer', 4, 'review')]: { files: {}, response: exampleRun.reviewResponse('ok') },
    },
  });
  assert.equal(fixture.result.outcome, 'ready-for-qa', JSON.stringify(fixture.executionRecord.terminalReason));
  const loop = ['red', 'green', 'reviewer'];
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    ...loop,
    ...loop,
    ...loop,
    'senior-red',
    'green',
    'reviewer',
    ...PASSED,
  ]);
  assert.ok(fixture.events.filter((event) => event.type === 'action').length <= fixture.flow.actionCap);
});

test('golden: a no-test red reaches review, and a needsTest review sends it back to red', async (t) => {
  const fixture = await exampleRun.runExample(t, {
    responses: {
      [call('red', 1, 'red')]: { files: {}, response: exampleRun.noTestResponse() },
      [call('green', 1, 'green')]: { files: exampleRun.ADD, response: exampleRun.greenResponse() },
      [call('reviewer', 1, 'review')]: exampleRun.needsTest('add has no test'),
      [call('red', 2, 'red')]: {
        files: { 'test/negatives.test.mjs': requires('lib/add.mjs', 'Number') },
        response: exampleRun.redResponse(['negatives']),
      },
      [call('green', 2, 'green')]: {
        files: { 'lib/add.mjs': 'export const add = (a, b) => Number(a) + Number(b);\n' },
        response: exampleRun.greenResponse(),
      },
      [call('reviewer', 2, 'review')]: { files: {}, response: exampleRun.reviewResponse('ok') },
    },
  });
  assert.equal(fixture.result.outcome, 'ready-for-qa', JSON.stringify(fixture.executionRecord.terminalReason));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'red',
    'green',
    'reviewer',
    'red',
    'green',
    'reviewer',
    ...PASSED,
  ]);
  assert.match(
    exampleRun.briefOf(fixture, 'reviewer', 1),
    /A config default; no behaviour to test\./,
    'the reviewer judges it',
  );
});

test(
  'golden: a no-test red after a retest shows its notes to the reviewer ' +
    "although an earlier Visit's evidence exists",
  async (t) => {
    const fixture = await exampleRun.runExample(t, {
      responses: {
        ...exampleRun.firstPass(),
        [call('reviewer', 1, 'review')]: exampleRun.needsTest('no negative case'),
        [call('red', 2, 'red')]: { files: {}, response: exampleRun.noTestResponse('Negatives add like positives.') },
        [call('green', 2, 'green')]: { files: {}, response: exampleRun.greenResponse() },
        [call('reviewer', 2, 'review')]: { files: {}, response: exampleRun.reviewResponse('ok') },
      },
    });
    assert.equal(fixture.result.outcome, 'ready-for-qa', JSON.stringify(fixture.executionRecord.terminalReason));
    assert.deepEqual(exampleRun.visited(fixture), [
      'baseline',
      'red',
      'green',
      'reviewer',
      'red',
      'green',
      'reviewer',
      ...PASSED,
    ]);
    const second = exampleRun.briefOf(fixture, 'reviewer', 2);
    assert.match(second, /Negatives add like positives\./);
    assert.match(second, /✖ adds/, "the first red Visit's evidence is still the reviewer's red input");
  },
);

test('golden: a publish whose suite fails ends at needs-human naming publish.test', async (t) => {
  const fixture = await exampleRun.exampleFixture(t);
  let runs = 0;
  editRuns(fixture, (result, command) =>
    command === 'npm test' && ++runs === 4 ? { ...result, code: 1, output: '✖ adds (1ms)\nℹ fail 1' } : result,
  );
  await interpreter.runExecution(fixture.options);
  assert.equal(
    fixture.executionRecord.terminalReason?.text,
    'The command Check publish.test failed with no recovery left.',
  );
  assert.deepEqual(exampleRun.visited(fixture), ['baseline', 'red', 'green', 'reviewer', 'publish', 'needs-human']);
});

// A test on main that fails, as a broken base has.
const BROKEN_BASE = { 'test/old.test.mjs': requires('lib/missing.mjs', 'anything') };

test('golden: a red base ends at needs-human before any agent runs', async (t) => {
  const fixture = await exampleRun.runExample(t, { baseFiles: BROKEN_BASE });
  assert.equal(fixture.result.outcome, 'needs-human');
  assert.equal(fixture.harness.calls.length, 0, 'no agent ran');
  assert.equal(
    fixture.executionRecord.terminalReason?.text,
    'The command Check baseline.test failed with no recovery left.',
  );
  assert.match(fixture.gh.comments.at(-1)?.body ?? '', /✖ old/, 'the comment shows the failing output');
});

test('golden: a second Ticket on the same green base reuses the baseline pass', async (t) => {
  const fixture = await exampleRun.runExample(t);
  let runs = 0;
  const next = await exampleRun.nextTicket(fixture, () => runs++);
  const { outcome } = await interpreter.runExecution(next.options);
  assert.equal(outcome, 'ready-for-qa');
  const baseline = golden.markerOf(fixture.executionRecord, 'baseline', 1, 'test');
  assert.match(
    (exampleRun.outputOf(next.record, 'baseline', 'test') as { evidence: { output: string } }).evidence.output,
    new RegExp(`^Reused the passing run of ${escaped(baseline)} on this tree\\.`),
  );
  assert.equal(runs, 3, "red-check, green's test and publish's test ran; the baseline did not");
  assert.doesNotMatch(
    (exampleRun.outputOf(next.record, 'baseline', 'setup') as { evidence: { output: string } }).evidence.output,
    /^Reused/,
    'setup runs in each Ticket worktree (#570)',
  );
});

test('golden: a failed baseline runs again for the next Ticket', async (t) => {
  const fixture = await exampleRun.runExample(t, { baseFiles: BROKEN_BASE });
  let runs = 0;
  const next = await exampleRun.nextTicket(fixture, () => runs++);
  const { outcome } = await interpreter.runExecution(next.options);
  assert.equal(outcome, 'needs-human');
  assert.equal(runs, 1, 'the baseline ran again');
  assert.equal(next.record.terminalReason?.text, 'The command Check baseline.test failed with no recovery left.');
});

// The first review, whose one Finding names `file` and, in its own field, the test file its fix may change (#498,
// Q1 A). A parse retry's Attempt answers the same, as a model would, so a schema that refuses the answer ends the
// Execution rather than the fake Harness.
const findingReview = (file: string, testFile: string): fakeHarnessModule.ScriptedResponses => {
  const scripted = {
    files: {},
    response: exampleRun.reviewResponse('changes', {
      findings: [
        {
          class: 'input-types',
          severity: 'major',
          file,
          issue: 'add ignores numeric strings',
          fix: 'Coerce both.',
          testFile,
        },
      ],
    }),
  };
  return { [call('reviewer', 1, 'review')]: scripted, [call('reviewer', 1, 'review', { attempt: 2 })]: scripted };
};
// A fix that coerces both arguments and adds the test of it to red's test file.
const COERCING_FIX: fakeHarnessModule.ScriptedResponse = {
  files: {
    'lib/add.mjs': 'export const add = (a, b) => Number(a) + Number(b);\n',
    'test/adds.test.mjs': requires('lib/add.mjs', 'Number'),
  },
  response: exampleRun.greenResponse(),
};
const fixActions = (fixture: Pick<golden.GoldenFixture, 'readEvents'>) =>
  fixture
    .readEvents()
    .filter(
      (event): event is events.ActionEvent =>
        event.type === 'action' && event.vertex === 'implementer-fix' && event.action === 'fix',
    );

test("golden: a Finding's testFile lets its fix change that test file, and the fix returns to review", async (t) => {
  const fixture = await exampleRun.runExample(t, {
    responses: {
      ...exampleRun.firstPass(),
      ...findingReview('lib/add.mjs', 'test/adds.test.mjs'),
      [call('implementer-fix', 1, 'fix')]: COERCING_FIX,
      [call('reviewer', 2, 'review')]: { files: {}, response: exampleRun.reviewResponse('ok') },
    },
  });
  assert.equal(fixture.result.outcome, 'ready-for-qa', JSON.stringify(fixture.executionRecord.terminalReason));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'red',
    'green',
    'reviewer',
    'implementer-fix',
    'reviewer',
    ...PASSED,
  ]);
  assert.deepEqual(
    fixActions(fixture).map((event) => [event.outcome, event.integrityViolations]),
    [['ok', null]],
  );
});

test("golden: a green that runs again sees the latest report, a fix's here, and the first sees none", async (t) => {
  const fixture = await exampleRun.runExample(t, {
    responses: {
      ...exampleRun.firstPass(),
      ...findingReview('lib/add.mjs', 'test/adds.test.mjs'),
      [call('implementer-fix', 1, 'fix')]: {
        ...COERCING_FIX,
        response: exampleRun.greenResponse({
          change: 'Adds add, which coerces both arguments.',
          qa: { ...exampleRun.greenResponse().qa, setup: 'Start node 26, then import lib/add.mjs.' },
        }),
      },
      [call('reviewer', 2, 'review')]: exampleRun.needsTest('no negative case'),
      [call('red', 2, 'red')]: {
        files: { 'test/negatives.test.mjs': requires('lib/add.mjs', 'negatives') },
        response: exampleRun.redResponse(['negatives']),
      },
      [call('green', 2, 'green')]: {
        files: { 'lib/add.mjs': 'export const add = (a, b) => Number(a) + Number(b); // negatives\n' },
        response: exampleRun.greenResponse(),
      },
      [call('reviewer', 3, 'review')]: { files: {}, response: exampleRun.reviewResponse('ok') },
    },
  });
  assert.equal(fixture.result.outcome, 'ready-for-qa', JSON.stringify(fixture.executionRecord.terminalReason));
  assert.doesNotMatch(exampleRun.briefOf(fixture, 'green', 1), /`change`|`qa`|previous report|still\s+holds/i);
  const again = exampleRun.briefOf(fixture, 'green', 2);
  assert.ok(again.includes('Adds add, which coerces both arguments.'), `the fix's change:\n${again}`);
  assert.ok(again.includes('Start node 26, then import lib/add.mjs.'), `the fix's QA part:\n${again}`);
});

test('golden: a Finding whose testFile is empty keeps the tests frozen, though its file names the test', async (t) => {
  const fixture = await exampleRun.runExample(t, {
    responses: {
      ...exampleRun.firstPass(),
      ...findingReview('test/adds.test.mjs', ''),
      [call('implementer-fix', 1, 'fix')]: COERCING_FIX,
    },
  });
  assert.equal(fixture.result.outcome, 'needs-human');
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'red',
    'green',
    'reviewer',
    'implementer-fix',
    'needs-human',
  ]);
  const [fix] = fixActions(fixture);
  assert.equal(fix?.outcome, 'integrity-violation');
  assert.deepEqual(fix!.integrityViolations, [
    { worktree: fixture.worktree, surface: 'committed tests', before: null, after: ['test/adds.test.mjs'] },
  ]);
});

// A Ticket whose behaviour main already has: red needs no test and green changes nothing (#490, Q2 A).
test(
  'golden: a green that commits nothing ends at needs-human with nothing-to-publish, ' +
    'pushing no branch and opening no PR',
  async (t) => {
    const fixture = await exampleRun.runExample(t, {
      baseFiles: { ...exampleRun.ADD, ...exampleRun.ADDS_TEST },
      responses: {
        [call('red', 1, 'red')]: { files: {}, response: exampleRun.noTestResponse() },
        [call('green', 1, 'green')]: { files: {}, response: exampleRun.greenResponse() },
      },
    });
    assert.equal(fixture.result.outcome, 'needs-human');
    assert.deepEqual(goldenRun.fullTrace(fixture), [
      'baseline/setup/r0/a1/ok',
      'baseline/test/r0/a1/ok',
      'baseline ok -> red',
      'red/red/r0/a1/blocked',
      'red/red-check/r0/a1/no-test',
      'red no-test -> green',
      'green/green/r0/a1/ok',
      'green/test/r0/a1/ok',
      'green/commit/r0/a1/ok',
      'green/push/r0/a1/nothing-to-publish',
      'green nothing-to-publish -> needs-human',
      'needs-human/end-comment/r0/a1/ok',
      'needs-human/end-label/r0/a1/ok',
    ]);
    const reason = goldenRun.terminalReasonOf(fixture);
    assert.equal(reason.outcome, 'nothing-to-publish');
    assert.deepEqual(reason.decidedBy, { vertex: 'green', visit: 1, action: 'push', recovery: 0 });
    assert.equal(
      reason.text,
      'Nothing to publish: the branch has no change from main; if no change was needed, `gg work done 15 --close`.',
    );
    const ticketEnd = fullTerminalReason.ticketEnds(fixture.commonDir, fixture.executionRecord.execution).at(-1);
    assert.equal(ticketEnd?.error, null, 'no fault');
    assert.deepEqual(
      fixture.gh.calls.filter(({ args }) => args[0] === 'pr' && args[1] === 'create'),
      [],
      'no gh pr create',
    );
    assert.equal(await fixture.fakeGit!.git.remoteSha(fixture.mainRoot, golden.BRANCH), null, 'no branch pushed');
  },
);
