// lib/git.ts's resetTo and restoreTree over what is on disk already, run against real git and the fake: a checkout
// replaces what is in a file's way and removes nothing else, and resetTo's clean follows the .gitignore it put back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gitSides from '../../support/git-sides.ts';

type Repo = gitSides.Repo;
const VERBS = ['resetTo', 'restoreTree'] as const;

// Writes `files` in the worktree, `folder` cleared first: a file in some cases, a directory in others.
const leave = (directory: string, files: Record<string, string>) => {
  rmSync(join(directory, 'folder'), { recursive: true, force: true });
  if (Object.keys(files).some((path) => path.startsWith('folder/'))) mkdirSync(join(directory, 'folder'));
  for (const [path, content] of Object.entries(files)) writeFileSync(join(directory, path), content);
};

for (const [name, repo] of gitSides.sides) {
  const contract = (title: string, run: (repo: Repo) => Promise<void>) =>
    test(`${title} (${name} git)`, async (t) => run(await repo(t)));

  for (const verb of VERBS) {
    const back = async ({ git, mainRoot: directory }: Repo, commit: string) =>
      verb === 'resetTo'
        ? git.resetTo(directory, commit)
        : git.restoreTree(directory, await git.treeOf(directory, commit));

    contract(`${verb} puts a file back over a directory that holds an ignored file`, async (repo) => {
      const { git, mainRoot: directory, commit } = repo;
      leave(directory, { '.gitignore': 'cache.txt\n', folder: 'file' });
      const recorded = commit(directory, 'a file');
      leave(directory, { 'folder/cache.txt': 'ignored' });
      await back(repo, recorded);
      assert.equal((await git.fingerprint(directory)).tree, await git.treeOf(directory, recorded));
    });

    contract(`${verb} puts a directory back over an ignored file`, async (repo) => {
      const { git, mainRoot: directory, commit } = repo;
      leave(directory, { 'folder/item.txt': 'item' });
      commit(directory, 'a directory');
      leave(directory, { '.gitignore': '/folder\n', 'folder/item.txt': 'item' });
      const recorded = commit(directory, 'a rule that hides it');
      leave(directory, { folder: 'ignored' });
      await back(repo, recorded);
      assert.equal((await git.fingerprint(directory)).tree, await git.treeOf(directory, recorded));
    });
  }

  contract('restoreTree leaves an empty directory it did not empty', async ({ git, mainRoot: directory, commit }) => {
    leave(directory, { 'a.txt': 'recorded' });
    const tree = await git.treeOf(directory, commit(directory, 'a'));
    leave(directory, { 'a.txt': 'changed' });
    mkdirSync(join(directory, 'empty'));
    await git.restoreTree(directory, tree);
    assert.ok(existsSync(join(directory, 'empty')));
  });

  contract('restoreTree again changes nothing', async ({ git, mainRoot: directory, commit }) => {
    leave(directory, { folder: 'file' });
    const head = commit(directory, 'a file');
    leave(directory, { 'folder/item.txt': 'item' });
    const { tree } = await git.fingerprint(directory);
    await git.resetTo(directory, head);
    await git.restoreTree(directory, tree);
    await git.restoreTree(directory, tree);
    assert.equal((await git.fingerprint(directory)).tree, tree);
  });

  contract("resetTo keeps what the recorded revision's .gitignore hides", async (repo) => {
    const { git, mainRoot: directory, commit } = repo;
    leave(directory, { '.gitignore': 'cache.txt\n' });
    const recorded = commit(directory, 'a rule');
    rmSync(join(directory, '.gitignore'));
    commit(directory, 'no rule');
    leave(directory, { 'cache.txt': 'ignored once reset' });
    await git.resetTo(directory, recorded);
    assert.ok(existsSync(join(directory, 'cache.txt')));
  });

  contract("resetTo removes what only a later commit's .gitignore hid", async (repo) => {
    const { git, mainRoot: directory, commit } = repo;
    const recorded = await git.headSha(directory);
    leave(directory, { '.gitignore': 'cache.txt\n' });
    commit(directory, 'a rule');
    leave(directory, { 'cache.txt': 'ignored until reset' });
    await git.resetTo(directory, recorded);
    assert.ok(!existsSync(join(directory, 'cache.txt')));
  });
}
