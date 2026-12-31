import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as procedures from '../../lib/procedures.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as ownerBatchFlow from '../support/owner-batch-flow.ts';
import type * as runFixture from '../support/run-fixture.ts';

// A later review's Brief shows what changed since the last review beside the whole branch diff (#785).

const RESPONSE = procedures.object({
  claim: { type: 'string', enum: ['ok', 'changes', 'blocked'] },
  summary: procedures.STRING,
});
const FIXED = procedures.object({ claim: { type: 'string', enum: ['ok'] }, summary: procedures.STRING });
const BRIEF = 'WHOLE\n{{diff}}\n{{#diffSince}}\nSINCE\n{{diffSince}}\n{{/diffSince}}\n';
const PROCEDURES = {
  review: {
    access: 'read-only',
    claimTokens: { ok: { requires: [] }, changes: { requires: [] }, blocked: { stop: true } },
    actions: [
      { id: 'review', do: 'agent', brief: 'review.md', schema: 'review.schema.json', since: 'inputs.lastRead' },
    ],
    passed: [{ when: { claim: 'changes' }, outcome: 'changes' }],
  },
  fix: {
    claimTokens: { ok: { requires: ['answered'] } },
    actions: [
      { id: 'fix', do: 'agent', brief: 'fix.md', schema: 'fix.schema.json' },
      { id: 'answered', do: 'check', kind: 'response', field: 'claim', is: 'ok' },
      { id: 'commit', do: 'commit', type: 'fix' },
    ],
  },
};
const FLOW = {
  actionCap: 100,
  ticket: {
    entry: 'review',
    routes: { '*': { end: 'needs-human' } },
    vertices: {
      review: {
        use: 'reviewer',
        procedure: 'review',
        inputs: { lastRead: { from: 'review.review.startCommit', optional: true } },
        route: { ok: { end: 'needs-human' }, changes: { to: 'fix', max: 9, exhausted: { end: 'needs-human' } } },
      },
      fix: { use: 'implementer', procedure: 'fix', route: { ok: 'review' } },
    },
  },
};

const answer = (vertex: string, visit: number, claim: string, files = {}): fakeHarness.ScriptedResponses => ({
  [keys.responseKey({ vertex, visit, action: vertex })]: { files, response: { claim, summary: 'Done.' } },
});
// The review's call ends the Ticket with no answer.
const unanswered = (visit: number): fakeHarness.ScriptedResponses => ({
  [keys.responseKey({ vertex: 'review', visit, action: 'review' })]: {
    files: {},
    response: null,
    failure: { failureClass: 'unknown', retryAfterMs: null },
  },
});

// `gg run` over this Flow. The fake Integrity Assertions save one fixed head for every call, so each call's baseline
// here takes the fake git's own.
function reviewed(t: TestContext, responses: fakeHarness.ScriptedResponses) {
  const fixture = ownerBatchFlow.ticketRun(t, responses);
  const { config, deps } = fixture.options;
  Object.assign(config.repository.agents, { implementer: golden.implementerAgent('reviewer.md') });
  Object.assign(config.repository, { procedures: PROCEDURES, flows: { default: FLOW } });
  Object.assign(config.files.repository!, {
    'review.md': golden.sourceFile(BRIEF),
    'fix.md': golden.sourceFile('Fix.\n'),
    'review.schema.json': golden.sourceFile(JSON.stringify(RESPONSE)),
    'fix.schema.json': golden.sourceFile(JSON.stringify(FIXED)),
  });
  const fixed = deps.integrity!;
  deps.integrity = {
    ...fixed,
    takeBaseline: async (options) => ({
      ...(await fixed.takeBaseline(options)),
      head: await deps.git.headSha(options.record.worktree),
    }),
  };
  return fixture;
}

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

// The last review read a commit an amend then replaced, so all the branch holds past their common commit is unread.
test('a branch rewritten past the last review shows the diff since the two part', async (t) => {
  const fixture = reviewed(t, { ...ONE_FIX, ...answer('review', 2, 'blocked'), ...answer('review', 3, 'ok') });
  await ownerBatchFlow.ran(fixture);
  fixture.fakeGit!.amend(fixture.worktree, 'rewritten');
  await ownerBatchFlow.ran(fixture, { vertex: 'review' });

  assert.deepEqual(shown(fixture, 3), { whole: ['docs/a.md'], since: ['docs/a.md'] });
});
