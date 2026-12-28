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
import * as gitModule from '../../../lib/git.ts';
import * as gitRemoval from '../../../lib/git-removal.ts';
import * as paths from '../../../lib/paths.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as gitShell from '../../support/git-shell.ts';
import * as gitSides from '../../support/git-sides.ts';

type Repo = gitSides.Repo;
const BRANCH = 'ticket/4-title';
const RESCUE_REF = `refs/gg/rescue/${'a'.repeat(64)}`;

// Ticket 4's worktree, one commit past main, with that commit.
async function ticketWorktree({ git, root, mainRoot, commit }: Repo) {
  const path = join(root, 'wt', 'ticket-4');
  await git.ensureWorktree({ mainRoot, path, branch: BRANCH, base: 'main' });
  writeFileSync(join(path, 'a.txt'), 'a');
  writeFileSync(join(path, '.gitignore'), 'out/\n');
  return { path, head: commit(path, 'feat: a') };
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

  contract("deleteRef deletes a removed worktree's branch, and the Ticket can start again from main", async (repo) => {
    const { git, mainRoot } = repo;
    const { path, head } = await ticketWorktree(repo);
    const main = await git.headSha(mainRoot);
    await git.removeWorktree(mainRoot, path, BRANCH);

    assert.equal(git.branchRef(BRANCH), `refs/heads/${BRANCH}`);
    await git.deleteRef(mainRoot, git.branchRef(BRANCH), head);

    assert.equal(await git.refTarget(mainRoot, `refs/heads/${BRANCH}`), null);
    await git.ensureWorktree({ mainRoot, path, branch: BRANCH, base: 'main' });
    assert.equal(await git.headSha(path), main);
  });

  // gg work done prints the ref and its commit, which is what a person needs to bring the ref back (Q5 A).
  contract('deleteRef deletes a Rescue Ref and no other, and its commit can be given the ref again', async (repo) => {
    const { git, mainRoot } = repo;
    const { head } = await ticketWorktree(repo);
    const tree = await git.treeOf(mainRoot, head);
    const rescued = await git.rescueCommit(mainRoot, { tree, parent: head, message: 'rescue' });
    const kept = `refs/gg/rescue/${'b'.repeat(64)}`;
    await git.createRef(mainRoot, RESCUE_REF, rescued);
    await git.createRef(mainRoot, kept, rescued);

    await git.deleteRef(mainRoot, RESCUE_REF, rescued);

    assert.equal(await git.refTarget(mainRoot, RESCUE_REF), null);
    assert.equal(await git.refTarget(mainRoot, kept), rescued);
    assert.equal(await git.createRef(mainRoot, RESCUE_REF, rescued), true);
    assert.equal(await git.treeOf(mainRoot, RESCUE_REF), tree);
  });

  contract('deleteRef refuses a branch that moved past the commit it is given, and keeps it', async (repo) => {
    const { git, mainRoot, commit } = repo;
    const { path, head } = await ticketWorktree(repo);
    writeFileSync(join(path, 'late.txt'), 'late');
    const late = commit(path, 'feat: late');

    await assert.rejects(git.deleteRef(mainRoot, `refs/heads/${BRANCH}`, head));

    assert.equal(await git.branchHead(mainRoot, BRANCH), late);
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

// Another process can move the branch at any moment, so git itself must compare the commit as it deletes the ref.
test('deleteRef keeps a branch that moves just before git deletes it (real git)', async (t) => {
  const repo = gitSides.realRepo(t);
  const { git, mainRoot } = repo;
  const { path, head } = await ticketWorktree(repo);
  await git.removeWorktree(mainRoot, path, BRANCH);
  const ref = git.branchRef(BRANCH);
  const late = gitShell.sh(mainRoot, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'late');
  const run: gitModule.Runner['git'] = async (args, cwd) => {
    if (args.some((arg) => /^-d$/i.test(arg))) gitShell.sh(mainRoot, 'update-ref', ref, late);
    return gitShell.sh(cwd, ...args);
  };
  const racing = { git: run } as gitModule.Runner;

  await assert.rejects(gitRemoval.removalVerbs(racing, (work) => work()).deleteRef(mainRoot, ref, head));

  assert.equal(await git.branchHead(mainRoot, BRANCH), late);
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
