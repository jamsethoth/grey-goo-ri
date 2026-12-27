// The fake git's removals and its check of what a PR holds: lib/git.ts's removeWorktree, deleteRef and prHolds over the
// fake's store (test/support/fake-git.ts), and the step a person takes on GitHub that prHolds answers for.
import type * as github from '../../lib/github.ts';
import type * as fakeGitStore from './fake-git-store.ts';

export function removalVerbs(_parts: fakeGitStore.Parts) {
  return {
    async removeWorktree(_mainRoot: string, _path: string): Promise<void> {},
    async deleteRef(_cwd: string, _ref: string, _sha: string): Promise<void> {},
    prHolds: async (
      _cwd: string,
      _sha: string,
      _pr: Pick<github.PullRequestView, 'number' | 'headRefOid'>,
    ): Promise<boolean> => false,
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
