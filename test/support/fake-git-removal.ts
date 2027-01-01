// The fake git's removals and its check of what a PR holds: lib/git.ts's removalLoss, removeWorktree and prHolds over
// the fake's store (test/support/fake-git.ts), and the step a person takes on GitHub that prHolds answers for. It has
// no index flags, no alias of a branch, no sparse checkout and no submodule, and never moves a folder aside.
import { existsSync, rmSync } from 'node:fs';
import type * as github from '../../lib/github.ts';
import * as paths from '../../lib/paths.ts';
import * as fakeGitStatus from './fake-git-status.ts';
import * as fakeGitStore from './fake-git-store.ts';

const HEADS = 'refs/heads/';
type RefDelete = { ref: string; commit: string };

// Deletes every ref of `deletes`, or none: one that no longer holds its commit is named, a branch by its short name.
function deleteRefs(repo: fakeGitStore.Repo, deletes: RefDelete[]) {
  const held = deletes.map(({ ref, commit }) => {
    const [holder, name] = ref.startsWith(HEADS) ? [repo.branches, ref.slice(HEADS.length)] : [repo.refs, ref];
    return { holder, name, moved: holder.get(name) !== commit };
  });
  const moved = held.filter((ref) => ref.moved).map(({ name }) => name);
  if (moved.length) throw fakeGitStore.fail(`${moved.join(', ')} moved while gg work done ran; nothing was changed`);
  for (const { holder, name } of held) holder.delete(name);
}

export function removalVerbs(parts: fakeGitStore.Parts) {
  const { store, placeAt, ancestors } = parts;
  async function lossIn(mainRoot: string, path: string, branch: string): Promise<string | null> {
    if (!existsSync(path)) return null;
    const found = (() => {
      try {
        return placeAt(path);
      } catch {
        return null; // not a worktree
      }
    })();
    if (found?.repo !== placeAt(mainRoot).repo || found.worktree.branch !== branch)
      return `${path} is not a worktree on ${branch}`;
    const { untracked, changed } = await fakeGitStatus.statusVerbs(parts).statusPaths(path);
    return untracked.length + changed.length > 0
      ? `${path} has uncommitted changes; discard them, or save them on another branch`
      : null;
  }
  return {
    async removalLoss(mainRoot: string, path: string, branch: string): Promise<string | null> {
      const elsewhere = placeAt(mainRoot).repo.worktrees.find(
        (worktree) => worktree.branch === branch && paths.pathKey(worktree.path) !== paths.pathKey(path),
      );
      const listed = elsewhere && paths.canonical(elsewhere.path).replaceAll('\\', '/');
      return (await lossIn(mainRoot, path, branch)) ?? (listed ? `${branch} is checked out in ${listed}` : null);
    },
    // Every ref of `deletes` goes with the worktree, or nothing does.
    async removeWorktree(mainRoot: string, path: string, branch: string, deletes: RefDelete[] = []): Promise<void> {
      const loss = await lossIn(mainRoot, path, branch);
      if (loss) throw fakeGitStore.fail(loss);
      const { repo } = placeAt(mainRoot);
      deleteRefs(repo, deletes);
      rmSync(path, { recursive: true, force: true });
      repo.worktrees = repo.worktrees.filter((worktree) => paths.pathKey(worktree.path) !== paths.pathKey(path));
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
