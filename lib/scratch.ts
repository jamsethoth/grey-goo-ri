// A Visit's scratch directory (ADR 0039): a copy of the Ticket's worktree, outside the repository, that a scratch
// Procedure's Agent may write in. It is a git worktree of its own, detached at the worktree's HEAD, so git in the copy
// never touches the Ticket's index; it is made when the Visit starts its Actions and removed when the Visit ends.
import type * as gitModule from './git.ts';
import type * as locksModule from './locks.ts';

export type ScratchGit = Pick<gitModule.Git, 'addDetachedWorktree' | 'detachedWorktrees' | 'pruneWorktrees'>;

// The Visit's directory under the scratch root, named for its Execution, which starts with its Ticket, and its Visit.
export const pathOf = (root: string, _execution: string, _visit: { vertex: string; visit: number }): string => root;

// The copy: a detached worktree at the worktree's HEAD, then every file of the worktree but its .git file, with no
// link made.
export async function create(_options: { git: ScratchGit; worktree: string; path: string }): Promise<void> {}

// Deletes the directory, then prunes its git worktree entry; a removal that fails warns with the path and never
// throws, and leaves the entry for the next sweep.
export async function remove(_options: {
  git: ScratchGit;
  worktree: string;
  path: string;
  log: (line: string) => void;
  rm?: (path: string) => void;
}): Promise<void> {}

// At a Run's start: every leftover scratch directory of the repository, a detached worktree under the root, removed
// with its entry, except one whose Ticket's lock another process holds.
export async function sweep(_options: {
  git: ScratchGit;
  mainRoot: string;
  root: string;
  commonDir: string;
  locks: Pick<locksModule.Locks, 'tryAcquire' | 'release'>;
  log: (line: string) => void;
}): Promise<void> {}
