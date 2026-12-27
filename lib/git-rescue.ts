// What a rescue makes, for lib/git.ts alone: its tree, its commit on no branch, and the ref that keeps it (ADR 0011).
import type * as git from './git.ts';
import * as gitPathspecs from './git-pathspecs.ts';
import * as gitTempIndex from './git-temp-index.ts';
import type * as integrity from './integrity.ts';

export function rescueVerbs(gitRunner: git.Runner) {
  const { git, runGit } = gitRunner;
  const rescueTree = (cwd: string, { within }: { within?: integrity.Within }) =>
    gitTempIndex.rescueTree(gitRunner, cwd, within ? gitPathspecs.pathspecs(within) : null);

  // A commit of a rescued tree on its parent, on no branch: nothing keeps it until a ref does.
  const rescueCommit = (cwd: string, { tree, parent, message }: { tree: string; parent: string; message: string }) =>
    git(['commit-tree', tree, '-p', parent, '-m', message], cwd);

  // The commit a ref holds, or null when there is no such ref.
  async function refTarget(cwd: string, ref: string) {
    const found = await runGit(['rev-parse', '--verify', '--quiet', ref], { cwd, allowFail: true });
    return found.code === 0 ? found.stdout.trim() : null;
  }

  // Creates a ref only when absent (update-ref's empty old value), so nothing already there is overwritten; false when
  // it was there. Any other failure throws.
  async function createRef(cwd: string, ref: string, sha: string) {
    const made = await runGit(['update-ref', ref, sha, ''], { cwd, allowFail: true });
    if (made.code === 0) return true;
    if ((await refTarget(cwd, ref)) !== null) return false;
    throw new Error(made.stderr.trim() || `git update-ref ${ref} exited ${made.code}`);
  }
  return { rescueTree, rescueCommit, refTarget, createRef };
}
