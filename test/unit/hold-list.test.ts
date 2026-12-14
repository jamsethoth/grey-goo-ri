// A hold comment whose fenced detail is a list gg builds keeps the list's head, its header and first paths, and says
// how many lines it left out, rather than losing them to the comment's output-tail cut without saying so (#694).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as commandCleanup from '../../lib/command-cleanup.ts';
import { laterRun } from '../support/approval-flow.ts';
import { loadTicket } from '../support/execution-reads.ts';
import { firstVisitWith } from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import * as heldList from '../support/held-list.ts';
import * as keys from '../support/keys.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as surfaceWords from '../support/surface-words.ts';

const PATHS = Array.from({ length: 100 }, (_, index) => `src/module-${String(index).padStart(3, '0')}/index.ts`);
// git's diff stat over PATHS, as diffSummary gives it.
const STAT = `${PATHS.map((path) => ` ${path} | 4 ++--\n`).join('')} ${PATHS.length} files changed\n`;
// The file dirtyTicket writes, which the hold's stat names as untracked.
const UNTRACKED = ' human.txt (untracked)\n';

// A fresh dirty Ticket whose git reports `conflicts` and STAT, held at admission; the hold's comment.
async function admissionHoldComment(t: Parameters<typeof runFixture.dirtyTicket>[0], conflicts: string[]) {
  const run = await import('../../lib/run.ts');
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

const UNCONFIRMED: commandCleanup.CleanupReport = {
  confirmed: false,
  survivors: [
    { pid: 4242, created: '2026-11-06T00:00:00.000Z', commandLine: 'node writer.js', error: 'still running' },
  ],
  reason: 'termination refused',
  containment: { kind: 'group', pgid: 4242 },
};
const RED_CALL = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
// Protected Files, so each changed path is a line of its own.
const WORKFLOWS = Array.from(
  { length: 150 },
  (_, index) => `.github/workflows/module-${String(index).padStart(3, '0')}.yml`,
);

// A red call held for cleanup, then 150 workflow files written and committed while the Ticket waited.
async function changedWhileHeld(t: Parameters<typeof golden.fixture>[0]) {
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith({ [RED_CALL]: { ...golden.firstVisitResponses[RED_CALL], cleanup: UNCONFIRMED } }),
  });
  const interpreter = await import('../../lib/interpreter.ts');
  await interpreter.runExecution(fixture.options);
  for (const path of WORKFLOWS) fixture.fakeIntegrity!.write(fixture.worktree, path);
  fixture.fakeIntegrity!.commit(fixture.worktree);
  const result = await laterRun(fixture);
  assert.equal(result.held, true);
  const held = fixture.gh.comments.filter((comment) => comment.body.includes('changed while the Ticket waited'));
  assert.equal(held.length, 1, 'the hold comment');
  return { fixture, body: held[0]!.body };
}

const { head, index, protected: protectedWords } = surfaceWords.SURFACE_WORDS;

test('a changed-while-held hold names each surface in words, not its code name (#694)', async (t) => {
  const { fixture } = await changedWhileHeld(t);
  const { text } = loadTicket(fixture).terminalReason!;
  assert.ok(text.includes(`${head} and ${index} and ${protectedWords} changed while the Ticket waited`), text);
  assert.ok(!text.includes('head and index'), text);
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a changed-while-held hold's long list keeps its first lines, each surface in words, and says how many more (#694)", async (t) => {
  const { body } = await changedWhileHeld(t);
  const lines = [`${head} moved`, `${index} moved`, ...WORKFLOWS.map((path) => `${protectedWords}: ${path}`)];
  heldList.assertHeadKept(body, lines);
  assert.ok(!body.includes(WORKFLOWS.at(-1)!), 'not the last path');
});
