// gg run's git, for lib/run.ts alone, which re-exports lockedGit: each orchestrator git write behind the repo lock.
import * as locksModule from './locks.ts';
import type * as runContext from './run-context.ts';

// Every orchestrator git write waits for the repo lock, so two gg processes on one repo serialise (request 3.5).
// writeTree, removalLoss and the rescue's tree and commit write objects, remoteSha, commitsAhead and prHolds fetch, and
// a scratch directory's detached worktree is added and pruned in the repository's worktree list, so all are writes.
const GIT_WRITES = [
  'ensureWorktree',
  'stageAll',
  'writeTree',
  'commitStaged',
  'commitTree',
  'push',
  'remoteSha',
  'resetTo',
  'restoreTree',
  'rescueTree',
  'rescueCommit',
  'createRef',
  'commitsAhead',
  'addDetachedWorktree',
  'pruneWorktrees',
  'removalLoss',
  'removeWorktree',
  'deleteRef',
  'prHolds',
] as const;
type Guard = (verb: string, args: unknown[], unlocked: runContext.RunGit) => Promise<unknown>;
// A write that waited for the lock runs `guard(verb, args, git)` once it holds it, with git unlocked: the guard may
// throw to stop the write, or return { skip: true } when the write's effect is already there (withGuard sets it).
// `locks` (locks.createLocks) takes the repo lock.
export const lockedGit = (
  git: runContext.RunGit,
  commonDir: string,
  { guard = null, locks = locksModule }: { guard?: Guard | null; locks?: Pick<locksModule.Locks, 'withLock'> } = {},
): runContext.RunGit => ({
  ...git,
  withGuard: (given) => lockedGit(git, commonDir, { guard: given, locks }),
  ...Object.fromEntries(
    GIT_WRITES.map((verb) => [
      verb,
      (...args: unknown[]) =>
        locks.withLock(
          commonDir,
          'repo',
          async ({ waited }) =>
            waited && guard && ((await guard(verb, args, git)) as { skip?: boolean } | undefined)?.skip
              ? undefined
              : (git[verb] as (...given: unknown[]) => Promise<unknown>)(...args),
          { timeoutMs: locksModule.REPO_LOCK_TIMEOUT_MS },
        ),
    ]),
  ),
});
