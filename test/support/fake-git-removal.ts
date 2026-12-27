// The fake git's removals and its check of what a PR holds: lib/git.ts's removeWorktree, deleteRef and prHolds over the
// fake's store (test/support/fake-git.ts), and the step a person takes on GitHub that prHolds answers for.
import { rmSync } from 'node:fs';
import type * as github from '../../lib/github.ts';
import * as paths from '../../lib/paths.ts';
import * as fakeGitStore from './fake-git-store.ts';

const HEADS = 'refs/heads/';

export function removalVerbs({ store, placeAt, ancestors }: fakeGitStore.Parts) {
  return {
    async removeWorktree(mainRoot: string, path: string): Promise<void> {
      const { repo } = placeAt(mainRoot);
      rmSync(path, { recursive: true, force: true });
      repo.worktrees = repo.worktrees.filter((worktree) => paths.pathKey(worktree.path) !== paths.pathKey(path));
    },
    async deleteRef(cwd: string, ref: string, sha: string): Promise<void> {
      const { refs, branches } = placeAt(cwd).repo;
      const [held, name] = ref.startsWith(HEADS) ? [branches, ref.slice(HEADS.length)] : [refs, ref];
      if (held.get(name) !== sha) throw fakeGitStore.fail(`error: cannot lock ref '${ref}': expected ${sha}`);
      held.delete(name);
    },
    async prHolds(
      cwd: string,
      sha: string,
      { number, headRefOid }: Pick<github.PullRequestView, 'number' | 'headRefOid'>,
    ): Promise<boolean> {
      const { repo } = placeAt(cwd);
      const pull = repo.pulls.get(number);
      if (!store.commits.has(headRefOid) && repo.reachable && pull) store.commits.set(pull.sha, pull.commit);
      if (!store.commits.has(headRefOid))
        throw fakeGitStore.fail(`fatal: couldn't find remote ref refs/pull/${number}/head`);
      return ancestors(headRefOid).has(sha);
    },
  };
}

// GitHub's "Update branch": a commit on `parent` that only origin has, as the PR's head, until a fetch of it.
export const updatePr =
  ({ store, placeAt }: fakeGitStore.Parts) =>
  (mainRoot: string, number: number, parent: string) => {
    const sha = store.putCommit(store.commit(parent).tree, [parent], 'update branch');
    placeAt(mainRoot).repo.pulls.set(number, { sha, commit: store.commit(sha) });
    store.commits.delete(sha);
    return sha;
  };
