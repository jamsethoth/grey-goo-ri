// What closing out a merged Ticket asks of git, for lib/git.ts alone: whether its PR holds the branch, and the removal
// of its worktree, its branch and its Rescue Refs (#825).
import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import type * as git from './git.ts';
import type * as github from './github.ts';
import * as gitStatus from './git-status.ts';
import * as gitTempIndex from './git-temp-index.ts';
import * as integrity from './integrity.ts';
import * as paths from './paths.ts';

// Where a worktree's folder is moved before it is deleted.
const asideOf = (path: string) => `${path}.removing`;
// Why the worktree cannot be moved there, or null: with the worktree still in its place, that folder is another's.
const inTheWay = (path: string) =>
  existsSync(path) && existsSync(asideOf(path))
    ? `${asideOf(path)} is in the way of removing ${path}; move it away, or delete it`
    : null;
const entryOf = (path: string) => (entry: { path: string }) => paths.pathKey(entry.path) === paths.pathKey(path);

// What a removal reads first: git's entries, and what deleting a folder would lose.
function removalReads(gitRunner: git.Runner) {
  const { git, runGit } = gitRunner;
  // git's entries for its worktrees; a detached one has no branch.
  async function entries(mainRoot: string) {
    const listing = await git(['worktree', 'list', '--porcelain'], mainRoot);
    return listing.split(/\r?\n\r?\n/).map((block) => ({
      path: block.match(/^worktree (.+)$/m)?.[1] ?? '',
      branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1],
      locked: /^locked\b/m.test(block),
    }));
  }

  // Why deleting `folder` would lose something that is not `branch`'s, or null. The folder is asked itself, since git's
  // entry can outlive a folder that something else replaced.
  async function lossIn(mainRoot: string, folder: string, branch: string): Promise<string | null> {
    const commonDir = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    const asked = await runGit([...commonDir, '--show-toplevel', '--abbrev-ref=loose', 'HEAD'], {
      cwd: folder,
      allowFail: true,
    });
    const [common = '', top = '', head] = asked.stdout.split(/\r?\n/);
    const ours =
      asked.code === 0 &&
      paths.pathKey(top) === paths.pathKey(folder) &&
      paths.pathKey(common) === paths.pathKey(await git(commonDir, mainRoot));
    if (!ours || head !== branch)
      return (
        `is not a worktree on ${branch}; save any work in it on another branch and check ${branch} out there, or ` +
        'move the folder away or delete it'
      );
    const { untracked, changed } = await gitStatus.statusVerbs(gitRunner).statusPaths(folder);
    // git status leaves out an edit that assume-unchanged or skip-worktree hides. A hidden deletion loses nothing.
    const hidden = async () => {
      const { tree } = await gitTempIndex.fingerprint(gitRunner, folder);
      return git(['diff-tree', '-r', '--name-only', '--diff-filter=d', 'HEAD^{tree}', tree], folder);
    };
    return untracked.length + changed.length > 0 || (await hidden())
      ? 'has uncommitted changes; discard them, or save them on another branch'
      : null;
  }

  // Why a worktree and its branch cannot be removed without losing or breaking a person's work, or null.
  async function removalLoss(mainRoot: string, path: string, branch: string): Promise<string | null> {
    const blocked = inTheWay(path);
    if (blocked) return blocked;
    for (const folder of [path, asideOf(path)].filter((candidate) => existsSync(candidate))) {
      const loss = await lossIn(mainRoot, folder, branch);
      if (loss) return `${folder} ${loss}`;
    }
    const isOurs = entryOf(path);
    const elsewhere = (await entries(mainRoot)).find((entry) => entry.branch === branch && !isOurs(entry));
    return elsewhere ? `${branch} is checked out in ${elsewhere.path}; check another branch out there` : null;
  }

  return { entries, lossIn, removalLoss };
}

function prVerbs({ runGit }: git.Runner) {
  const hasCommit = async (cwd: string, sha: string) =>
    (await runGit(['cat-file', '-e', `${sha}^{commit}`], { cwd, allowFail: true })).code === 0;

  // Whether the PR's head commit holds `sha`. A head this machine lacks is fetched from the PR; one that cannot be
  // fetched throws.
  async function prHolds(
    cwd: string,
    sha: string,
    { number, headRefOid }: Pick<github.PullRequestView, 'number' | 'headRefOid'>,
  ): Promise<boolean> {
    if (!(await hasCommit(cwd, headRefOid))) {
      const ref = `refs/pull/${number}/head`;
      const fetched = await runGit(['fetch', 'origin', ref], { cwd, allowFail: true });
      if (!(await hasCommit(cwd, headRefOid)))
        throw new Error(`origin's ${ref} did not give PR #${number}'s head ${headRefOid}: ${fetched.stderr.trim()}`);
    }
    const checked = await runGit(['merge-base', '--is-ancestor', sha, headRefOid], { cwd, allowFail: true });
    if (checked.code !== 0 && checked.code !== 1)
      throw new Error(checked.stderr.trim() || `git merge-base exited ${checked.code}`);
    return checked.code === 0;
  }
  return { prHolds };
}

export function removalVerbs(gitRunner: git.Runner, oneAtATime: <T>(work: () => Promise<T>) => Promise<T>) {
  const { git } = gitRunner;
  const { entries, lossIn, removalLoss } = removalReads(gitRunner);

  // Removes a worktree's folder and git's entry for it. Run again, it finishes a removal that was cut short. A folder
  // another program holds is left whole, with its entry, and the call throws: Windows refuses to move such a folder, so
  // it is moved aside before anything is deleted. It is checked there, where no person works, so that what is deleted
  // is what was checked; a folder whose delete would lose something is put back. fs.rm deletes a link and never what it
  // points to.
  const removeWorktree = (mainRoot: string, path: string, branch: string): Promise<void> =>
    oneAtATime(async () => {
      const entry = (await entries(mainRoot)).find(entryOf(path));
      if (entry?.locked) throw new Error(`${path} is locked; git worktree unlock ${path} lets it go`);
      const blocked = inTheWay(path);
      if (blocked) throw new Error(blocked);
      const aside = asideOf(path);
      const found = existsSync(path) ? path : aside;
      if (found === path)
        await rename(path, aside).catch((err: Error) => {
          throw new Error(`${path} is in use by another program (${err.message})`);
        });
      if (existsSync(aside)) {
        const loss = await lossIn(mainRoot, aside, branch).catch((err: Error) => err.message);
        if (loss) {
          if (found === path) await rename(aside, path);
          throw new Error(`${found} ${loss}`);
        }
        await rm(aside, integrity.RM_OPTIONS);
      }
      // The folder is gone by now, so git drops this entry alone, where a prune would drop others' too.
      if (entry) await git(['worktree', 'remove', entry.path], mainRoot);
    });

  // Deletes a ref, a branch by its full name, only while it still holds `sha`; one that moved is kept, and the call
  // throws. git branch also keeps a branch another worktree has checked out or is rebasing, which update-ref deletes.
  async function deleteRef(cwd: string, ref: string, sha: string): Promise<void> {
    const branch = ref.match(/^refs\/heads\/(.+)$/)?.[1];
    if (!branch) await git(['update-ref', '-d', ref, sha], cwd);
    else if ((await git(['rev-parse', ref], cwd)) !== sha) throw new Error(`${branch} no longer holds ${sha}`);
    else await git(['branch', '-D', branch], cwd);
  }

  return { removalLoss, removeWorktree, deleteRef, ...prVerbs(gitRunner) };
}
