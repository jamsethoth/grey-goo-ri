// lib/git.ts's verbs for closing out a merged Ticket (#825), run against real git and the fake: whether the PR holds
// the branch's commits, and the removal of a worktree, a branch and a Rescue Ref. What the fake cannot model runs on
// real git alone, at the end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as exec from '../../../lib/exec.ts';
import * as gitModule from '../../../lib/git.ts';
import * as gitRemoval from '../../../lib/git-removal.ts';
import * as paths from '../../../lib/paths.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as gitShell from '../../support/git-shell.ts';
import * as gitSides from '../../support/git-sides.ts';

type Repo = gitSides.Repo;
const BRANCH = 'ticket/4-title';
const BRANCH_REF = `refs/heads/${BRANCH}`;
const RESCUE_REF = `refs/gg/rescue/${'a'.repeat(64)}`;
const GONE_REF = `refs/gg/rescue/${'c'.repeat(64)}`;

// Ticket 4's worktree, one commit past main, with that commit.
async function ticketWorktree({ git, root, mainRoot, commit }: Repo) {
  const path = join(root, 'wt', 'ticket-4');
  await git.ensureWorktree({ mainRoot, path, branch: BRANCH, base: 'main' });
  writeFileSync(join(path, 'a.txt'), 'a');
  writeFileSync(join(path, '.gitignore'), 'out/\n');
  return { path, head: commit(path, 'feat: a') };
}

// A Rescue Ref of the Ticket's, with the commit it holds, which no branch holds, and that commit's tree.
async function rescueOf({ git, mainRoot }: Repo, head: string) {
  const tree = await git.treeOf(mainRoot, head);
  const rescued = await git.rescueCommit(mainRoot, { tree, parent: head, message: 'rescue' });
  await git.createRef(mainRoot, RESCUE_REF, rescued);
  return { rescued, tree };
}

const worktreeKeys = async ({ git, mainRoot }: Repo) =>
  (await git.listWorktrees(mainRoot)).map((listed) => paths.pathKey(listed.path)).sort();
const keysOf = (...listed: string[]) => listed.map((path) => paths.pathKey(path)).sort();

for (const [name, repoOf] of gitSides.sides) {
  const contract = (title: string, run: (repo: Repo) => Promise<void>) =>
    test(`${title} (${name} git)`, async (t) => run(await repoOf(t)));

  contract(
    "removeWorktree removes a worktree's folder, ignored files too, and its entry, and no other's",
    async (repo) => {
      const { git, root, mainRoot } = repo;
      const { path, head } = await ticketWorktree(repo);
      const other = join(root, 'wt', 'ticket-5');
      await git.ensureWorktree({ mainRoot, path: other, branch: 'ticket/5-title', base: 'main' });
      mkdirSync(join(path, 'out'));
      writeFileSync(join(path, 'out', 'built.js'), 'b');

      await git.removeWorktree(mainRoot, path, BRANCH);

      assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-5'], 'nothing of the worktree is left beside it');
      assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, other));
      assert.equal(await git.branchHead(mainRoot, BRANCH), head, 'its branch is kept');
    },
  );

  contract('removeWorktree drops the entry of a worktree whose folder a person removed', async (repo) => {
    const { git, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    rmSync(path, { recursive: true, force: true });

    await git.removeWorktree(mainRoot, path, BRANCH);

    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
  });

  // A folder that is missing for now, as on a drive not plugged in, keeps its entry, which a prune would drop.
  contract('removeWorktree keeps the entry of another worktree whose folder is missing', async (repo) => {
    const { git, root, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    const other = join(root, 'wt', 'ticket-5');
    await git.ensureWorktree({ mainRoot, path: other, branch: 'ticket/5-title', base: 'main' });
    rmSync(other, { recursive: true, force: true });

    await git.removeWorktree(mainRoot, path, BRANCH);

    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, other));
  });

  contract('removalLoss and removeWorktree name a deleted file', async (repo) => {
    const { git, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    rmSync(join(path, 'a.txt'));

    await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), /has uncommitted changes/);
    assert.match(String(await git.removalLoss(mainRoot, path, BRANCH)), /has uncommitted changes/);

    assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: ['a.txt'] });
  });

  contract('removalLoss is null for a clean worktree with ignored files, and once its folder is gone', async (repo) => {
    const { git, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    mkdirSync(join(path, 'out'));
    writeFileSync(join(path, 'out', 'built.js'), 'b');

    assert.equal(await git.removalLoss(mainRoot, path, BRANCH), null);
    rmSync(path, { recursive: true, force: true });
    assert.equal(await git.removalLoss(mainRoot, path, BRANCH), null);
  });

  // The removal itself refuses too, so no caller can skip the check, and no late change slips past it.
  for (const { left, leave, says } of [
    { left: 'an untracked file', leave: () => {}, says: 'has uncommitted changes' },
    {
      left: 'a commit on no branch',
      leave: ({ detach, commit }: Repo, path: string) => {
        detach(path);
        commit(path, 'feat: mine');
      },
      says: `is not a worktree on ${BRANCH}`,
    },
  ])
    contract(`removalLoss and removeWorktree name ${left}, and the worktree stays in its place`, async (repo) => {
      const { git, root, mainRoot } = repo;
      const { path } = await ticketWorktree(repo);
      writeFileSync(join(path, 'mine.txt'), 'mine');
      leave(repo, path);
      const head = await git.headSha(path);

      await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) =>
        err.message.startsWith(`${path} ${says}`),
      );
      const loss = await git.removalLoss(mainRoot, path, BRANCH);
      assert.ok(loss?.startsWith(`${path} ${says}`), String(loss));

      assert.equal(readFileSync(join(path, 'mine.txt'), 'utf8'), 'mine');
      assert.equal(await git.headSha(path), head);
      assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-4']);
    });

  contract('removalLoss names a branch checked out in another worktree', async (repo) => {
    const { git, root, mainRoot } = repo;
    const { path, head } = await ticketWorktree(repo);
    await git.removeWorktree(mainRoot, path, BRANCH);
    const other = join(root, 'wt', 'elsewhere');
    await git.ensureWorktree({ mainRoot, path: other, branch: BRANCH, base: 'main' });

    const loss = await git.removalLoss(mainRoot, path, BRANCH);
    assert.ok(loss?.startsWith(`${BRANCH} is checked out in `) && loss.includes('/wt/elsewhere'), String(loss));

    assert.equal(await git.branchHead(mainRoot, BRANCH), head);
  });

  contract(
    'removeWorktree deletes the branch it is given with the worktree, and the Ticket can start again from main',
    async (repo) => {
      const { git, root, mainRoot } = repo;
      const { path, head } = await ticketWorktree(repo);
      const main = await git.headSha(mainRoot);

      assert.equal(git.branchRef(BRANCH), `refs/heads/${BRANCH}`);
      await git.removeWorktree(mainRoot, path, BRANCH, [{ ref: git.branchRef(BRANCH), commit: head }]);

      assert.deepEqual(readdirSync(join(root, 'wt')), []);
      assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
      assert.equal(await git.refTarget(mainRoot, `refs/heads/${BRANCH}`), null);
      await git.ensureWorktree({ mainRoot, path, branch: BRANCH, base: 'main' });
      assert.equal(await git.headSha(path), main);
    },
  );

  // gg work done prints each Rescue Ref and its commit, which is what a person needs to bring the ref back (Q5 A). A
  // worktree a person removed leaves the refs for the same call to delete.
  contract(
    'removeWorktree deletes each ref it is given and no other, also once the worktree is gone, and a commit can be ' +
      'given its ref again',
    async (repo) => {
      const { git, mainRoot } = repo;
      const { path, head } = await ticketWorktree(repo);
      const { rescued, tree } = await rescueOf(repo, head);
      const kept = `refs/gg/rescue/${'b'.repeat(64)}`;
      await git.createRef(mainRoot, kept, rescued);
      await git.removeWorktree(mainRoot, path, BRANCH);
      assert.equal(await git.branchHead(mainRoot, BRANCH), head, 'no ref is deleted unless it is given');

      await git.removeWorktree(mainRoot, path, BRANCH, [
        { ref: git.branchRef(BRANCH), commit: head },
        { ref: RESCUE_REF, commit: rescued },
      ]);

      assert.equal(await git.refTarget(mainRoot, `refs/heads/${BRANCH}`), null);
      assert.equal(await git.refTarget(mainRoot, RESCUE_REF), null);
      assert.equal(await git.refTarget(mainRoot, kept), rescued);
      assert.equal(await git.createRef(mainRoot, RESCUE_REF, rescued), true);
      assert.equal(await git.treeOf(mainRoot, RESCUE_REF), tree);
    },
  );

  // The refs go in one step or not at all, so a refusal leaves the worktree, the branch and the Rescue Ref as they
  // were (#835 Q1 B). It names each ref that no longer holds the commit given for it: the branch by its short name, any
  // other by its full name, in the order given (Q3 A, Q4 A).
  for (const { moved, stale, names } of [
    { moved: 'the branch', stale: [BRANCH_REF], names: BRANCH },
    { moved: 'a Rescue Ref', stale: [RESCUE_REF], names: RESCUE_REF },
    { moved: 'the branch and a Rescue Ref', stale: [BRANCH_REF, RESCUE_REF], names: `${BRANCH}, ${RESCUE_REF}` },
    { moved: 'a Rescue Ref that is gone', stale: [GONE_REF], names: GONE_REF },
  ])
    contract(`removeWorktree refuses when ${moved} moved, names it and changes nothing`, async (repo) => {
      const { git, root, mainRoot, commit } = repo;
      const { path, head } = await ticketWorktree(repo);
      const { rescued } = await rescueOf(repo, head);
      writeFileSync(join(path, 'late.txt'), 'late');
      const late = commit(path, 'feat: late');
      // What each ref holds now, and the commit it held before it moved; the ref that is gone held one too.
      const given = [
        { ref: BRANCH_REF, commit: late },
        { ref: RESCUE_REF, commit: rescued },
        { ref: GONE_REF, commit: rescued },
      ]
        .filter(({ ref }) => ref !== GONE_REF || stale.includes(ref))
        .map(({ ref, commit: held }) => ({ ref, commit: stale.includes(ref) ? head : held }));

      await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH, given), {
        message: `${names} moved while gg work done ran; nothing was changed`,
      });

      assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-4']);
      assert.equal(readFileSync(join(path, 'late.txt'), 'utf8'), 'late');
      assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: [] });
      assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
      assert.equal(await git.headSha(path), late);
      assert.equal(await git.branchHead(mainRoot, BRANCH), late);
      assert.equal(await git.refTarget(mainRoot, RESCUE_REF), rescued);
    });

  // The merge deletes origin's branch and a squash leaves the commits out of main, so the PR's head is what counts.
  contract(
    "prHolds is true up to the PR's head and false past it, with no fetch for a head that is here",
    async (repo) => {
      const { git, mainRoot, commit, breakOrigin } = repo;
      const { path, head } = await ticketWorktree(repo);
      const base = await git.headSha(mainRoot);
      writeFileSync(join(path, 'late.txt'), 'late');
      const late = commit(path, 'feat: late');
      breakOrigin(mainRoot);
      const pr = { number: 7, headRefOid: head };

      assert.equal(await git.prHolds(mainRoot, head, pr), true, "the PR's head");
      assert.equal(await git.prHolds(mainRoot, base, pr), true, 'a commit before it');
      assert.equal(await git.prHolds(mainRoot, late, pr), false, 'a commit the PR lacks');
    },
  );

  contract("prHolds fetches a PR's head that this machine lacks", async (repo) => {
    const { git, mainRoot, updatePr } = repo;
    const { path, head } = await ticketWorktree(repo);
    await git.push(path, BRANCH, head);
    const updated = updatePr(mainRoot, 7, head);

    assert.equal(await git.prHolds(mainRoot, head, { number: 7, headRefOid: updated }), true);
  });

  contract("prHolds throws when a PR's head is neither here nor on origin", async (repo) => {
    const { git, mainRoot } = repo;
    const { head } = await ticketWorktree(repo);

    await assert.rejects(git.prHolds(mainRoot, head, { number: 7, headRefOid: '1'.repeat(40) }), (err: Error) =>
      err.message.includes('refs/pull/7/head'),
    );
  });
}

// What the fake does not model: index flags, a folder moved aside, another process's hold on one, and links.

const mineIn = (folder: string, name = 'mine.txt') => {
  writeFileSync(join(folder, name), 'mine');
  return join(folder, name);
};
// What git's entry for the worktree and git status do not tell. `leave` gives the file a person would miss.
const UNSEEN: { left: string; leave: (path: string) => string; says: (path: string) => string }[] = [
  ...['--assume-unchanged', '--skip-worktree'].map((flag) => ({
    left: `an edit that ${flag} hides`,
    leave: (path: string) => {
      gitShell.sh(path, 'update-index', flag, 'a.txt');
      return mineIn(path, 'a.txt');
    },
    says: (path: string) => `${path} has uncommitted changes`,
  })),
  {
    left: "a person's repository in the worktree's place",
    leave: (path) => {
      rmSync(path, { recursive: true, force: true });
      mkdirSync(path);
      gitShell.sh(path, 'init', '-q', '-b', BRANCH);
      const mine = mineIn(path);
      gitShell.sh(path, 'add', '-A');
      gitShell.sh(path, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'mine');
      return mine;
    },
    says: (path) => `${path} is not a worktree on ${BRANCH}`,
  },
  {
    left: "a person's folder where the worktree would be moved",
    leave: (path) => {
      mkdirSync(`${path}.removing`);
      return mineIn(`${path}.removing`);
    },
    says: (path) => `${path}.removing is in the way of removing ${path}`,
  },
  {
    left: 'an edit in the folder a crash left moved aside',
    leave: (path) => {
      renameSync(path, `${path}.removing`);
      return mineIn(`${path}.removing`);
    },
    says: (path) => `${path}.removing has uncommitted changes`,
  },
  // gg cannot tell this folder from a person's own, so it names it for the person to delete.
  {
    left: 'the folder a crash left partly deleted',
    leave: (path) => {
      renameSync(path, `${path}.removing`);
      rmSync(join(`${path}.removing`, '.git'));
      return mineIn(`${path}.removing`);
    },
    says: (path) => `${path}.removing is not a worktree on ${BRANCH}`,
  },
];
for (const { left, leave, says } of UNSEEN)
  test(`removalLoss and removeWorktree name ${left}, and it stays where it is (real git)`, async (t) => {
    const repo = gitSides.realRepo(t);
    const { git, root, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    const mine = leave(path);
    const folders = readdirSync(join(root, 'wt'));

    await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) =>
      err.message.startsWith(says(path)),
    );
    const loss = await git.removalLoss(mainRoot, path, BRANCH);
    assert.ok(loss?.startsWith(says(path)), String(loss));

    assert.equal(readFileSync(mine, 'utf8'), 'mine');
    assert.deepEqual(readdirSync(join(root, 'wt')), folders);
    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
  });

// Changes that no file in the worktree shows: git status alone tells of the staged one, and it leaves out the others.
const NOT_IN_A_FILE: { left: string; leave: (path: string) => void }[] = [
  ...['--assume-unchanged', '--skip-worktree'].map((flag) => ({
    left: `a deletion that ${flag} hides`,
    leave: (path: string) => {
      gitShell.sh(path, 'update-index', flag, 'a.txt');
      rmSync(join(path, 'a.txt'));
    },
  })),
  {
    left: 'a staged edit whose file was put back',
    leave: (path) => {
      mineIn(path, 'a.txt');
      gitShell.sh(path, 'add', 'a.txt');
      writeFileSync(join(path, 'a.txt'), 'a');
    },
  },
];
for (const { left, leave } of NOT_IN_A_FILE)
  test(`removalLoss and removeWorktree name ${left}, and the worktree stays as it is (real git)`, async (t) => {
    const repo = gitSides.realRepo(t);
    const { git, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    leave(path);
    const kept = () => [readdirSync(path), gitShell.sh(path, 'ls-files', '-v', '--stage')];
    const before = kept();

    await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) =>
      err.message.startsWith(`${path} has uncommitted changes`),
    );
    const loss = await git.removalLoss(mainRoot, path, BRANCH);
    assert.ok(loss?.startsWith(`${path} has uncommitted changes`), String(loss));

    assert.deepEqual(kept(), before);
    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
  });

// The files a sparse checkout leaves out are missing on purpose, so they are no reason to refuse.
test('removeWorktree removes a worktree with a sparse checkout (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot } = repo;
  const { path } = await ticketWorktree(repo);
  gitShell.sh(path, 'sparse-checkout', 'set', '--no-cone', '/package.json');
  assert.equal(existsSync(join(path, 'a.txt')), false);

  assert.equal(await git.removalLoss(mainRoot, path, BRANCH), null);
  await git.removeWorktree(mainRoot, path, BRANCH);

  assert.deepEqual(readdirSync(join(root, 'wt')), []);
});

// The removal's verbs over real git, with `before` called ahead of each git command they run.
function removalOver(before: (args: string[]) => void) {
  const runGit: gitModule.Runner['runGit'] = (args, options = {}) => {
    before(args);
    return exec.run('git', args, options);
  };
  const runner: gitModule.Runner = {
    runGit,
    git: async (args, cwd, options = {}) => (await runGit(args, { ...options, cwd })).stdout.trim(),
    listPaths: async (args, cwd, options = {}) =>
      (await runGit(args, { ...options, cwd })).stdout.split('\0').filter(Boolean),
  };
  return gitRemoval.removalVerbs(runner, (work) => work());
}

// Another process can move the branch at any moment, so git itself must compare the commit as it deletes the refs, and
// the worktree must still be there to keep when git refuses (#835).
test('removeWorktree keeps the worktree and a branch that moves just before git deletes it (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot } = repo;
  const { path, head } = await ticketWorktree(repo);
  const { rescued } = await rescueOf(repo, head);
  const late = gitShell.sh(mainRoot, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'late');
  const racing = removalOver((args) => {
    if (args.includes('update-ref')) gitShell.sh(mainRoot, 'update-ref', BRANCH_REF, late);
  });
  const given = [
    { ref: BRANCH_REF, commit: head },
    { ref: RESCUE_REF, commit: rescued },
  ];

  await assert.rejects(racing.removeWorktree(mainRoot, path, BRANCH, given), {
    message: `${BRANCH} moved while gg work done ran; nothing was changed`,
  });

  assert.equal(await git.branchHead(mainRoot, BRANCH), late);
  assert.equal(await git.refTarget(mainRoot, RESCUE_REF), rescued, 'the Rescue Ref that did not move is kept too');
  assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-4']);
  assert.equal(readFileSync(join(path, 'a.txt'), 'utf8'), 'a');
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
});

// gg compares commits to tell a moved ref, and never reads git's error, so any other failure of the delete is git's
// own to tell (#835 Q3 A). Another git process's lock on the branch is one.
test("removeWorktree gives git's own error when no ref moved, and changes nothing (real git)", async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot } = repo;
  const { path, head } = await ticketWorktree(repo);
  const { rescued } = await rescueOf(repo, head);
  const lock = join(await git.commonDir(mainRoot), 'refs', 'heads', `${BRANCH}.lock`);
  mkdirSync(join(lock, '..'), { recursive: true });
  writeFileSync(lock, '');
  const given = [
    { ref: BRANCH_REF, commit: head },
    { ref: RESCUE_REF, commit: rescued },
  ];

  await assert.rejects(
    git.removeWorktree(mainRoot, path, BRANCH, given),
    (err: Error) => err.message.includes('.lock') && !err.message.includes('moved while gg work done ran'),
  );

  assert.equal(await git.branchHead(mainRoot, BRANCH), head);
  assert.equal(await git.refTarget(mainRoot, RESCUE_REF), rescued);
  assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-4']);
  assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: [] });
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
  rmSync(lock);
  await git.removeWorktree(mainRoot, path, BRANCH, given);
  assert.deepEqual(readdirSync(join(root, 'wt')), []);
  assert.equal(await git.refTarget(mainRoot, BRANCH_REF), null);
  assert.equal(await git.refTarget(mainRoot, RESCUE_REF), null);
});

// A branch can be an alias of another (git symbolic-ref), and a delete that follows the alias takes the other branch's
// name. gg makes no alias; a person can (#835 Q2 C).
test('removeWorktree deletes a branch that is an alias, and keeps the branch it names (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, mainRoot } = repo;
  const { path, head } = await ticketWorktree(repo);
  await git.removeWorktree(mainRoot, path, BRANCH);
  gitShell.sh(mainRoot, 'branch', 'renamed', head);
  gitShell.sh(mainRoot, 'update-ref', '-d', BRANCH_REF);
  gitShell.sh(mainRoot, 'symbolic-ref', BRANCH_REF, 'refs/heads/renamed');
  assert.equal(await git.branchHead(mainRoot, BRANCH), head, 'the alias gives the commit of the branch it names');

  await git.removeWorktree(mainRoot, path, BRANCH, [{ ref: BRANCH_REF, commit: head }]);

  assert.equal(gitShell.sh(mainRoot, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/ticket'), '');
  assert.equal(
    gitShell.sh(mainRoot, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/renamed'),
    `refs/heads/renamed ${head}`,
  );
});

// A sparse checkout leaves a.txt out. A person who makes the file again can still have git hide it, and add -A then
// skips it as a file outside the sparse checkout (#835 Q2 C, D6).
const sparse = (path: string) => gitShell.sh(path, 'sparse-checkout', 'set', '--no-cone', '/package.json');
const HIDDEN_OUTSIDE: { hiddenBy: string; hide: (path: string) => unknown }[] = [
  { hiddenBy: '--assume-unchanged', hide: (path) => gitShell.sh(path, 'update-index', '--assume-unchanged', 'a.txt') },
  {
    hiddenBy: 'sparse.expectFilesOutsideOfPatterns',
    hide: (path) => gitShell.sh(path, 'config', '--worktree', 'sparse.expectFilesOutsideOfPatterns', 'true'),
  },
];
for (const { hiddenBy, hide } of HIDDEN_OUTSIDE)
  // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
  test(`removalLoss and removeWorktree name an edit to a file a sparse checkout leaves out that ${hiddenBy} hides, and keep it (real git)`, async (t) => {
    const repo = gitSides.realRepo(t);
    const { git, root, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    sparse(path);
    assert.equal(existsSync(join(path, 'a.txt')), false);
    const mine = mineIn(path, 'a.txt');
    hide(path);
    assert.equal(gitShell.sh(path, 'status', '--porcelain'), '', 'git status shows nothing');
    const says = `${path} has uncommitted changes that git status hides, in a.txt; `;

    const loss = await git.removalLoss(mainRoot, path, BRANCH);
    assert.ok(loss?.startsWith(says), String(loss));
    await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) => err.message.startsWith(says));

    assert.equal(readFileSync(mine, 'utf8'), 'mine');
    assert.deepEqual(readdirSync(join(root, 'wt')), ['ticket-4']);
    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
  });

// git status shows nothing of such an edit and git restore <file> fails, so the refusal names the file and the command
// that makes git show it (#835 Q2 C, D8). A change git status shows keeps the plain text.
test('removalLoss and removeWorktree name the file of an edit that --skip-worktree hides (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, mainRoot, commit } = repo;
  const { path } = await ticketWorktree(repo);
  // A name git would quote is named as it is, so that a person can act on it.
  writeFileSync(join(path, 'café.txt'), 'a');
  commit(path, 'feat: café');
  const shown = 'has uncommitted changes; discard them, or save them on another branch';
  const says = (loss: string | null) =>
    loss?.startsWith(`${path} has uncommitted changes that git status hides, in a.txt, café.txt; git update-index `) &&
    loss.includes('--no-skip-worktree') &&
    loss.endsWith(' shows one that skip-worktree hides; discard them, or save them on another branch');
  gitShell.sh(path, 'update-index', '--skip-worktree', 'a.txt', 'café.txt');
  mineIn(path, 'a.txt');
  mineIn(path, 'café.txt');

  const loss = await git.removalLoss(mainRoot, path, BRANCH);
  assert.ok(says(loss), String(loss));
  await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) => says(err.message) === true);

  gitShell.sh(path, 'update-index', '--no-skip-worktree', 'a.txt', 'café.txt');
  assert.equal(await git.removalLoss(mainRoot, path, BRANCH), `${path} ${shown}`, 'a change git status shows');
  await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), { message: `${path} ${shown}` });
  gitShell.sh(path, 'restore', 'a.txt', 'café.txt');
  assert.equal(await git.removalLoss(mainRoot, path, BRANCH), null);
});

// git cannot read a submodule in a folder that was moved, so the removal would fail on git's raw error at every run.
// gg says what to do first instead (#835 Q2 C, D7).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('removalLoss names a submodule checked out in the worktree, which is removed once it is deinitialised (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot, commit } = repo;
  const { path } = await ticketWorktree(repo);
  const library = join(root, 'library');
  mkdirSync(library);
  gitShell.sh(library, 'init', '-q', '-b', 'main');
  mineIn(library, 'lib.txt');
  gitShell.sh(library, 'add', '-A');
  gitShell.sh(library, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'library');
  gitShell.sh(path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
  commit(path, 'feat: library');
  assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: [] });

  assert.equal(
    await git.removalLoss(mainRoot, path, BRANCH),
    `${path} has a submodule checked out; save its work and push its commits, then run git submodule deinit --all ` +
      'in it',
  );
  assert.equal(readFileSync(join(path, 'library', 'lib.txt'), 'utf8'), 'mine');
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));

  gitShell.sh(path, 'submodule', '--quiet', 'deinit', '--all');
  assert.equal(await git.removalLoss(mainRoot, path, BRANCH), null);
  await git.removeWorktree(mainRoot, path, BRANCH);
  assert.deepEqual(readdirSync(join(root, 'wt')), []);
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
});

// Runs `during` while another process has `cwd` as its current directory, and returns once that process has ended. The
// process opens the directory itself as it starts, so its first line, not its spawn, says the folder is held.
async function whileHeld({ cwd, pidFile }: { cwd: string; pidFile: string }, during: () => Promise<void>) {
  const child = spawn(process.execPath, [childScripts.LONG_LIVED, pidFile, 'up'], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  try {
    await once(child.stdout, 'data');
    await during();
  } finally {
    child.kill();
    await exited;
  }
}

// On Windows `git worktree remove` deletes such a folder's files and git's entry before it fails, and cannot be rerun.
test(
  'removeWorktree leaves a folder another process holds whole, and removes it once let go (real git)',
  { skip: process.platform !== 'win32' && 'only Windows refuses to move a held folder' },
  async (t) => {
    const repo = gitSides.realRepo(t);
    const { git, root, mainRoot } = repo;
    const { path } = await ticketWorktree(repo);
    mkdirSync(join(path, 'out'));
    writeFileSync(join(path, 'out', 'built.js'), 'b');

    await whileHeld({ cwd: path, pidFile: join(root, 'holder.pid') }, async () => {
      await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) =>
        err.message.startsWith(`${path} is in use by another program`),
      );

      assert.deepEqual(readdirSync(path).sort(), ['.git', '.gitignore', 'a.txt', 'out', 'package.json']);
      assert.equal(readFileSync(join(path, 'out', 'built.js'), 'utf8'), 'b');
      assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: [] });
      assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
    });

    await git.removeWorktree(mainRoot, path, BRANCH);
    assert.deepEqual(readdirSync(join(root, 'wt')), []);
    assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
  },
);

// The folder is moved to `<path>.removing` before it is deleted, so a crash in between leaves it there.
test('removeWorktree run again finishes a removal a crash cut short (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot } = repo;
  const { path } = await ticketWorktree(repo);
  renameSync(path, `${path}.removing`);

  await git.removeWorktree(mainRoot, path, BRANCH);

  assert.deepEqual(readdirSync(join(root, 'wt')), []);
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
});

// `git worktree prune` skips a locked entry, so the folder would go and the entry would stay, holding the branch.
test('removeWorktree leaves a worktree a person locked whole, and removes it once unlocked (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, root, mainRoot } = repo;
  const { path } = await ticketWorktree(repo);
  gitShell.sh(mainRoot, 'worktree', 'lock', path);

  await assert.rejects(git.removeWorktree(mainRoot, path, BRANCH), (err: Error) =>
    err.message.startsWith(`${path} is locked`),
  );

  assert.deepEqual(await git.statusPaths(path), { untracked: [], changed: [] });
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot, path));
  gitShell.sh(mainRoot, 'worktree', 'unlock', path);
  await git.removeWorktree(mainRoot, path, BRANCH);
  assert.deepEqual(readdirSync(join(root, 'wt')), []);
  assert.deepEqual(await worktreeKeys(repo), keysOf(mainRoot));
});

// The one link this ticket's owner allowed (Q4 A): it and what it points to are both in the case's temp directory.
test('removeWorktree deletes a link in the worktree and never what it points to (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { root, mainRoot } = repo;
  const { path } = await ticketWorktree(repo);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept.txt'), 'kept');
  mkdirSync(join(path, 'out'));
  symlinkSync(outside, join(path, 'out', 'package'), 'junction');

  await gitModule.removeWorktree(mainRoot, path, BRANCH);

  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(join(outside, 'kept.txt'), 'utf8'), 'kept');
});
