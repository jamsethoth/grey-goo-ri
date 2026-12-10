// What a worktree holds that its HEAD does not, for lib/git.ts alone: git status's untracked and changed paths, and the
// edits an index flag hides from it. Neither read takes a lock or writes to git (#675 D1 D).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type * as git from './git.ts';

// A submodule's entry is a commit, not a file to hash.
const GITLINK = '160000';

export function statusVerbs({ runGit, listPaths }: git.Runner) {
  // status would refresh and write the index; --no-optional-locks keeps it read-only. A move is both of its paths.
  async function statusPaths(cwd: string) {
    const args = ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all'];
    const untracked: string[] = [];
    const changed: string[] = [];
    for (const entry of await listPaths(args, cwd)) {
      // An ordinary entry gives 7 fields before its path, an unmerged one 9.
      const path = entry.match(/^1 (?:\S+ ){7}(.*)$/s)?.[1] ?? entry.match(/^u (?:\S+ ){9}(.*)$/s)?.[1];
      if (path !== undefined) changed.push(path);
      else if (entry.startsWith('? ')) untracked.push(entry.slice(2));
    }
    return { untracked, changed };
  }

  // git status trusts a file assume-unchanged (a lowercase tag) or skip-worktree (S) marks, so each such file is hashed
  // as `add` would, without -w so nothing is written, and named when it is gone or its hash is not its index copy's.
  async function hiddenEdits(cwd: string) {
    const marked = (await listPaths(['ls-files', '-v', '-s', '-z'], cwd)).flatMap((entry) => {
      const [, tag = '', mode, sha = '', path = ''] = entry.match(/^(\S) (\S+) (\S+) \S+\t(.*)$/s) ?? [];
      return (tag !== tag.toUpperCase() || tag === 'S') && mode !== GITLINK ? [{ sha, path }] : [];
    });
    const present = marked.filter(({ path }) => existsSync(join(cwd, path)));
    const input = present.map(({ path }) => `${path}\n`).join('');
    const hashes = present.length
      ? (await runGit(['hash-object', '--stdin-paths'], { cwd, input })).stdout.split('\n')
      : [];
    return marked
      .filter((entry) => !present.includes(entry) || hashes[present.indexOf(entry)]?.trim() !== entry.sha)
      .map(({ path }) => path);
  }
  return { statusPaths, hiddenEdits };
}
