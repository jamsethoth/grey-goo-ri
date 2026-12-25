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
import * as keptText from '../support/kept-text.ts';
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

// A fresh dirty Ticket whose git reports `conflicts` and STAT, held at admission; the hold's comment, and what the file
// it names keeps.
async function admissionHoldComment(t: TestContext, conflicts: string[]) {
  const { runFixture: fixture } = await runFixture.dirtyTicket(t, false);
  const git = fixture.options.deps.git;
  git.conflictedPaths = async () => conflicts;
  git.diffSummary = async () => STAT;
  await run.runTarget(fixture.options);
  const comments = fixture.comments();
  assert.equal(comments.length, 1, 'the hold comment');
  return { body: comments[0]!, kept: keptText.keptText(comments[0]!, fixture.commonDir) };
}

// A fresh dirty Ticket whose git reports these paths and no diff stat, held at admission; the hold's comment. Integrity
// reads untracked paths with options and keeps the fake's answer, so the worktree is still dirty.
async function heldPathsComment(t: TestContext, { conflicts = [] as string[], untracked = [] as string[] }) {
  const { runFixture: fixture } = await runFixture.dirtyTicket(t, false);
  const git = fixture.options.deps.git;
  const { untrackedPaths } = git;
  git.conflictedPaths = async () => conflicts;
  git.diffSummary = async () => '';
  git.untrackedPaths = async (cwd, options) => (options ? untrackedPaths(cwd, options) : untracked);
  git.statusPaths = async () => ({ untracked, changed: conflicts });
  await run.runTarget(fixture.options);
  const comments = fixture.comments();
  assert.equal(comments.length, 1, 'the hold comment');
  return comments[0]!;
}

// The detail is fenced, so `*` and `_` are no emphasis there, and the list under it names each path in a code span.
test('a dirty-worktree hold shows a path holding * and _ only inside its fences (#687)', async (t) => {
  const path = '*bold*_it_.txt';
  const lines = (await heldPathsComment(t, { untracked: [path] })).split('\n');
  assert.deepEqual(heldList.fencedLines(lines.join('\n')), [`${path} (untracked)`]);
  assert.deepEqual(
    lines.filter((line) => line.includes(path)),
    [`${path}, untracked`, `${path} (untracked)`],
  );
});

test("a dirty-worktree hold's untracked path holding a line ending keeps its one line, quoted (#687)", async (t) => {
  const body = await heldPathsComment(t, { untracked: ['x\n# injected heading', 'plain.txt'] });
  assert.match(body, /uncommitted changes the Execution Record does not account for/);
  assert.deepEqual(heldList.fencedLines(body), ['"x\\n# injected heading" (untracked)', ' plain.txt (untracked)']);
});

test("a merge-conflict hold's conflicted path holding a line ending keeps its one line, quoted (#687)", async (t) => {
  const body = await heldPathsComment(t, { conflicts: ['c\nd.txt', 'plain.txt'] });
  assert.match(body, /merge conflict/);
  assert.deepEqual(heldList.fencedLines(body), ['Conflicted paths:', '"c\\nd.txt"', 'plain.txt']);
});

// The merge-conflict hold's fenced lines: the header and the first 60 paths fit, and at the end 41 stat lines, the
// stat's total and human.txt; 40 paths, the blank line and 59 stat lines do not.
const CONFLICT_HELD = [
  'Conflicted paths:',
  'src/module-000/index.ts',
  'src/module-001/index.ts',
  'src/module-002/index.ts',
  'src/module-003/index.ts',
  'src/module-004/index.ts',
  'src/module-005/index.ts',
  'src/module-006/index.ts',
  'src/module-007/index.ts',
  'src/module-008/index.ts',
  'src/module-009/index.ts',
  'src/module-010/index.ts',
  'src/module-011/index.ts',
  'src/module-012/index.ts',
  'src/module-013/index.ts',
  'src/module-014/index.ts',
  'src/module-015/index.ts',
  'src/module-016/index.ts',
  'src/module-017/index.ts',
  'src/module-018/index.ts',
  'src/module-019/index.ts',
  'src/module-020/index.ts',
  'src/module-021/index.ts',
  'src/module-022/index.ts',
  'src/module-023/index.ts',
  'src/module-024/index.ts',
  'src/module-025/index.ts',
  'src/module-026/index.ts',
  'src/module-027/index.ts',
  'src/module-028/index.ts',
  'src/module-029/index.ts',
  'src/module-030/index.ts',
  'src/module-031/index.ts',
  'src/module-032/index.ts',
  'src/module-033/index.ts',
  'src/module-034/index.ts',
  'src/module-035/index.ts',
  'src/module-036/index.ts',
  'src/module-037/index.ts',
  'src/module-038/index.ts',
  'src/module-039/index.ts',
  'src/module-040/index.ts',
  'src/module-041/index.ts',
  'src/module-042/index.ts',
  'src/module-043/index.ts',
  'src/module-044/index.ts',
  'src/module-045/index.ts',
  'src/module-046/index.ts',
  'src/module-047/index.ts',
  'src/module-048/index.ts',
  'src/module-049/index.ts',
  'src/module-050/index.ts',
  'src/module-051/index.ts',
  'src/module-052/index.ts',
  'src/module-053/index.ts',
  'src/module-054/index.ts',
  'src/module-055/index.ts',
  'src/module-056/index.ts',
  'src/module-057/index.ts',
  'src/module-058/index.ts',
  'src/module-059/index.ts',
  '[... 100 lines, 2968 characters left out',
  ' src/module-059/index.ts | 4 ++--',
  ' src/module-060/index.ts | 4 ++--',
  ' src/module-061/index.ts | 4 ++--',
  ' src/module-062/index.ts | 4 ++--',
  ' src/module-063/index.ts | 4 ++--',
  ' src/module-064/index.ts | 4 ++--',
  ' src/module-065/index.ts | 4 ++--',
  ' src/module-066/index.ts | 4 ++--',
  ' src/module-067/index.ts | 4 ++--',
  ' src/module-068/index.ts | 4 ++--',
  ' src/module-069/index.ts | 4 ++--',
  ' src/module-070/index.ts | 4 ++--',
  ' src/module-071/index.ts | 4 ++--',
  ' src/module-072/index.ts | 4 ++--',
  ' src/module-073/index.ts | 4 ++--',
  ' src/module-074/index.ts | 4 ++--',
  ' src/module-075/index.ts | 4 ++--',
  ' src/module-076/index.ts | 4 ++--',
  ' src/module-077/index.ts | 4 ++--',
  ' src/module-078/index.ts | 4 ++--',
  ' src/module-079/index.ts | 4 ++--',
  ' src/module-080/index.ts | 4 ++--',
  ' src/module-081/index.ts | 4 ++--',
  ' src/module-082/index.ts | 4 ++--',
  ' src/module-083/index.ts | 4 ++--',
  ' src/module-084/index.ts | 4 ++--',
  ' src/module-085/index.ts | 4 ++--',
  ' src/module-086/index.ts | 4 ++--',
  ' src/module-087/index.ts | 4 ++--',
  ' src/module-088/index.ts | 4 ++--',
  ' src/module-089/index.ts | 4 ++--',
  ' src/module-090/index.ts | 4 ++--',
  ' src/module-091/index.ts | 4 ++--',
  ' src/module-092/index.ts | 4 ++--',
  ' src/module-093/index.ts | 4 ++--',
  ' src/module-094/index.ts | 4 ++--',
  ' src/module-095/index.ts | 4 ++--',
  ' src/module-096/index.ts | 4 ++--',
  ' src/module-097/index.ts | 4 ++--',
  ' src/module-098/index.ts | 4 ++--',
  ' src/module-099/index.ts | 4 ++--',
  ' 100 files changed',
  ' human.txt (untracked)',
];

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a merge-conflict hold's long list keeps its header, first and last lines and counts the rest (#694)", async (t) => {
  const { body, kept } = await admissionHoldComment(t, PATHS);
  assert.match(body, /merge conflict/);
  assert.deepEqual(heldList.cutLines(body), CONFLICT_HELD);
  assert.ok(kept.includes(STAT.trim()), 'the file it names keeps the whole list (#774)');
});

// The dirty-worktree hold's fenced lines: the first 43 stat lines fit, the first without its leading space, and at the
// end 41, the stat's total and human.txt; 16 stat lines do not.
const DIRTY_HELD = [
  'src/module-000/index.ts | 4 ++--',
  ' src/module-001/index.ts | 4 ++--',
  ' src/module-002/index.ts | 4 ++--',
  ' src/module-003/index.ts | 4 ++--',
  ' src/module-004/index.ts | 4 ++--',
  ' src/module-005/index.ts | 4 ++--',
  ' src/module-006/index.ts | 4 ++--',
  ' src/module-007/index.ts | 4 ++--',
  ' src/module-008/index.ts | 4 ++--',
  ' src/module-009/index.ts | 4 ++--',
  ' src/module-010/index.ts | 4 ++--',
  ' src/module-011/index.ts | 4 ++--',
  ' src/module-012/index.ts | 4 ++--',
  ' src/module-013/index.ts | 4 ++--',
  ' src/module-014/index.ts | 4 ++--',
  ' src/module-015/index.ts | 4 ++--',
  ' src/module-016/index.ts | 4 ++--',
  ' src/module-017/index.ts | 4 ++--',
  ' src/module-018/index.ts | 4 ++--',
  ' src/module-019/index.ts | 4 ++--',
  ' src/module-020/index.ts | 4 ++--',
  ' src/module-021/index.ts | 4 ++--',
  ' src/module-022/index.ts | 4 ++--',
  ' src/module-023/index.ts | 4 ++--',
  ' src/module-024/index.ts | 4 ++--',
  ' src/module-025/index.ts | 4 ++--',
  ' src/module-026/index.ts | 4 ++--',
  ' src/module-027/index.ts | 4 ++--',
  ' src/module-028/index.ts | 4 ++--',
  ' src/module-029/index.ts | 4 ++--',
  ' src/module-030/index.ts | 4 ++--',
  ' src/module-031/index.ts | 4 ++--',
  ' src/module-032/index.ts | 4 ++--',
  ' src/module-033/index.ts | 4 ++--',
  ' src/module-034/index.ts | 4 ++--',
  ' src/module-035/index.ts | 4 ++--',
  ' src/module-036/index.ts | 4 ++--',
  ' src/module-037/index.ts | 4 ++--',
  ' src/module-038/index.ts | 4 ++--',
  ' src/module-039/index.ts | 4 ++--',
  ' src/module-040/index.ts | 4 ++--',
  ' src/module-041/index.ts | 4 ++--',
  ' src/module-042/index.ts | 4 ++--',
  '[... 16 lines, 545 characters left out',
  ' src/module-059/index.ts | 4 ++--',
  ' src/module-060/index.ts | 4 ++--',
  ' src/module-061/index.ts | 4 ++--',
  ' src/module-062/index.ts | 4 ++--',
  ' src/module-063/index.ts | 4 ++--',
  ' src/module-064/index.ts | 4 ++--',
  ' src/module-065/index.ts | 4 ++--',
  ' src/module-066/index.ts | 4 ++--',
  ' src/module-067/index.ts | 4 ++--',
  ' src/module-068/index.ts | 4 ++--',
  ' src/module-069/index.ts | 4 ++--',
  ' src/module-070/index.ts | 4 ++--',
  ' src/module-071/index.ts | 4 ++--',
  ' src/module-072/index.ts | 4 ++--',
  ' src/module-073/index.ts | 4 ++--',
  ' src/module-074/index.ts | 4 ++--',
  ' src/module-075/index.ts | 4 ++--',
  ' src/module-076/index.ts | 4 ++--',
  ' src/module-077/index.ts | 4 ++--',
  ' src/module-078/index.ts | 4 ++--',
  ' src/module-079/index.ts | 4 ++--',
  ' src/module-080/index.ts | 4 ++--',
  ' src/module-081/index.ts | 4 ++--',
  ' src/module-082/index.ts | 4 ++--',
  ' src/module-083/index.ts | 4 ++--',
  ' src/module-084/index.ts | 4 ++--',
  ' src/module-085/index.ts | 4 ++--',
  ' src/module-086/index.ts | 4 ++--',
  ' src/module-087/index.ts | 4 ++--',
  ' src/module-088/index.ts | 4 ++--',
  ' src/module-089/index.ts | 4 ++--',
  ' src/module-090/index.ts | 4 ++--',
  ' src/module-091/index.ts | 4 ++--',
  ' src/module-092/index.ts | 4 ++--',
  ' src/module-093/index.ts | 4 ++--',
  ' src/module-094/index.ts | 4 ++--',
  ' src/module-095/index.ts | 4 ++--',
  ' src/module-096/index.ts | 4 ++--',
  ' src/module-097/index.ts | 4 ++--',
  ' src/module-098/index.ts | 4 ++--',
  ' src/module-099/index.ts | 4 ++--',
  ' 100 files changed',
  ' human.txt (untracked)',
];

test("a dirty-worktree hold's long diff stat keeps its first and last lines and counts the rest (#694)", async (t) => {
  const { body, kept } = await admissionHoldComment(t, []);
  assert.match(body, /uncommitted changes the Execution Record does not account for/);
  assert.deepEqual(heldList.cutLines(body), DIRTY_HELD);
  assert.ok(kept.includes(STAT.trim()), 'the file it names keeps the whole list (#774)');
});
