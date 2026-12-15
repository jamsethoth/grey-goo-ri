import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as effectErrors from '../../lib/effect-errors.ts';
import * as run from '../../lib/run.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as executionContext from '../support/execution-context.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as heldList from '../support/held-list.ts';
import * as keys from '../support/keys.ts';
import * as runFixture from '../support/run-fixture.ts';

const { IN_PROGRESS_LABEL } = executionContext;
const greenKey = (visit: number) => keys.responseKey({ vertex: 'green', visit, action: 'green' });
const greenClaims = (claim: string) => ({
  files: {},
  response: { ...golden.greenResponse, claim, diagnosis: 'The Ticket cannot be done as written.' },
});

// A Run in which gg exits once the State Label of `end` is complete in the write-ahead log, before the end is saved.
async function exitsAfterLabel(t: TestContext, fixture: runFixture.RunFixture, end: string, resume?: string) {
  const restarted = caseDatabase.onSave(t, (next) => {
    if ('execution' in next && next.state === end) throw new effectErrors.CrashError('gg exits here');
  });
  await run.runTarget({ ...fixture.options, ...(resume && { resume: { vertex: resume } }) });
  restarted();
  const { state, execution, writeAheadLog } = executionReads.loadTicket(fixture);
  assert.equal(state, 'active', 'the end is not saved');
  assert.deepEqual(
    writeAheadLog.slice(-1).map(({ step, effect }) => `${step} ${effect}`),
    ['complete label'],
    'its label is complete',
  );
  assert.deepEqual([...fixture.gh.labels], [`gg:state:${end}`], 'and on the issue');
  return runFixture.endsOf(fixture, execution).length;
}

// The next Run lands the end, with one more ticket_end and its State Label alone.
async function assertFinished(fixture: runFixture.RunFixture, end: string, endsBefore: number) {
  await run.runTarget(fixture.options);
  const { state, execution } = executionReads.loadTicket(fixture);
  assert.equal(state, end);
  assert.equal(runFixture.endsOf(fixture, execution).length, endsBefore + 1, 'the next Run lands the end');
  assert.deepEqual([...fixture.gh.labels], [`gg:state:${end}`], 'its State Label alone');
}

const ENDS = [
  { end: 'ready-for-qa', responses: golden.firstVisitResponses },
  { end: 'needs-replan', responses: { ...golden.firstVisitResponses, [greenKey(1)]: greenClaims('misscoped') } },
  { end: 'needs-human', responses: { ...golden.firstVisitResponses, [greenKey(1)]: greenClaims('blocked') } },
];
for (const { end, responses } of ENDS)
  test(`a ${end} cut off after its label is finished with that State Label alone (#656)`, async (t) => {
    const fixture = runFixture.fixture(t, { responses });
    await assertFinished(fixture, end, await exitsAfterLabel(t, fixture, end));
  });

// A Ticket blocked at green, whose second green Visit, after a person's gg work resume, passes.
async function blockedAtGreen(t: TestContext) {
  const fixture = runFixture.fixture(t, {
    responses: {
      ...golden.firstVisitResponses,
      [greenKey(1)]: greenClaims('blocked'),
      [greenKey(2)]: goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD }),
    },
  });
  await run.runTarget(fixture.options);
  assert.deepEqual([...fixture.gh.labels], ['gg:state:needs-human'], 'the first Run stops it');
  return fixture;
}

test("a resumed Ticket's end cut off after its label is finished with that State Label alone (#656)", async (t) => {
  const fixture = await blockedAtGreen(t);
  await assertFinished(fixture, 'ready-for-qa', await exitsAfterLabel(t, fixture, 'ready-for-qa', 'green'));
});

// The write-ahead log still holds the complete label of the stop the person resumed from.
test('a Ticket handed back with gg work resume shows in-progress while it runs (#656)', async (t) => {
  const fixture = await blockedAtGreen(t);
  const { run: harnessRun } = fixture.harness;
  const shown: string[][] = [];
  fixture.harness.run = async (call, hooks) => {
    shown.push([...fixture.gh.labels]);
    return harnessRun(call, hooks);
  };
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.deepEqual(shown, [[IN_PROGRESS_LABEL]], "at the resumed green Visit's one call");
  assert.deepEqual([...fixture.gh.labels], ['gg:state:ready-for-qa']);
});

const PATHS = Array.from({ length: 100 }, (_, index) => `src/module-${String(index).padStart(3, '0')}/index.ts`);
// git's diff stat over PATHS, as diffSummary gives it.
const STAT = `${PATHS.map((path) => ` ${path} | 4 ++--\n`).join('')} ${PATHS.length} files changed\n`;
// The file dirtyTicket writes, which the hold's stat names as untracked.
const UNTRACKED = ' human.txt (untracked)\n';

// A fresh dirty Ticket whose git reports `conflicts` and STAT, held at admission; the hold's comment.
async function admissionHoldComment(t: TestContext, conflicts: string[]) {
  const { runFixture: fixture } = await runFixture.dirtyTicket(t, false);
  const git = fixture.options.deps.git;
  git.conflictedPaths = async () => conflicts;
  git.diffSummary = async () => STAT;
  await run.runTarget(fixture.options);
  const comments = fixture.comments();
  assert.equal(comments.length, 1, 'the hold comment');
  return comments[0]!;
}

test("a merge-conflict hold's long list keeps its header and first paths and says how many more (#694)", async (t) => {
  const body = await admissionHoldComment(t, PATHS);
  assert.match(body, /merge conflict/);
  const detail = `Conflicted paths:\n${PATHS.join('\n')}\n\n${STAT}${UNTRACKED}`;
  heldList.assertHeadKept(body, detail.trim().split('\n'));
  const shown = heldList.fencedLines(body);
  assert.equal(shown[0], 'Conflicted paths:');
  assert.equal(shown[1], PATHS[0]);
});

test("a dirty-worktree hold's long diff stat keeps its first lines and says how many more (#694)", async (t) => {
  const body = await admissionHoldComment(t, []);
  assert.match(body, /uncommitted changes the Execution Record does not account for/);
  heldList.assertHeadKept(body, `${STAT}${UNTRACKED}`.trim().split('\n'));
  assert.equal(heldList.fencedLines(body)[0], `${PATHS[0]} | 4 ++--`);
});
