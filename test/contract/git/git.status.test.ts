// lib/git.ts's status reads, run against real git and the fake: what a worktree holds that its HEAD does not,
// and gg's commit of a deletion and a rename.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gitModule from '../../../lib/git.ts';
import * as fakeGitModule from '../../support/fake-git.ts';
import * as gitShell from '../../support/git-shell.ts';
import * as templateRepos from '../../support/template-repos.ts';
import * as tempDirectory from '../../support/temp-directory.ts';

interface Repo {
  git: gitModule.Git | fakeGitModule.FakeGit['git'];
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
  return { git: gitModule, mainRoot: join(root, 'main'), commit };
}

function fakeRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  const fake = fakeGitModule.fakeGit();
  return { git: fake.git, mainRoot: fake.init(root).mainRoot, commit: fake.commit };
}

for (const [name, repoOf] of [
  ['real', realRepo],
  ['fake', fakeRepo],
] as const) {
  test(`statusPaths names untracked files and each change, staged or not, a move as both (${name} git)`, async (t) => {
    const { git, mainRoot: directory, commit } = repoOf(t);
    const write = (path: string, text: string) => writeFileSync(join(directory, path), text);
    write('.gitignore', 'secret.txt\n');
    for (const path of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) write(path, `${path}\n`);
    commit(directory, 'base');
    renameSync(join(directory, 'b.txt'), join(directory, 'moved.txt'));
    write('d.txt', 'staged\n');
    await git.stageAll(directory);
    write('d.txt', 'd.txt\n');
    write('a.txt', 'edited\n');
    rmSync(join(directory, 'c.txt'));
    mkdirSync(join(directory, 'n'));
    write('n/u.txt', 'u\n');
    write('secret.txt', 's\n');
    const { untracked, changed } = await git.statusPaths(directory);
    assert.deepEqual(
      { untracked, changed: [...changed].sort() },
      { untracked: ['n/u.txt'], changed: ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'moved.txt'] },
    );
  });

  // What an Agent deletes and renames reaches gg's commit through these two (#724).
  test(`stageAll and commitStaged commit a deletion and a rename (${name} git)`, async (t) => {
    const { git, mainRoot: directory, commit } = repoOf(t);
    const inWorktree = (path: string) => join(directory, path);
    writeFileSync(inWorktree('gone.txt'), 'gone');
    writeFileSync(inWorktree('old.txt'), 'kept');
    const parent = commit(directory, 'two files');
    rmSync(inWorktree('gone.txt'));
    renameSync(inWorktree('old.txt'), inWorktree('new.txt'));
    assert.equal(await git.stageAll(directory), true);
    const sha = await git.commitStaged(directory, 'test: delete and rename');
    assert.ok(sha !== null, 'a commit is made');
    // git names a moved file by its new path; with nothing left to commit, the old path is gone from the commit too.
    assert.deepEqual((await git.changedPaths(directory, parent, sha)).sort(), ['gone.txt', 'new.txt']);
    assert.deepEqual(await git.statusPaths(directory), { untracked: [], changed: [] });
  });
}

// A file touched but not edited leaves the index's stat data stale; a plain git status would refresh and rewrite it.
test('statusPaths leaves a stale index unwritten (real git)', async (t) => {
  const { mainRoot: directory, commit } = realRepo(t);
  writeFileSync(join(directory, 'a.txt'), 'a\n');
  commit(directory, 'base');
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(directory, 'a.txt'), later, later);
  const index = join(directory, '.git', 'index');
  const before = readFileSync(index);
  assert.deepEqual(await gitModule.statusPaths(directory), { untracked: [], changed: [] });
  assert.deepEqual(readFileSync(index), before);
});
