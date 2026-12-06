// lib/git.ts's verbs for a Visit's scratch directory (ADR 0039), run against real git and the fake: a worktree
// detached at a ticket worktree's HEAD, the detached worktrees git lists, and the prune of a deleted one's entry.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gitModule from '../../../lib/git.ts';
import * as paths from '../../../lib/paths.ts';
import * as scratch from '../../../lib/scratch.ts';
import * as fakeGitModule from '../../support/fake-git.ts';
import * as gitShell from '../../support/git-shell.ts';
import * as templateRepos from '../../support/template-repos.ts';
import * as tempDirectory from '../../support/temp-directory.ts';

interface Repo {
  git: gitModule.Git | fakeGitModule.FakeGit['git'];
  root: string;
  mainRoot: string;
  commit: (directory: string, message: string) => string;
}

function realRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  templateRepos.seedRepos(root);
  const commit = (directory: string, message: string) => {
    gitShell.sh(directory, 'add', '-A');
    gitShell.sh(directory, 'commit', '-q', '-m', message);
    return gitShell.sh(directory, 'rev-parse', 'HEAD');
  };
  return { git: gitModule, root, mainRoot: join(root, 'main'), commit };
}

function fakeRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  const fake = fakeGitModule.fakeGit();
  const { mainRoot } = fake.init(root);
  return { git: fake.git, root, mainRoot, commit: fake.commit };
}

// Ticket 4's worktree one commit past main, and the scratch path beside it.
async function ticketWorktree({ git, root, mainRoot, commit }: Repo) {
  const worktree = join(root, 'wt', 'ticket-4');
  await git.ensureWorktree({ mainRoot, path: worktree, branch: 'ticket/4-title', base: 'main' });
  writeFileSync(join(worktree, 'a.txt'), 'a');
  commit(worktree, 'feat: a');
  return { worktree, path: join(root, 'scratch', '4.abc123.qa.1') };
}

const keysOf = (listed: string[]) => listed.map((path) => paths.pathKey(path)).sort();

for (const [name, repoOf] of [
  ['real', realRepo],
  ['fake', fakeRepo],
] as const) {
  const contract = (title: string, run: (repo: Repo) => Promise<void>) =>
    test(`${title} (${name} git)`, async (t) => run(repoOf(t)));

  contract("addDetachedWorktree makes a worktree detached at the worktree's HEAD, its tree the index", async (repo) => {
    const { git } = repo;
    const { worktree, path } = await ticketWorktree(repo);
    await git.addDetachedWorktree(worktree, path);

    assert.deepEqual(keysOf(await git.detachedWorktrees(repo.mainRoot)), [paths.pathKey(path)]);
    assert.equal(await git.headSha(path), await git.headSha(worktree));
    assert.equal(await git.currentBranch(path), null);
    assert.equal(await git.writeTree(path), await git.treeOf(worktree));
  });

  // gg's verb is `git worktree add --no-checkout`, so the copy is the worktree as it stands (Q2 A).
  contract(
    'a detached worktree holds only its .git file, so a deleted tracked file stays out of the copy',
    async (repo) => {
      const { git } = repo;
      const { worktree, path } = await ticketWorktree(repo);
      rmSync(join(worktree, 'a.txt'));
      await git.addDetachedWorktree(worktree, path);
      assert.deepEqual(readdirSync(path), ['.git'], 'no file is checked out');

      await scratch.create({ git, worktree, path });

      assert.equal(existsSync(join(path, 'a.txt')), false, 'the deleted file is not in the copy');
    },
  );

  contract("a change staged in a detached worktree leaves the ticket worktree's index alone", async (repo) => {
    const { git } = repo;
    const { worktree, path } = await ticketWorktree(repo);
    const before = await git.writeTree(worktree);
    await git.addDetachedWorktree(worktree, path);
    assert.deepEqual(keysOf(await git.detachedWorktrees(repo.mainRoot)), [paths.pathKey(path)]);
    writeFileSync(join(path, 'probe.txt'), 'probe');

    assert.equal(await git.stageAll(path), true, 'the probe is staged in the copy');
    assert.equal(await git.writeTree(worktree), before);
    assert.deepEqual(await git.untrackedPaths(worktree), []);
  });

  contract('detachedWorktrees lists each detached worktree and none on a branch', async (repo) => {
    const { git, root, mainRoot } = repo;
    const { worktree, path } = await ticketWorktree(repo);
    const other = join(root, 'elsewhere');
    await git.addDetachedWorktree(worktree, path);
    await git.addDetachedWorktree(mainRoot, other);

    assert.deepEqual(keysOf(await git.detachedWorktrees(mainRoot)), keysOf([path, other]));
    assert.deepEqual(
      keysOf((await git.listWorktrees(mainRoot)).map((listed) => listed.path)),
      keysOf([mainRoot, worktree]),
      'listWorktrees still lists only worktrees on a branch',
    );
  });

  contract(
    "pruneWorktrees drops the entry of a detached worktree whose directory is gone, and no other's",
    async (repo) => {
      const { git, root, mainRoot } = repo;
      const { worktree, path } = await ticketWorktree(repo);
      const kept = join(root, 'elsewhere');
      await git.addDetachedWorktree(worktree, path);
      await git.addDetachedWorktree(worktree, kept);
      assert.equal((await git.detachedWorktrees(mainRoot)).length, 2);
      rmSync(path, { recursive: true, force: true });

      await git.pruneWorktrees(mainRoot);

      assert.deepEqual(keysOf(await git.detachedWorktrees(mainRoot)), [paths.pathKey(kept)]);
      assert.equal(await git.currentBranch(worktree), 'ticket/4-title', 'the ticket worktree is untouched');
    },
  );
}
