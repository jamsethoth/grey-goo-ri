// The fake git's detached worktrees, which a Visit's scratch directory is made as (ADR 0039): lib/git.ts's
// addDetachedWorktree, detachedWorktrees and pruneWorktrees over the fake's store (test/support/fake-git.ts).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as paths from '../../lib/paths.ts';
import * as fakeGitStore from './fake-git-store.ts';

export function detachedVerbs({ store, placeAt, headOf, writeFiles }: fakeGitStore.Parts) {
  return {
    async addDetachedWorktree(worktree: string, path: string) {
      const place = placeAt(worktree);
      const head = headOf(place);
      const files = store.tree(store.commit(head).tree);
      const marker = `gitdir: fake ${fakeGitStore.sha1(`${paths.pathKey(path)}${++store.counter.order}`)}\n`;
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, '.git'), marker);
      writeFiles(path, files);
      place.repo.worktrees.push({ path, branch: null, head, index: new Map(files), marker });
    },
    // git lists worktrees by their canonical paths, with forward slashes on Windows too.
    detachedWorktrees: async (mainRoot: string) =>
      placeAt(mainRoot)
        .repo.worktrees.filter((worktree) => !worktree.main && !worktree.branch)
        .map((worktree) => paths.canonical(worktree.path).replaceAll('\\', '/')),
    // An entry whose directory has lost its .git file is gone, as git prunes it.
    async pruneWorktrees(mainRoot: string) {
      const { repo } = placeAt(mainRoot);
      repo.worktrees = repo.worktrees.filter((worktree) => worktree.main || existsSync(join(worktree.path, '.git')));
    },
  };
}
