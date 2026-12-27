// What closing out a merged Ticket asks of git, for lib/git.ts alone: whether its PR holds the branch, and the removal
// of its worktree, its branch and its Rescue Refs (#825).
import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import type * as git from './git.ts';
import type * as github from './github.ts';
import * as integrity from './integrity.ts';
import * as paths from './paths.ts';

export function removalVerbs({ git, runGit }: git.Runner, oneAtATime: <T>(work: () => Promise<T>) => Promise<T>) {
  // git's entry for the worktree at `path`, or undefined when it has none.
  async function entryOf(mainRoot: string, path: string) {
    const listing = await git(['worktree', 'list', '--porcelain'], mainRoot);
    return listing
      .split(/\r?\n\r?\n/)
      .map((block) => ({ path: block.match(/^worktree (.+)$/m)?.[1] ?? '', locked: /^locked\b/m.test(block) }))
      .find((entry) => paths.pathKey(entry.path) === paths.pathKey(path));
  }

  // Removes a worktree's folder and git's entry for it. Run again, it finishes a removal that was cut short. A folder
  // another program holds is left whole, with its entry, and the call throws: Windows refuses to move such a folder, so
  // it is moved aside before anything is deleted. fs.rm deletes a link and never what it points to.
  const removeWorktree = (mainRoot: string, path: string): Promise<void> =>
    oneAtATime(async () => {
      const entry = await entryOf(mainRoot, path);
      if (entry?.locked) throw new Error(`${path} is locked; git worktree unlock ${path} lets it go`);
      const aside = `${path}.removing`;
      if (existsSync(path)) {
        await rm(aside, integrity.RM_OPTIONS);
        await rename(path, aside).catch((err: Error) => {
          throw new Error(`${path} is in use by another program (${err.message})`);
        });
      }
      // The folder is gone by now, so git drops this entry alone, where a prune would drop others' too.
      if (entry) await git(['worktree', 'remove', entry.path], mainRoot);
      await rm(aside, integrity.RM_OPTIONS);
    });

  // Deletes a ref, a branch by its full name, only while it still holds `sha`; one that moved is kept, and the call
  // throws.
  async function deleteRef(cwd: string, ref: string, sha: string): Promise<void> {
    await git(['update-ref', '-d', ref, sha], cwd);
  }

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
  return { removeWorktree, deleteRef, prHolds };
}
