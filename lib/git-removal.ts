// What closing out a merged Ticket asks of git, for lib/git.ts alone: whether its PR holds the branch, and the removal
// of its worktree, its branch and its Rescue Refs (#825).
import type * as github from './github.ts';

export function removalVerbs() {
  // Removes a worktree's folder and git's entry for it. Run again, it finishes a removal that was cut short. A folder
  // another program holds is left whole, with its entry, and the call throws.
  async function removeWorktree(_mainRoot: string, _path: string): Promise<void> {}

  // Deletes a ref, a branch by its full name, only while it still holds `sha`; one that moved is kept, and the call
  // throws.
  async function deleteRef(_cwd: string, _ref: string, _sha: string): Promise<void> {}

  // Whether the PR's head commit holds `sha`. A head this machine lacks is fetched from the PR; one that cannot be
  // fetched throws.
  async function prHolds(
    _cwd: string,
    _sha: string,
    _pr: Pick<github.PullRequestView, 'number' | 'headRefOid'>,
  ): Promise<boolean> {
    return false;
  }
  return { removeWorktree, deleteRef, prHolds };
}
