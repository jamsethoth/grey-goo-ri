import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as record from '../../lib/record.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as keys from '../support/keys.ts';
import * as ownerBatchFlow from '../support/owner-batch-flow.ts';
import * as reviewFixFlow from '../support/review-fix-flow.ts';
import * as runFixture from '../support/run-fixture.ts';

// A later review's Brief shows what changed since the last review beside the whole branch diff (#785).

const { answer } = reviewFixFlow;
const BRIEF = 'WHOLE\n{{diff}}\n{{#diffSince}}\nSINCE\n{{diffSince}}\n{{/diffSince}}\n';
// The review's call ends the Ticket with no answer.
const unanswered = (visit: number): fakeHarness.ScriptedResponses => ({
  [keys.responseKey({ vertex: 'review', visit, action: 'review' })]: {
    files: {},
    response: null,
    failure: { failureClass: 'unknown', retryAfterMs: null },
  },
});

const reviewed = (t: TestContext, responses: fakeHarness.ScriptedResponses) =>
  reviewFixFlow.reviewFixRun(t, responses, { brief: BRIEF });

// The files each diff of the review's Brief at `visit` shows.
function shown(fixture: runFixture.RunFixture, visit: number) {
  const [whole, since = ''] = ownerBatchFlow.briefs(fixture, visit)[0]!.split('SINCE\n');
  const files = (diff: string) => [...diff.matchAll(/^diff --git a\/(\S+)/gm)].map(([, path]) => path);
  return { whole: files(whole!), since: files(since) };
}

// A person's commit in the Ticket's worktree, outside gg.
function personCommits(fixture: runFixture.RunFixture, path: string) {
  mkdirSync(dirname(join(fixture.worktree, path)), { recursive: true });
  writeFileSync(join(fixture.worktree, path), 'mine\n');
  fixture.fakeGit!.commit(fixture.worktree, 'person');
}

const ONE_FIX = { ...answer('review', 1, 'changes'), ...answer('fix', 1, 'ok', { 'docs/a.md': 'one\n' }) };

test('each later review shows the diff since the review before it beside the whole one, the first none', async (t) => {
  const fixture = reviewed(t, {
    ...ONE_FIX,
    ...answer('review', 2, 'changes'),
    ...answer('fix', 2, 'ok', { 'lib/b.ts': 'two\n' }),
    ...answer('review', 3, 'ok'),
  });
  await ownerBatchFlow.ran(fixture);

  assert.deepEqual(
    [shown(fixture, 1), shown(fixture, 2), shown(fixture, 3)],
    [
      { whole: [], since: [] },
      { whole: ['docs/a.md'], since: ['docs/a.md'] },
      { whole: ['docs/a.md', 'lib/b.ts'], since: ['lib/b.ts'] },
    ],
  );
});

test("a review resumed after one that answered shows only a person's commit since it", async (t) => {
  const fixture = reviewed(t, { ...ONE_FIX, ...answer('review', 2, 'blocked'), ...answer('review', 3, 'ok') });
  await ownerBatchFlow.ran(fixture);
  personCommits(fixture, 'lib/person.ts');
  await ownerBatchFlow.ran(fixture, { vertex: 'review' });

  assert.deepEqual(shown(fixture, 3), { whole: ['docs/a.md', 'lib/person.ts'], since: ['lib/person.ts'] });
});

test('a review resumed after one that gave no answer shows the diff since the last that did', async (t) => {
  const fixture = reviewed(t, {
    ...ONE_FIX,
    ...answer('review', 2, 'changes'),
    ...answer('fix', 2, 'ok', { 'lib/b.ts': 'two\n' }),
    ...unanswered(3),
    ...answer('review', 4, 'ok'),
  });
  await ownerBatchFlow.ran(fixture);
  personCommits(fixture, 'lib/person.ts');
  await ownerBatchFlow.ran(fixture, { vertex: 'review' });

  assert.deepEqual(shown(fixture, 4), {
    whole: ['docs/a.md', 'lib/b.ts', 'lib/person.ts'],
    since: ['lib/b.ts', 'lib/person.ts'],
  });
});

// Git deletes a replaced commit once its reflog entry expires, and a Brief that failed on one would stop every resume.
test('a review after one whose start commit git has since deleted shows only the whole diff', async (t) => {
  const fixture = reviewed(t, { ...ONE_FIX, ...answer('review', 2, 'blocked'), ...answer('review', 3, 'ok') });
  const { deps } = fixture.options;
  const integrity = deps.integrity!;
  const takeBaseline: typeof integrity.takeBaseline = async (options) => {
    const baseline = await integrity.takeBaseline(options);
    // The second review's is the third call.
    return fixture.harness.calls.length === 2 ? { ...baseline, head: 'f'.repeat(40) } : baseline;
  };
  deps.integrity = { ...integrity, takeBaseline };
  await ownerBatchFlow.ran(fixture);
  deps.integrity = integrity;
  await ownerBatchFlow.ran(fixture, { vertex: 'review' });

  assert.deepEqual(shown(fixture, 3), { whole: ['docs/a.md'], since: [] });
});

// The last review read a commit an amend then replaced, so all the branch holds past their common commit is unread.
test('a branch rewritten past the last review shows the diff since the two part', async (t) => {
  const fixture = reviewed(t, { ...ONE_FIX, ...answer('review', 2, 'blocked'), ...answer('review', 3, 'ok') });
  await ownerBatchFlow.ran(fixture);
  fixture.fakeGit!.amend(fixture.worktree, 'rewritten');
  await ownerBatchFlow.ran(fixture, { vertex: 'review' });

  assert.deepEqual(shown(fixture, 3), { whole: ['docs/a.md'], since: ['docs/a.md'] });
});

// Other Tickets' Integrity Assertions read an idle worktree.
test('the worktree is busy while a Brief reads its diffs', async (t) => {
  const fixture = reviewed(t, { ...ONE_FIX, ...answer('review', 2, 'ok') });
  const { git } = fixture.options.deps;
  const reads: [string, boolean][] = [];
  const noted = (verb: 'mergeBase' | 'branchDiff') => {
    const read = git[verb] as (...given: unknown[]) => Promise<unknown>;
    const noting = (...given: unknown[]) => {
      const { activity } = record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!;
      reads.push([verb, activity.busy]);
      return read(...given);
    };
    return { [verb]: noting };
  };
  fixture.options.deps.git = { ...git, ...noted('mergeBase'), ...noted('branchDiff') };
  await ownerBatchFlow.ran(fixture);

  // One whole diff a review, and the second's diff since.
  assert.deepEqual(reads, [
    ['branchDiff', true],
    ['branchDiff', true],
    ['mergeBase', true],
    ['branchDiff', true],
  ]);
});
