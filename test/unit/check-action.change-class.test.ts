import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as checkAction from '../../lib/check-action.ts';
import type * as procedures from '../../lib/procedures.ts';
import * as record from '../../lib/record.ts';
import type * as visit from '../../lib/visit.ts';
import type * as visitScope from '../../lib/visit-scope.ts';
import * as support from '../support/execution-context.ts';
import * as fakeGitModule from '../support/fake-git.ts';
import * as ownerBatchFlow from '../support/owner-batch-flow.ts';
import * as reviewFixFlow from '../support/review-fix-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// The change-class Check (#785 Q2 B): the class of what the worktree changed since a commit an input names, from path
// rules the repository declares, with the commit it was measured from in its evidence.

const SIZE = {
  id: 'size',
  do: 'check',
  kind: 'change-class',
  since: 'inputs.lastRead',
  classes: [
    { name: 'docs', paths: ['docs/**'] },
    { name: 'logic', paths: [] },
    { name: 'risky', paths: ['lib/git*'] },
  ],
  otherwise: 'logic',
};

// A Ticket's branch at the base commit, on the fake git, its files written and committed as a person or an Agent would.
async function branchOf(t: TestContext) {
  const fake = fakeGitModule.fakeGit();
  const { mainRoot, base } = fake.init(tempDirectory.tempDirectory(t, 'gg-class-'), {
    files: { 'README.md': 'one\n', 'lib/git.ts': 'one\n', '.gitignore': 'dist/\n' },
  });
  const worktree = join(dirname(mainRoot), 'ticket');
  await fake.git.ensureWorktree({ mainRoot, path: worktree, branch: 'ticket/1-a', base: 'main' });
  const write = (path: string, directory = worktree) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), 'changed\n');
  };
  return {
    fake,
    mainRoot,
    base,
    worktree,
    write,
    commits(path: string) {
      write(path);
      return fake.commit(worktree, path);
    },
  };
}

// SIZE's run in `branch`'s worktree, its Visit's lastRead `lastRead`.
async function sized(t: TestContext, branch: Awaited<ReturnType<typeof branchOf>>, lastRead?: string) {
  const { context, executionRecord } = await support.executionContext(t);
  Object.assign(executionRecord, { worktree: branch.worktree });
  executionRecord.configurationSnapshot = {
    inputs: { ...(lastRead && { lastRead: { value: lastRead } }) },
  } as unknown as visit.ConfigurationSnapshot;
  // The context's locks and integrity hold this same git.
  Object.assign(context.git, branch.fake.git);
  Object.assign(context, { base: 'main' });
  const state = {
    recovery: 0,
    call: null,
    runs: new Map(),
    checks: new Map(),
    checkFollows: true,
  } as unknown as visitScope.RunningVisit;
  await checkAction.check(context, {
    actionIdentity: { vertex: 'size', visit: 1, procedure: 'size', action: 'size', recovery: 0 },
    action: SIZE as unknown as procedures.Action,
    state,
  });
  const { evidence, output } = executionRecord.outputs.find(({ action }) => action === 'size')?.value ?? {};
  return {
    state: state.checks.get('size')!.state,
    recoverable: state.runs.get('size')!.recoverable,
    ...(evidence && { class: evidence.class, commit: evidence.commit, paths: evidence.output.split('\n').sort() }),
    ...(output !== undefined && { output }),
  };
}

const PASSED = { state: 'passed', recoverable: false };

test('the class is of what changed since the commit its input names, which its evidence gives', async (t) => {
  const branch = await branchOf(t);
  branch.commits('lib/git.ts');
  const lastRead = branch.commits('lib/add.ts');
  branch.commits('docs/a.md');

  assert.deepEqual(await sized(t, branch, lastRead), {
    ...PASSED,
    class: 'docs',
    commit: lastRead,
    paths: ['docs/a.md'],
  });
});

// origin's base moves on under the branch, and what it changed there is no change of the branch.
test("with no earlier Visit the class is of what the branch changed since it left origin's base", async (t) => {
  const branch = await branchOf(t);
  branch.commits('docs/a.md');
  branch.write('lib/git.ts', branch.mainRoot);
  branch.fake.commit(branch.mainRoot, 'elsewhere');
  await branch.fake.git.push(branch.mainRoot, 'main');

  assert.deepEqual(await sized(t, branch), { ...PASSED, class: 'docs', commit: branch.base, paths: ['docs/a.md'] });
});

test('changes not yet committed count: an edited, a new and a deleted file, but no ignored one', async (t) => {
  const branch = await branchOf(t);
  const lastRead = branch.commits('docs/a.md');
  branch.write('README.md');
  branch.write('docs/new.md');
  branch.write('dist/git.js');
  rmSync(join(branch.worktree, 'lib', 'git.ts'));

  assert.deepEqual(await sized(t, branch, lastRead), {
    ...PASSED,
    class: 'risky',
    commit: lastRead,
    paths: ['README.md', 'docs/new.md', 'lib/git.ts'],
  });
});

// Never a light class: what the last Visit read cannot be told from what it did not. The Agent cannot mend it.
test("a commit no longer in the branch's history, or gone from git, fails the Check for good", async (t) => {
  const branch = await branchOf(t);
  const rewritten = branch.commits('docs/a.md');
  branch.fake.amend(branch.worktree, 'rewritten');
  const gone = 'f'.repeat(40);

  for (const commit of [rewritten, gone])
    assert.deepEqual(await sized(t, branch, commit), {
      state: 'failed',
      recoverable: false,
      output: `${commit} is no longer in the branch's history, so what changed since it cannot be told.`,
    });
});

const { answer } = reviewFixFlow;
const SIZED_FLOW = {
  procedures: {
    size: { actions: [SIZE], passed: [{ when: { 'size.evidence.class': 'docs' }, outcome: 'light' }] },
  },
  vertices: {
    fix: { use: 'implementer', procedure: 'fix', route: { ok: 'size' } },
    size: {
      procedure: 'size',
      inputs: reviewFixFlow.LAST_READ,
      route: { light: 'review', ok: { end: 'needs-human' } },
    },
  },
};

// Finding origin's base ends the Check's own busy bracket, and other Tickets' Integrity Assertions read an idle
// worktree.
test('the worktree is busy while a Check with no since reads what changed in it', async (t) => {
  const { inputs: _, ...unread } = SIZED_FLOW.vertices.size;
  const size = { ...SIZED_FLOW.procedures.size, actions: [{ ...SIZE, since: undefined }] };
  const fixture = reviewFixFlow.reviewFixRun(
    t,
    {
      ...answer('review', 1, 'changes'),
      ...answer('fix', 1, 'ok', { 'docs/a.md': 'one\n' }),
      ...answer('review', 2, 'ok'),
    },
    { procedures: { size }, vertices: { ...SIZED_FLOW.vertices, size: unread } },
  );
  const { git } = fixture.options.deps;
  const reads: [string, boolean][] = [];
  const noted = (verb: 'mergeBase' | 'changedSince' | 'untrackedPaths') => {
    const read = git[verb] as (...given: unknown[]) => Promise<unknown>;
    const noting = (...given: unknown[]) => {
      const { configurationSnapshot, activity } = record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!;
      if (configurationSnapshot?.vertex === 'size') reads.push([verb, activity.busy]);
      return read(...given);
    };
    return { [verb]: noting };
  };
  fixture.options.deps.git = { ...git, ...noted('mergeBase'), ...noted('changedSince'), ...noted('untrackedPaths') };
  await ownerBatchFlow.ran(fixture);

  assert.deepEqual(new Set(reads.map(([verb]) => verb)), new Set(['mergeBase', 'changedSince', 'untrackedPaths']));
  assert.deepEqual(
    reads.filter(([, busy]) => !busy),
    [],
  );
});

test('a route matches on the class of what each fix changed since the review before it', async (t) => {
  const fixture = reviewFixFlow.reviewFixRun(
    t,
    {
      ...answer('review', 1, 'changes'),
      ...answer('fix', 1, 'ok', { 'docs/a.md': 'one\n' }),
      ...answer('review', 2, 'changes'),
      ...answer('fix', 2, 'ok', { 'lib/b.ts': 'two\n' }),
      ...answer('review', 3, 'ok'),
    },
    SIZED_FLOW,
  );
  await ownerBatchFlow.ran(fixture);

  const { outputs } = record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!;
  assert.deepEqual(
    outputs
      .filter(({ vertex, action }) => vertex === action)
      .map(({ vertex, visit: number, value: { evidence } }) =>
        evidence ? `${vertex} ${number} ${evidence.class as string}: ${evidence.output}` : `${vertex} ${number}`,
      ),
    ['review 1', 'fix 1', 'size 1 docs: docs/a.md', 'review 2', 'fix 2', 'size 2 logic: lib/b.ts'],
  );
});
