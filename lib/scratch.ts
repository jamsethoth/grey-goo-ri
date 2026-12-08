// A Visit's scratch directory (ADR 0039): a copy of the Ticket's worktree, outside the repository, that a scratch
// Procedure's Agent may write in. It is a git worktree of its own, detached at the worktree's HEAD, so git in the copy
// never touches the Ticket's index; it is made when the Visit starts its Actions and removed when the Visit ends.
import { cpSync, existsSync, lstatSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as effectErrors from './effect-errors.ts';
import * as integrity from './integrity.ts';
import type * as locksModule from './locks.ts';
import * as model from './model.ts';
import * as paths from './paths.ts';
import type { RunContext, RunGit } from './run-context.ts';

export type ScratchGit = Pick<RunGit, 'addDetachedWorktree' | 'detachedWorktrees' | 'pruneWorktrees'>;

// The Visit's directory under the scratch root, named for its Execution, which starts with its Ticket, and its Visit.
export const pathOf = (root: string, execution: string, { vertex, visit }: { vertex: string; visit: number }): string =>
  join(root, `${execution}.${vertex}.${visit}`);

// The running Visit's directory, or null when its Procedure sets no scratch. Nothing saves it: it follows from the
// Execution and the Visit, so every Attempt of the Visit is sent the same path.
export function visitPath({ scratchRoot, flow, record }: Pick<RunContext, 'scratchRoot' | 'flow' | 'record'>) {
  const snapshot = record.configurationSnapshot!;
  if (!model.procedure(flow, snapshot.procedure.name).scratch) return null;
  if (scratchRoot === undefined)
    throw new Error(`${snapshot.procedure.name} sets scratch, but no scratch root is given`);
  return pathOf(scratchRoot, record.execution, snapshot);
}

// The copy: a detached worktree at the worktree's HEAD, then every file of the worktree but its .git file, with no
// link made: a link is copied as the files it points to, so removing the copy never reaches its target (#531). Left out
// are a link copied() refuses and any directory at or below the scratch root, which a link may lead to. A copy gg's
// exit left at the path is removed first.
export async function create({ git, worktree, path }: { git: ScratchGit; worktree: string; path: string }) {
  if (existsSync(path)) {
    rmSync(path, integrity.RM_OPTIONS);
    await git.pruneWorktrees(worktree);
  }
  await git.addDetachedWorktree(worktree, path);
  // The worktree's own path may be a link, which cpSync refuses to copy from and copied() would walk above.
  const from = paths.canonical(worktree);
  const gitFile = resolve(from, '.git');
  const scratchRoot = paths.pathKey(dirname(path));
  // A link may lead to the scratch root, where the copy would read what it writes. Only directories are asked about,
  // since each costs a real path read (#635).
  const written = (source: string) => statSync(source).isDirectory() && holds(scratchRoot, paths.pathKey(source));
  const filter = (source: string) => resolve(source) !== gitFile && copied(source, from) && !written(source);
  cpSync(from, path, { recursive: true, dereference: true, filter });
}

// A link with no target, or one to a directory that holds one the copy entered on its way to the link, the worktree
// included (a cycle), has no files to copy, so it is left out.
function copied(source: string, worktree: string) {
  if (!lstatSync(source).isSymbolicLink()) return true;
  if (!existsSync(source)) return false;
  const target = paths.pathKey(source);
  for (let entered = dirname(source); ; entered = dirname(entered)) {
    if (holds(target, paths.pathKey(entered))) return false;
    if (resolve(entered) === resolve(worktree)) return true;
  }
}

// Whether a directory is the target or below it: no step up out of the target, and not on another drive.
export function holds(target: string, directory: string) {
  const below = relative(target, directory);
  return below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below);
}

// Deletes the directory, then prunes its git worktree entry; a removal that fails warns with the path and never
// throws. It leaves the entry for the next sweep (Q5 A), but another copy's prune drops it once the copy's .git file is
// gone, which no sweep then finds, so the warning asks the user to remove it (#615 D7 A).
export async function remove({
  git,
  worktree,
  path,
  log,
  rm = (directory) => rmSync(directory, integrity.RM_OPTIONS),
}: {
  git: ScratchGit;
  worktree: string;
  path: string;
  log: (line: string) => void;
  rm?: (path: string) => void;
}): Promise<void> {
  try {
    rm(path);
    await git.pruneWorktrees(worktree);
  } catch (err) {
    const why = effectErrors.errorText(err);
    log(`warning: the scratch directory ${path} was not removed (${why}); remove it by hand once nothing holds it`);
  }
}

// The Visit's work with its scratch directory, when its Procedure sets one: made first, and removed however the Visit
// ends in this process but by gg's exit, which leaves it as a killed gg would, for the Visit's resume to replace.
export async function during<Result>(runContext: RunContext, work: () => Promise<Result>): Promise<Result> {
  const path = visitPath(runContext);
  if (path === null) return work();
  const scratch = { git: runContext.git, worktree: runContext.record.worktree, path, log: runContext.log };
  let result: Result;
  try {
    await create(scratch);
    result = await work();
  } catch (err) {
    if (!effectErrors.fatal(err)) await remove(scratch);
    throw err;
  }
  await remove(scratch);
  return result;
}

// At a Run's start: every leftover scratch directory of the repository, a detached worktree under the root, removed
// with its entry, except one whose Ticket's lock another process holds: that Ticket's Run may be using it.
export async function sweep(options: {
  git: ScratchGit;
  mainRoot: string;
  root: string;
  commonDir: string;
  locks: Pick<locksModule.Locks, 'tryAcquire' | 'release'>;
  log: (line: string) => void;
}): Promise<void> {
  const { git, mainRoot, root, commonDir, locks, log } = options;
  const rootKey = paths.pathKey(root);
  for (const path of await git.detachedWorktrees(mainRoot)) {
    if (paths.pathKey(dirname(path)) !== rootKey) continue;
    const lock = await locks.tryAcquire(commonDir, `ticket-${basename(path).replace(/\..*/s, '')}`);
    if (!lock) continue;
    try {
      await remove({ git, worktree: mainRoot, path, log });
    } finally {
      await locks.release(lock);
    }
  }
}
