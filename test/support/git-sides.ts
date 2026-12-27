// The two gits lib/git.ts's contract runs each case against: the real module over temp repositories, and the fake git.
import type { TestContext } from 'node:test';
import { join } from 'node:path';
import * as gitModule from '../../lib/git.ts';
import type * as fakeGitModule from './fake-git.ts';
import * as gitShell from './git-shell.ts';
import * as tempDirectory from './temp-directory.ts';
import * as templateRepos from './template-repos.ts';

// A repository and the steps a case takes outside gg, in one git or the other.
export interface Repo {
  git: gitModule.Git | fakeGitModule.FakeGit['git'];
  root: string;
  mainRoot: string;
  commit: (directory: string, message: string) => string;
  amend: (directory: string, message: string) => string;
  branch: (directory: string, name: string) => unknown;
  detach: (directory: string) => unknown;
  unstage: (directory: string) => unknown;
  breakOrigin: (directory: string) => string;
  updatePr: (mainRoot: string, number: number, parent: string) => string;
}

// A copy of the template's bare origin and its clone, with one commit on main, and the steps a case takes outside gg,
// in real git.
export function realRepo(t: TestContext): Repo {
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  templateRepos.seedRepos(root);
  const mainRoot = join(root, 'main');
  return {
    git: gitModule,
    root,
    mainRoot,
    commit: (directory: string, message: string) => {
      gitShell.sh(directory, 'add', '-A');
      gitShell.sh(directory, 'commit', '-q', '--allow-empty', '-m', message);
      return gitShell.sh(directory, 'rev-parse', 'HEAD');
    },
    amend: (directory: string, message: string) => {
      gitShell.sh(directory, 'commit', '-q', '--amend', '--allow-empty', '-m', message);
      return gitShell.sh(directory, 'rev-parse', 'HEAD');
    },
    branch: (directory: string, name: string) => gitShell.sh(directory, 'checkout', '-q', '-b', name),
    detach: (directory: string) => gitShell.sh(directory, 'checkout', '-q', '--detach'),
    unstage: (directory: string) => gitShell.sh(directory, 'reset', '-q'),
    breakOrigin: (directory: string) => {
      gitShell.sh(directory, 'remote', 'set-url', 'origin', join(root, 'gone.git'));
      return 'gone.git';
    },
    // GitHub's "Update branch": a commit on `parent`, which origin has, that no clone has until it fetches the PR.
    updatePr: (_mainRoot: string, number: number, parent: string) => {
      const origin = join(root, 'origin.git');
      const author = ['-c', 'user.name=github', '-c', 'user.email=github@example.com'];
      const sha = gitShell.sh(origin, ...author, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'update');
      gitShell.sh(origin, 'update-ref', `refs/pull/${number}/head`, sha);
      return sha;
    },
  };
}

// The same, in the fake git's model.
async function fakeRepo(t: TestContext): Promise<Repo> {
  const { fakeGit } = await import('./fake-git.ts');
  const root = tempDirectory.tempDirectory(t, 'gg-git-');
  const fake = fakeGit();
  const { mainRoot } = fake.init(root);
  return {
    git: fake.git,
    root,
    mainRoot,
    commit: fake.commit,
    amend: fake.amend,
    branch: fake.branch,
    detach: fake.detach,
    unstage: fake.unstage,
    breakOrigin: fake.breakOrigin,
    updatePr: fake.updatePr,
  };
}

export const sides: [string, (t: TestContext) => Repo | Promise<Repo>][] = [
  ['real', realRepo],
  ['fake', fakeRepo],
];
