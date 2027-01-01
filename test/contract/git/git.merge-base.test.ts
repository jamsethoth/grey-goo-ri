// lib/git.ts's mergeBase, run against real git and the fake: where HEAD left a commit, by which the change-class Check
// tells whether the branch still holds the commit an earlier Visit read (#785).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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
  amend: (directory: string, message: string) => string;
}

function realRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  templateRepos.seedRepos(root);
  const committed = (directory: string, ...args: string[]) => {
    gitShell.sh(directory, 'commit', '-q', ...args);
    return gitShell.sh(directory, 'rev-parse', 'HEAD');
  };
  return {
    git: gitModule,
    mainRoot: join(root, 'main'),
    commit: (directory, message) => {
      gitShell.sh(directory, 'add', '-A');
      return committed(directory, '-m', message);
    },
    amend: (directory, message) => committed(directory, '--amend', '-m', message),
  };
}

function fakeRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  const fake = fakeGitModule.fakeGit();
  return { git: fake.git, mainRoot: fake.init(root).mainRoot, commit: fake.commit, amend: fake.amend };
}

for (const [name, repoOf] of [
  ['real', realRepo],
  ['fake', fakeRepo],
] as const) {
  test(`mergeBase gives a commit HEAD's history holds, and a replaced one's parent (${name} git)`, async (t) => {
    const { git, mainRoot: directory, commit, amend } = repoOf(t);
    const commits = (path: string) => {
      writeFileSync(join(directory, path), path);
      return commit(directory, path);
    };
    const kept = commits('a.txt');
    const replaced = commits('b.txt');
    assert.equal(await git.mergeBase(directory, kept), kept);
    amend(directory, 'rewritten');
    assert.equal(await git.mergeBase(directory, replaced), kept);
  });

  test(`mergeBase of a commit git does not hold is null (${name} git)`, async (t) => {
    const { git, mainRoot: directory } = repoOf(t);
    assert.equal(await git.mergeBase(directory, 'f'.repeat(40)), null);
  });
}
