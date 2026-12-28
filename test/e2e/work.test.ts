import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as closeOut from '../../lib/close-out.ts';
import * as exec from '../../lib/exec.ts';
import * as gitModule from '../../lib/git.ts';
import * as gitRemoval from '../../lib/git-removal.ts';
import * as gitRescue from '../../lib/git-rescue.ts';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as addSuite from '../support/add-suite.ts';
import * as childExit from '../support/child-exit.ts';
import * as fakeGh from '../support/fake-gh.ts';
import type * as ggOverOwnerBatch from '../support/gg-over-owner-batch.ts';
import * as gitShell from '../support/git-shell.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as mergedTicket from '../support/merged-ticket.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as tempDirectory from '../support/temp-directory.ts';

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

// #685: over an unresolved merge integrity's snapshot cannot write a tree, so resume names the merge and lists its
// paths one per line, uncapped (A1), rather than showing git's raw `a.txt: unmerged` (Q1 A), and leaves the merge, the
// branch and the record as they were.
test('gg work resume over an unresolved merge names the merge and keeps the repository and the record', async (t) => {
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
  // Row 6 of #675's probe table, an unresolved merge plus an untracked u.txt, over two files so the list shows.
  const { worktree } = fixture;
  const branch = gitShell.sh(worktree, 'rev-parse', '--abbrev-ref', 'HEAD');
  const commitBoth = (content: string, message: string) => {
    writeFileSync(join(worktree, 'a.txt'), content);
    writeFileSync(join(worktree, 'b.txt'), content);
    gitShell.sh(worktree, 'add', 'a.txt', 'b.txt');
    gitShell.sh(worktree, 'commit', '-q', '-m', message);
  };
  commitBoth('base\n', 'base');
  gitShell.sh(worktree, 'switch', '-q', '-c', 'side-685');
  commitBoth('side\n', 'side');
  gitShell.sh(worktree, 'switch', '-q', branch);
  commitBoth('ours\n', 'ours');
  assert.throws(() => gitShell.sh(worktree, 'merge', '-q', '--no-edit', 'side-685'), 'the merge conflicts');
  writeFileSync(join(worktree, 'u.txt'), 'untracked\n');
  const status = gitShell.sh(worktree, 'status', '--porcelain');
  assert.match(status, /^UU a\.txt$/m);
  assert.match(status, /^UU b\.txt$/m);
  assert.match(status, /^\?\? u\.txt$/m);
  const head = gitShell.sh(worktree, 'rev-parse', 'HEAD');
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  const error = String(result?.error);
  assert.match(error, /has an unresolved merge; resolve or abort it, then commit or discard its changes first\./);
  assert.match(error, /Conflicted paths:\na\.txt\nb\.txt$/, 'one path per line, uncapped');
  assert.equal(gitShell.sh(worktree, 'status', '--porcelain'), status, 'the merge and the untracked file are kept');
  assert.equal(gitShell.sh(worktree, 'rev-parse', 'HEAD'), head, 'the branch is kept');
  assert.deepEqual(record.load(fixture.commonDir, 'ticket', runFixture.TICKET), before, 'the record is kept');
});

// The close-out's rules are in test/unit/work.close-out.test.ts; this is its wiring to git itself (#825).
test('gg work done closes out a merged Ticket and leaves nothing of it in git', async (t) => {
  const source = await mergedTicket.withRescues(t, { git: 'real' });
  const refusal = await work.done(mergedTicket.doneOptions(source)).then(
    () => null,
    (err: Error) => err.message,
  );
  assert.equal(refusal, null);
  assert.equal(record.load(source.commonDir, 'ticket', runFixture.TICKET)?.state, 'done');
  assert.equal(existsSync(source.worktree), false);
  assert.equal(source.worktrees(), 1, 'git lists the main checkout alone');
  assert.equal(gitShell.sh(source.mainRoot, 'for-each-ref', 'refs/heads/ticket', 'refs/gg'), '');
});

// The real git with `during` called once, before the `nth` git command that its close-out verbs run. It leaves out gg's
// first check, which deletes nothing and is most of the time: the removal checks again what it deletes.
function racingGit(nth: number, during: () => void) {
  const ran = { commands: 0 };
  const runGit: gitModule.Runner['runGit'] = (args, options = {}) => {
    ran.commands += 1;
    if (ran.commands === nth) during();
    return exec.run('git', args, options);
  };
  const runner: gitModule.Runner = {
    runGit,
    git: async (args, cwd, options = {}) => (await runGit(args, { ...options, cwd })).stdout.trim(),
    listPaths: async (args, cwd, options = {}) =>
      (await runGit(args, { ...options, cwd })).stdout.split('\0').filter(Boolean),
  };
  return {
    ...gitModule.createGit(),
    ...gitRescue.rescueVerbs(runner),
    ...gitRemoval.removalVerbs(runner, (removal) => removal()),
    removalLoss: () => Promise.resolve(null),
  };
}

// What each of `refs` that is there holds.
const heldBy = (mainRoot: string, refs: string[]) =>
  new Map(
    gitShell
      .sh(mainRoot, 'for-each-ref', '--format=%(refname) %(objectname)', ...refs)
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ') as [string, string]),
  );
const pointAt = (mainRoot: string, refs: [string, string][]) => {
  const input = refs.map(([ref, commit]) => `update ${ref} ${commit}\n`).join('');
  gitShell.sh(mainRoot, 'update-ref', '--stdin', { input });
};

// What someone does while gg closes the Ticket out, given the refs gg deletes. `act` gives the check that what it made
// is not lost, or null once what it would be done to is gone from its place.
type Merged = Awaited<ReturnType<typeof mergedTicket.withRescues>>;
const LATE: { late: string; act: (source: Merged, refs: string[]) => ((printed: string) => boolean) | null }[] = [
  {
    late: 'commit put on its branch or a Rescue Ref just before any of its git commands',
    act: ({ mainRoot }, refs) => {
      const moved = [...heldBy(mainRoot, refs).keys()];
      if (moved.length === 0) return null;
      const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
      const parent = moved[0] as string;
      const late = gitShell.sh(mainRoot, ...author, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'late');
      pointAt(
        mainRoot,
        moved.map((ref) => [ref, late]),
      );
      return (printed) => {
        const held = heldBy(mainRoot, moved);
        // gg prints the commit a Rescue Ref holds before it deletes the ref, and never one of the branch's.
        return moved.every((ref) => held.get(ref) === late || printed.includes(`git update-ref ${ref} ${late} `));
      };
    },
  },
  {
    late: 'file put in its worktree just before a git command, until its folder is moved aside',
    act: ({ worktree }) => {
      const file = join(worktree, 'mine.txt');
      if (!existsSync(worktree)) return null;
      writeFileSync(file, 'mine');
      return () => existsSync(file);
    },
  },
];

// gg judges the worktree and the refs, then deletes them, and someone may act at any moment between. So the act comes
// before each git command of the close-out in turn, whichever they are; the file's act stops once gg has moved the
// worktree's folder aside, so a file put in the moved folder is not covered. This holds that nothing is lost, and not
// that a refusal changes nothing: a commit made while the removal waits is kept on the branch, but its worktree goes
// (#835).
for (const { late, act } of LATE)
  test(`gg work done loses no ${late}`, async (t) => {
    const source = await mergedTicket.withRescues(t, { git: 'real' });
    const { commonDir, mainRoot, worktree } = source;
    const ticket = record.load(commonDir, 'ticket', runFixture.TICKET)!;
    const refs = [gitModule.branchRef(ticket.branch), ...Object.keys(source.rescues)];
    const before = [...heldBy(mainRoot, refs)];
    const lost: string[] = [];
    for (let nth = 1; ; nth += 1) {
      const acted: { isKept: ReturnType<typeof act> } = { isKept: null };
      const git = racingGit(nth, () => (acted.isKept = act(source, refs)));
      const printed: string[] = [];
      const answer = await closeOut
        .closeOut(ticket, {
          deps: { ...source.deps, git, locks },
          commonDir,
          cwd: mainRoot,
          log: (line) => printed.push(line),
        })
        .catch((err: Error) => err.message);
      if (!acted.isKept) {
        assert.ok(nth > 1, 'someone acted before the first git command');
        assert.equal(answer, 7, 'with nothing left to act on, gg closes the Ticket out');
        break;
      }
      if (!acted.isKept(printed.join('\n'))) lost.push(`before git command ${nth}: ${answer}`);
      // The Ticket as it was, for the next command.
      pointAt(mainRoot, before);
      rmSync(join(worktree, 'mine.txt'), { force: true });
      if (!existsSync(worktree)) gitShell.sh(mainRoot, 'worktree', 'add', '-qf', worktree, ticket.branch);
    }
    assert.deepEqual(lost, []);
  });

// #712: an owner who changes their mind before gg run takes the Decision, each step a gg command (bin/gg.ts) on real
// git, the State Database and the locks. The owner answers `unclear`, which would ask again without a review, then
// changes it to `again`, which goes back to review. `steps` names each command after the first gg run and first answer.
async function changedMind(
  t: TestContext,
  steps: (newReply: string) => string[][],
  { flowName = 'default', run = ['run', '15'] } = {},
) {
  const root = tempDirectory.tempDirectory(t, 'gg-work-');
  const replyFile = (name: string, text: string) => {
    writeFileSync(join(root, name), text);
    return join(root, name);
  };
  const first = ['work', 'approve', '15', 'unclear', '--reply-file', replyFile('old.md', 'The old reply.')];
  const commands = [run, first, ...steps(replyFile('new.md', 'The new reply.'))];
  const helper = fileURLToPath(new URL('../support/gg-over-owner-batch.ts', import.meta.url));
  const child = spawn(process.execPath, [helper, flowName, JSON.stringify(commands)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
  });
  const { code, err, stdout } = await childExit.exitOf(child);
  assert.equal(code, 0, err);
  const parts = stdout!.split('\0');
  const results = commands.map((_, index) => ({
    printed: parts[index * 2]!,
    after: JSON.parse(parts[index * 2 + 1]!) as ggOverOwnerBatch.After,
  }));
  const [asked, answered, ...rest] = results;
  assert.deepEqual(asked?.after.decisions, [], err);
  assert.ok(answered?.after.labels.includes('gg:decide:ask:unclear'), `the first answer is given: ${err}`);
  return { results: rest, err };
}

const NEW_ANSWER = [{ decision: { outcome: 'again', actor: fakeGh.GG_LOGIN, reply: 'The new reply.' } }];

test('after gg work withdraw, gg run asks again, and the next gg run routes on the answer given then', async (t) => {
  const { results, err } = await changedMind(t, (newReply) => [
    ['work', 'withdraw', '15'],
    ['run', '15'],
    ['work', 'approve', '15', 'again', '--reply-file', newReply],
    ['run', '15'],
  ]);
  const [withdrawn, askedAgain, , routed] = results;
  assert.deepEqual(askedAgain?.after.decisions, [], `the withdrawn answer is not taken: ${err}`);
  assert.ok(askedAgain.after.labels.includes('gg:await:ask'), 'the Ticket waits for an answer again');
  assert.match(askedAgain.printed, /R1: the name add/, 'the owner sees the batch again');
  assert.match(withdrawn!.printed, /gg:decide:ask:unclear/, 'it prints the answer it took back');
  assert.deepEqual(routed?.after.decisions, NEW_ANSWER, 'only the new answer is taken, with its own reply');
  assert.equal(routed.after.reviewVisits, 2, '`again` goes back to review');
  assert.deepEqual(
    results.map(({ after }) => after.exitCode),
    [0, 0, 0, 0],
    err,
  );
});

// A repository may declare no Flow named default, so that each new Ticket's gg run names one. --replace takes no
// --flow, and a gg run that refuses the missing default would lose the old answer.
for (const [where, flow] of [
  ['', {}],
  [' in a repository with no default Flow', { flowName: 'batch', run: ['run', '15', '--flow', 'batch'] }],
] as [string, { flowName?: string; run?: string[] }][])
  test(`after gg work approve --replace, the next gg run routes on the new answer alone${where}`, async (t) => {
    const { results, err } = await changedMind(
      t,
      (newReply) => [
        ['work', 'approve', '15', 'again', '--replace', '--reply-file', newReply],
        flow.run ?? ['run', '15'],
      ],
      flow,
    );
    const [replaced, routed] = results;
    assert.deepEqual(routed?.after.decisions, NEW_ANSWER, `only the new answer is taken, with its own reply: ${err}`);
    assert.equal(routed.after.reviewVisits, 2, '`again` goes back to review');
    assert.deepEqual(replaced?.after.decisions, [], 'gg run inside --replace takes no Decision');
    assert.match(replaced.printed, /R1: the name add/, 'the owner sees the new request');
    assert.match(replaced.printed, /gg:decide:ask:unclear/, 'it prints the answer it took back');
    assert.deepEqual([replaced.after.exitCode, routed.after.exitCode], [0, 0], err);
  });
