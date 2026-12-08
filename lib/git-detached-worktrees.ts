// The detached worktrees a Visit's scratch directory is made as (ADR 0039), for lib/git.ts alone: one added at a
// worktree's HEAD with HEAD's tree as its index, those git lists, and the prune of each entry whose directory is gone.
import type * as git from './git.ts';

export function detachedWorktreeVerbs({ git }: git.Runner, oneAtATime: <T>(work: () => Promise<T>) => Promise<T>) {
  // No checkout: the caller copies the files over (lib/scratch.ts), so git writes only the index HEAD's tree gives.
  const addDetachedWorktree = (worktree: string, path: string) =>
    oneAtATime(async () => {
      await git(['worktree', 'add', '--no-checkout', '--detach', path, 'HEAD'], worktree);
      await git(['read-tree', 'HEAD'], path);
    });

  // "worktree <path>\nHEAD <sha>\ndetached" blocks -> each path, as git prints it.
  async function detachedWorktrees(mainRoot: string) {
    const listing = await git(['worktree', 'list', '--porcelain'], mainRoot);
    return listing
      .split(/\r?\n\r?\n/)
      .filter((block) => /^detached$/m.test(block))
      .flatMap((block) => block.match(/^worktree (.+)$/m)?.[1] ?? []);
  }

  const pruneWorktrees = (mainRoot: string) =>
    oneAtATime(async () => {
      await git(['worktree', 'prune'], mainRoot);
    });
  return { addDetachedWorktree, detachedWorktrees, pruneWorktrees };
}
