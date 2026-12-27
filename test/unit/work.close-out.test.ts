// gg work done over a ready-for-qa Ticket whose PR a person merged (#825): it ends in done, and its worktree, branch
// and Rescue Refs are removed, or nothing at all changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import type * as runContext from '../../lib/run-context.ts';
import * as work from '../../lib/work.ts';
import * as doneOrigins from '../support/done-origins.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as mergedTicket from '../support/merged-ticket.ts';
import * as runFixture from '../support/run-fixture.ts';

type Merged = Awaited<ReturnType<typeof mergedTicket.withRescues>>;
const { BRANCH, TICKET } = runFixture;
const { NOTHING_LEFT } = mergedTicket;

const loaded = ({ commonDir }: Merged) => record.load(commonDir, 'ticket', TICKET)!;
// The text gg work done refuses or fails with, or 'closed out' when it does neither.
const answerOf = (source: mergedTicket.Source, options: Parameters<typeof mergedTicket.doneOptions>[1] = {}) =>
  work.done(mergedTicket.doneOptions(source, options)).then(
    () => 'closed out',
    (err: Error) => err.message,
  );

test('gg work done ends a ready-for-qa Ticket whose PR is merged in done and keeps its record', async (t) => {
  const source = await mergedTicket.withRescues(t);
  const { execution, pr } = loaded(source);
  assert.equal(await answerOf(source), 'closed out');
  const after = loaded(source);
  assert.deepEqual({ execution: after.execution, pr: after.pr, state: after.state }, { execution, pr, state: 'done' });
  assert.deepEqual(after.terminalReason?.decidedBy, { human: fakeGh.HUMAN_LOGIN });
  assert.deepEqual([...source.gh.labels], ['gg:state:done'], 'done replaces ready-for-qa');
  assert.ok(source.gh.closed.has(TICKET), 'the issue, which the merge left open here, is closed');
});

test('gg work done says a merged Ticket ended because its PR is merged, not by hand', async (t) => {
  const source = await mergedTicket.withRescues(t);
  assert.equal(await answerOf(source), 'closed out');
  const comment = source.comments().at(-1)!;
  assert.match(comment, /octo-human/);
  assert.match(comment, /PR #7 is merged/);
  assert.doesNotMatch(comment, /by hand/);
});

// A Ticket that stopped and a person finished keeps its worktree, branch and Rescue Refs, which may be the only copy of
// its work (#133, #825 Q2 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work done removes a ready-for-qa Ticket's worktree, branch and Rescue Refs, and no other origin's", async (t) => {
  for (const [origin, build] of Object.entries(doneOrigins.ORIGINS)) {
    const source = await build(t);
    await mergedTicket.prIn(source, 'MERGED');
    const rescues = await mergedTicket.leaveRescues(source);
    const before = await mergedTicket.onMachine(source, rescues);
    assert.equal(await answerOf(source), 'closed out', origin);
    const after = await mergedTicket.onMachine(source, rescues);
    assert.deepEqual(after, origin === 'ready-for-qa' ? NOTHING_LEFT : before, origin);
  }
});

// --close is for a Ticket that needed no change, so it never closes one out whose PR is not merged.
for (const [pr, reason] of [
  ['OPEN', /^PR #7 of Ticket 15 is open; merge it first/],
  ['CLOSED', /^PR #7 of Ticket 15 was closed unmerged/],
  [null, /^Ticket 15 has no PR/],
] as const)
  for (const close of [false, true])
    // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
    test(`gg work done${close ? ' --close' : ''} refuses a ready-for-qa Ticket with ${pr ?? 'no'} PR and changes nothing`, async (t) => {
      const source = await mergedTicket.withRescues(t, { pr });
      const before = await mergedTicket.everything(source, source.rescues);
      const answer = await answerOf(source, { close });
      assert.match(answer, reason);
      assert.doesNotMatch(answer, /--close/, 'it does not advise a flag that helps nothing here');
      assert.deepEqual(await mergedTicket.everything(source, source.rescues), before);
    });

const AGAIN = 'run gg work done 15 again';
// The Ticket's worktree removed by hand, with git's entry for it.
async function removeByHand({ worktree, mainRoot, deps }: Merged) {
  rmSync(worktree, { recursive: true, force: true });
  await deps.git.pruneWorktrees(mainRoot);
}
const lateCommit = ({ worktree, fakeGit }: Merged) => {
  writeFileSync(join(worktree, 'late.txt'), 'late\n');
  fakeGit!.commit(worktree, 'Late');
};
const uncommitted = ({ worktree }: Merged) => [
  `${worktree} has uncommitted changes`,
  'discard them, or save them on another branch',
  AGAIN,
];
const unmerged = () => [`${BRANCH} has commits its merged PR #7 lacks`, 'save them on another branch', AGAIN];
const notItsWorktree = ({ worktree }: Merged) => [`${worktree} is not a worktree on ${BRANCH}`, AGAIN];

// What a person may have left that closing out would lose or break (Q3 A), and what the refusal says of it.
const LEFTOVERS: { left: string; leave: (source: Merged) => unknown; says: (source: Merged) => string[] }[] = [
  {
    left: 'an untracked file',
    leave: ({ worktree }) => writeFileSync(join(worktree, 'mine.txt'), 'mine\n'),
    says: uncommitted,
  },
  {
    left: 'a changed file',
    leave: ({ worktree }) => writeFileSync(join(worktree, 'lib', 'add.mjs'), '// mine\n'),
    says: uncommitted,
  },
  { left: 'a commit the merged PR lacks', leave: lateCommit, says: unmerged },
  {
    left: 'a commit the merged PR lacks and no worktree',
    leave: async (source) => {
      lateCommit(source);
      await removeByHand(source);
    },
    says: unmerged,
  },
  {
    left: 'a commit on no branch',
    leave: (source) => {
      source.fakeGit!.detach(source.worktree);
      lateCommit(source);
    },
    says: notItsWorktree,
  },
  {
    left: 'its worktree on another branch',
    leave: ({ worktree, fakeGit }) => fakeGit!.branch(worktree, 'side'),
    says: notItsWorktree,
  },
  {
    left: "a folder of a person's own in place of its worktree",
    leave: async (source) => {
      await removeByHand(source);
      mkdirSync(source.worktree);
      writeFileSync(join(source.worktree, 'mine.txt'), 'mine\n');
    },
    says: notItsWorktree,
  },
  {
    left: 'its branch checked out in another worktree',
    leave: async (source) => {
      await removeByHand(source);
      const { root, mainRoot, deps } = source;
      const path = join(root, 'wt', 'elsewhere');
      await deps.git.ensureWorktree({ mainRoot, path, branch: BRANCH, base: 'main' });
    },
    says: () => [`${BRANCH} is checked out in `, '/wt/elsewhere', AGAIN],
  },
  {
    left: 'its branch checked out in the main checkout',
    leave: async (source) => {
      await removeByHand(source);
      source.fakeGit!.branch(source.mainRoot, BRANCH);
    },
    says: () => [`${BRANCH} is checked out in `, '/main', AGAIN],
  },
  {
    left: "a merged PR whose head gg cannot get to check the branch's commits against",
    leave: ({ gh }) => (gh.prs.get(BRANCH)!.headRefOid = '1'.repeat(40)),
    says: () => ['refs/pull/7/head'],
  },
];
for (const { left, leave, says } of LEFTOVERS)
  test(`gg work done refuses a merged Ticket that has ${left}, names it and changes nothing`, async (t) => {
    const source = await mergedTicket.withRescues(t);
    await leave(source);
    const before = await mergedTicket.everything(source, source.rescues);
    const answer = await answerOf(source);
    const unsaid = says(source).filter((words) => !answer.includes(words));
    assert.deepEqual(unsaid, [], `the refusal says each: ${answer}`);
    // A commit on the branch only leads to the next refusal.
    assert.doesNotMatch(answer, /\bcommit (?:them|it|or)\b/);
    assert.deepEqual(await mergedTicket.everything(source, source.rescues), before);
  });

// The refusals compare this snapshot, so one that damaged what it protects must change it.
test("everything of a Ticket changes with a file's content, the index, a worktree's path and a comment", async (t) => {
  const source = await mergedTicket.withRescues(t);
  const { root, mainRoot, worktree, gh, deps } = source;
  const mine = join(worktree, 'mine.txt');
  writeFileSync(mine, 'mine\n');
  const other = (name: string) =>
    deps.git.ensureWorktree({ mainRoot, path: join(root, 'wt', name), branch: 'ticket/5-title', base: 'main' });
  await other('here');
  const changes: [string, () => unknown][] = [
    ['a file emptied', () => writeFileSync(mine, '')],
    ['a file staged', () => deps.git.stageAll(worktree)],
    [
      'a worktree at another path',
      async () => {
        rmSync(join(root, 'wt', 'here'), { recursive: true, force: true });
        await deps.git.pruneWorktrees(mainRoot);
        await other('there');
      },
    ],
    ['a comment rewritten', () => (gh.comments[0]!.body = 'rewritten')],
  ];
  for (const [name, change] of changes) {
    const before = await mergedTicket.everything(source, source.rescues);
    await change();
    assert.notDeepEqual(await mergedTicket.everything(source, source.rescues), before, name);
  }
});

test('gg work done closes the Ticket out once the person has dealt with what it refused for', async (t) => {
  const source = await mergedTicket.withRescues(t);
  writeFileSync(join(source.worktree, 'mine.txt'), 'mine\n');
  assert.match(await answerOf(source), /uncommitted changes/);
  rmSync(join(source.worktree, 'mine.txt'));
  assert.equal(await answerOf(source), 'closed out');
  assert.equal(loaded(source).state, 'done');
  assert.deepEqual(await mergedTicket.onMachine(source, source.rescues), NOTHING_LEFT);
});

// Tickets merged before gg could close one out had their worktrees and branches removed by hand. No verb but the ones
// under test deletes a ref, so git's answer that there is none stands in for a person's deletes.
test('gg work done closes out a merged Ticket whose worktree, branch and Rescue Refs are already gone', async (t) => {
  const source = await mergedTicket.withRescues(t);
  await removeByHand(source);
  source.deps.git = {
    ...source.deps.git,
    refTarget: async () => null,
    deleteRef: (_cwd, ref) => Promise.reject(new Error(`${ref} is already gone`)),
  };
  const logged: string[] = [];
  assert.equal(await answerOf(source, { log: (line) => logged.push(line) }), 'closed out');
  assert.equal(loaded(source).state, 'done');
  assert.deepEqual(logged, [], 'no Rescue Ref is said to be deleted');
});

test('gg work done drops the entry git keeps of a worktree folder a person deleted', async (t) => {
  const source = await mergedTicket.withRescues(t);
  rmSync(source.worktree, { recursive: true, force: true });
  assert.equal(await answerOf(source), 'closed out');
  assert.deepEqual(await mergedTicket.onMachine(source, source.rescues), NOTHING_LEFT);
});

// The worktree goes first, so a folder another program holds, or one a person locked, stops gg before anything is gone.
test('gg work done that cannot remove the worktree leaves the Ticket whole and says to run it again', async (t) => {
  const source = await mergedTicket.withRescues(t);
  const before = await mergedTicket.everything(source, source.rescues);
  const inUse = `${source.worktree} is in use by another program`;
  source.deps.git = { ...source.deps.git, removeWorktree: () => Promise.reject(new Error(inUse)) };
  const answer = await answerOf(source);
  assert.ok(answer.includes(inUse), answer);
  assert.ok(answer.includes(AGAIN), answer);
  assert.deepEqual(await mergedTicket.everything(source, source.rescues), before);
});

// gg checks the worktree, then may wait for the repo lock, so the removal checks again what it is about to delete.
test('gg work done keeps a file that appears in the worktree while the removal waits', async (t) => {
  const source = await mergedTicket.withRescues(t);
  const { git } = source.deps;
  const waiting: { everything?: unknown } = {};
  source.deps.git = {
    ...git,
    removeWorktree: async (...args) => {
      writeFileSync(join(source.worktree, 'mine.txt'), 'mine\n');
      waiting.everything = await mergedTicket.everything(source, source.rescues);
      await git.removeWorktree(...args);
    },
  };
  const answer = await answerOf(source);
  assert.ok(answer.includes(`${source.worktree} has uncommitted changes`), answer);
  assert.ok(answer.includes(AGAIN), answer);
  assert.equal(loaded(source).state, 'ready-for-qa');
  assert.deepEqual(await mergedTicket.everything(source, source.rescues), waiting.everything);
});

// The Ticket's git with its `failing`th removal failing, as git or the disk would, before it removes anything.
function failingRemoval(git: runContext.RunGit, failing: number): runContext.RunGit {
  const removals = { made: 0 };
  const count = () => {
    removals.made += 1;
    if (removals.made === failing) throw new Error(`removal ${failing} failed`);
  };
  return {
    ...git,
    removeWorktree: async (...args) => {
      count();
      await git.removeWorktree(...args);
    },
    deleteRef: async (...args) => {
      count();
      await git.deleteRef(...args);
    },
  };
}

for (const failing of [1, 2, 3, 4])
  // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
  test(`gg work done whose removal ${failing} of 4 failed leaves the Ticket ready-for-qa, and the next one finishes`, async (t) => {
    const source = await mergedTicket.withRescues(t);
    const { git } = source.deps;
    source.deps.git = failingRemoval(git, failing);
    const answer = await answerOf(source);
    assert.ok(answer.includes(`removal ${failing} failed`), answer);
    assert.ok(answer.includes(AGAIN), answer);
    assert.equal(loaded(source).state, 'ready-for-qa');
    assert.deepEqual([...source.gh.labels], ['gg:state:ready-for-qa']);
    source.deps.git = git;
    assert.equal(await answerOf(source), 'closed out');
    assert.equal(loaded(source).state, 'done');
    assert.deepEqual(await mergedTicket.onMachine(source, source.rescues), NOTHING_LEFT);
  });

// A Rescue Ref can hold a person's own edit (Q5 A), and once it is gone only the printed line names its commit. The
// next gg work done finds no ref to name, so the lines cannot wait for GitHub.
test('gg work done prints the git command that restores each Rescue Ref, though GitHub then fails', async (t) => {
  const source = await mergedTicket.withRescues(t);
  const failing = runFixture.failComment(source);
  const logged: string[] = [];
  const log = (line: string) => logged.push(line);
  // The failed comment's own lines are logged too.
  const printed = () => logged.flatMap((line) => /git update-ref \S+ \S+/.exec(line)?.[0] ?? []).sort();
  await answerOf(source, { log });
  const commands = Object.entries(source.rescues).map(([ref, commit]) => `git update-ref ${ref} ${commit}`);
  assert.deepEqual(printed(), commands.sort());
  failing.on = false;
  assert.equal(await answerOf(source, { log }), 'closed out');
  assert.equal(printed().length, 2, 'the next one has none left to print');
});

test("gg work done keeps another Ticket's Rescue Ref", async (t) => {
  const source = await mergedTicket.withRescues(t);
  const { git } = source.deps;
  const other = `refs/gg/rescue/${'b'.repeat(64)}`;
  const commit = await git.headSha(source.worktree);
  await git.createRef(source.mainRoot, other, commit);
  assert.equal(await answerOf(source), 'closed out');
  assert.equal(await git.refTarget(source.mainRoot, other), commit);
});

// gg work done is handed git with no lock around its writes, and another Ticket's gg run may be writing to the same
// repository. prHolds is a write too: it fetches a PR's head that this machine lacks. So is removalLoss, which writes
// the worktree's files as objects to compare them.
test('gg work done makes each of its git writes under the repo lock', async (t) => {
  const source = await mergedTicket.withRescues(t);
  const { git } = source.deps;
  const writes: string[] = [];
  const locking = async (verb: string) => {
    const free = await locks.tryAcquire(source.commonDir, 'repo');
    if (free) await locks.release(free);
    writes.push(`${verb} ${free ? 'unlocked' : 'locked'}`);
  };
  source.deps.git = {
    ...git,
    removalLoss: async (...args) => {
      await locking('removalLoss');
      return git.removalLoss(...args);
    },
    prHolds: async (...args) => {
      await locking('prHolds');
      return git.prHolds(...args);
    },
    removeWorktree: async (...args) => {
      await locking('removeWorktree');
      await git.removeWorktree(...args);
    },
    deleteRef: async (...args) => {
      await locking('deleteRef');
      await git.deleteRef(...args);
    },
  };
  assert.equal(await answerOf(source), 'closed out');
  const verbs = ['deleteRef', 'prHolds', 'removalLoss', 'removeWorktree'];
  assert.deepEqual(
    [...new Set(writes)].sort(),
    verbs.map((verb) => `${verb} locked`),
  );
});
