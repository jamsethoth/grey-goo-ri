// What a worktree holds that its HEAD does not, for lib/git.ts alone: git status's untracked and changed paths, read
// with no lock and nothing written (#675 D1 D).
import type * as git from './git.ts';

export function statusVerbs({ listPaths }: git.Runner) {
  // status would refresh and write the index; --no-optional-locks keeps it read-only. A move is both of its paths.
  async function statusPaths(cwd: string) {
    const args = ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'];
    const untracked: string[] = [];
    const changed: string[] = [];
    // Each entry is two status letters, a space and the path; `??` marks an untracked one.
    for (const entry of await listPaths(args, cwd)) (entry.startsWith('??') ? untracked : changed).push(entry.slice(3));
    return { untracked, changed };
  }
  return { statusPaths };
}
