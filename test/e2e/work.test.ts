import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as addSuite from '../support/add-suite.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as runFixture from '../support/run-fixture.ts';

// Resume requires a clean worktree, so a person's uncommitted work is never run over. Real git and integrity, since
// only they see a file a person changed and did not commit.
test('gg work resume refuses a worktree with uncommitted changes and keeps the record', async (t) => {
  const responses = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: goldenRun.greenWrites({
      'lib/add.mjs': goldenRun.WRONG_ADD,
    }),
  };
  const fixture = runFixture.fixture(t, { responses, git: 'real', integrity: 'real' });
  fixture.options.deps.exec = addSuite.addSuite({ worktree: fixture.worktree, checksSum: true });
  await run.runTarget(fixture.options);
  const before = record.load(fixture.commonDir, 'ticket', runFixture.TICKET);
  assert.equal(before?.state, 'fault', 'the first Run stops at green');
  writeFileSync(join(fixture.worktree, 'lib', 'add.mjs'), goldenRun.RIGHT_ADD);
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.match(String(result?.error), /is not clean; commit or discard its changes first/);
  assert.deepEqual(record.load(fixture.commonDir, 'ticket', runFixture.TICKET), before, 'the record is kept');
});

// #685: over an unresolved merge integrity's snapshot cannot write a tree, so resume names the merge and its paths
// rather than showing git's raw `a.txt: unmerged` (Q1 A), and leaves the merge, the branch and the record as they were.
test('gg work resume over an unresolved merge names the merge and keeps the repository and the record', async (t) => {
  const { sh } = await import('../support/git-shell.ts');
  const { runTarget } = await import('../../lib/run.ts');
  const responses = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: goldenRun.greenWrites({
      'lib/add.mjs': goldenRun.WRONG_ADD,
    }),
  };
  const fixture = runFixture.fixture(t, { responses, git: 'real', integrity: 'real' });
  fixture.options.deps.exec = addSuite.addSuite({ worktree: fixture.worktree, checksSum: true });
  await runTarget(fixture.options);
  const before = record.load(fixture.commonDir, 'ticket', runFixture.TICKET);
  assert.equal(before?.state, 'fault', 'the first Run stops at green');
  // Row 6 of #675's probe table: an unresolved merge of a.txt plus an untracked u.txt.
  const { worktree } = fixture;
  const branch = sh(worktree, 'rev-parse', '--abbrev-ref', 'HEAD');
  writeFileSync(join(worktree, 'a.txt'), 'base\n');
  sh(worktree, 'add', 'a.txt');
  sh(worktree, 'commit', '-q', '-m', 'base');
  sh(worktree, 'switch', '-q', '-c', 'side-685');
  writeFileSync(join(worktree, 'a.txt'), 'side\n');
  sh(worktree, 'add', 'a.txt');
  sh(worktree, 'commit', '-q', '-m', 'side');
  sh(worktree, 'switch', '-q', branch);
  writeFileSync(join(worktree, 'a.txt'), 'ours\n');
  sh(worktree, 'add', 'a.txt');
  sh(worktree, 'commit', '-q', '-m', 'ours');
  assert.throws(() => sh(worktree, 'merge', '-q', '--no-edit', 'side-685'), 'the merge conflicts');
  writeFileSync(join(worktree, 'u.txt'), 'untracked\n');
  const status = sh(worktree, 'status', '--porcelain');
  assert.match(status, /^UU a\.txt$/m);
  assert.match(status, /^\?\? u\.txt$/m);
  const head = sh(worktree, 'rev-parse', 'HEAD');
  const [result] = await runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.match(
    String(result?.error),
    /has an unresolved merge \(a\.txt\); resolve or abort it, then commit or discard its changes first/,
  );
  assert.equal(sh(worktree, 'status', '--porcelain'), status, 'the merge and the untracked file are kept');
  assert.equal(sh(worktree, 'rev-parse', 'HEAD'), head, 'the branch is kept');
  assert.deepEqual(record.load(fixture.commonDir, 'ticket', runFixture.TICKET), before, 'the record is kept');
});
