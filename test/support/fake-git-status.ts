// The fake git's status reads, what a worktree holds that its HEAD does not: lib/git.ts's statusPaths and hiddenEdits
// over the fake's store (test/support/fake-git.ts).
import * as fakeGitPaths from './fake-git-paths.ts';
import type * as fakeGitStore from './fake-git-store.ts';

const { differing, isIgnored, sorted } = fakeGitPaths;

export function statusVerbs({ placeAt, treeFiles, disk, rulesOf }: fakeGitStore.Parts) {
  return {
    // Staged against HEAD, or on disk against the index; the fake makes no merges, so none is unmerged.
    async statusPaths(cwd: string) {
      const place = placeAt(cwd);
      const { index } = place.worktree;
      const onDisk = disk(place.worktree);
      const rules = rulesOf(place.worktree);
      const tracked: fakeGitPaths.Files = new Map([...onDisk].filter(([path]) => index.has(path)));
      return {
        untracked: sorted([...onDisk.keys()].filter((path) => !index.has(path) && !isIgnored(rules, path))),
        changed: sorted(new Set([...differing(treeFiles(place, 'HEAD'), index), ...differing(index, tracked)])),
      };
    },
    // shortcut: the fake sets no index flags, so no edit is hidden; flag tests stay on real git.
    hiddenEdits: async (cwd: string): Promise<string[]> => (placeAt(cwd), []),
  };
}
