// What gg work done checks and removes of a ready-for-qa Ticket whose PR a person merged, for lib/work.ts alone (#825):
// its worktree, its branch and its Rescue Refs, once closing out loses no uncommitted change and no commit of the
// branch's that the PR lacks.
import { existsSync } from 'node:fs';
import * as rescueEffect from './effects/rescue.ts';
import type * as github from './github.ts';
import * as lockedGit from './locked-git.ts';
import type * as locks from './locks.ts';
import * as paths from './paths.ts';
import type * as record from './record.ts';
import type * as runContext from './run-context.ts';
import * as writeAhead from './write-ahead.ts';

type Ticket = Pick<record.ExecutionRecord, 'ticket' | 'state' | 'worktree' | 'branch' | 'writeAheadLog'>;
interface CloseOut {
  git: runContext.RunGit;
  gh: Pick<github.Gh, 'viewPr'>;
  mainRoot: string;
  log: (line: string) => void;
}

const again = (ticket: number) => `run gg work done ${ticket} again`;

// The number of the Ticket's merged PR; a PR in any other state, or none, is refused with the reason.
function mergedPr(ticket: number, pr: github.PullRequest | undefined): number {
  if (!pr)
    throw new Error(`Ticket ${ticket} has no PR; gg work done takes a ready-for-qa Ticket once its PR is merged`);
  if (pr.state === 'OPEN')
    throw new Error(`PR #${pr.number} of Ticket ${ticket} is open; merge it first, then ${again(ticket)}`);
  if (pr.state !== 'MERGED')
    throw new Error(
      `PR #${pr.number} of Ticket ${ticket} was closed unmerged; reopen and merge it, or give the Ticket back to gg ` +
        `with gg work resume ${ticket} --at <vertex>`,
    );
  return pr.number;
}

// Refuses each leftover that closing out would lose or break, before anything is removed (Q3 A); gives the branch's
// tip, or null when a person deleted it. No refusal says to commit: the PR would lack that commit too.
async function checkedTip({ git, gh, mainRoot }: CloseOut, { ticket, worktree, branch }: Ticket, number: number) {
  const refused = (why: string) => new Error(`${why}, then ${again(ticket)}; this one changed nothing`);
  const listed = await git.listWorktrees(mainRoot);
  const isOurs = ({ path }: { path: string }) => paths.pathKey(path) === paths.pathKey(worktree);
  if (existsSync(worktree)) {
    if (!listed.some((entry) => isOurs(entry) && entry.branch === branch))
      throw refused(
        `${worktree} is not Ticket ${ticket}'s worktree on ${branch}; save any work in it on another branch and ` +
          `check ${branch} out there, or move the folder away if it is your own`,
      );
    const { untracked, changed } = await git.statusPaths(worktree);
    if (untracked.length + changed.length > 0)
      throw refused(`${worktree} has uncommitted changes; discard them, or save them on another branch`);
  }
  const elsewhere = listed.find((entry) => entry.branch === branch && !isOurs(entry));
  if (elsewhere) throw refused(`${branch} is checked out in ${elsewhere.path}; check another branch out there`);
  const tip = await git.refTarget(mainRoot, git.branchRef(branch));
  if (tip !== null && !(await git.prHolds(mainRoot, tip, await gh.viewPr(number, mainRoot))))
    throw refused(
      `${branch} has commits its merged PR #${number} lacks; save them on another branch and take them off this one`,
    );
  return tip;
}

// Each Rescue Ref the record names, once.
const rescueRefs = ({ writeAheadLog }: Ticket) => [
  ...new Set(
    writeAheadLog
      .filter((entry) => entry.step === 'intent' && entry.effect === rescueEffect.effect.name)
      .map((entry) => writeAhead.payloadOf(entry, rescueEffect.readPayload).ref),
  ),
];

// The worktree goes first, since a folder in use is what may refuse; what is already gone is skipped, so gg work done
// run again finishes.
async function remove({ git, mainRoot, log }: CloseOut, executionRecord: Ticket, tip: string | null) {
  const { ticket, worktree, branch } = executionRecord;
  try {
    await git.removeWorktree(mainRoot, worktree);
    if (tip !== null) await git.deleteRef(mainRoot, git.branchRef(branch), tip);
    for (const ref of rescueRefs(executionRecord)) {
      const commit = await git.refTarget(mainRoot, ref);
      if (commit === null) continue;
      // Printed before the delete: a ref can hold a person's own edit (Q5 A), and nothing else names its commit after.
      log(`#${ticket} deletes Rescue Ref ${ref}, which holds ${commit}; git update-ref ${ref} ${commit} restores it`);
      await git.deleteRef(mainRoot, ref, commit);
    }
  } catch (err) {
    throw new Error(`${(err as Error).message}; Ticket ${ticket} is still ready-for-qa: ${again(ticket)}`);
  }
}

// Gives the number of the merged PR, or undefined for a Ticket in another state, which keeps all it has (Q2 A).
export async function closeOut(
  executionRecord: Ticket,
  given: {
    deps: runContext.Deps & { locks: locks.Locks };
    commonDir: string;
    cwd: string;
    log: (line: string) => void;
  },
): Promise<number | undefined> {
  if (executionRecord.state !== 'ready-for-qa') return undefined;
  const { deps, commonDir, cwd: mainRoot, log } = given;
  const number = mergedPr(executionRecord.ticket, await deps.gh.findPr(executionRecord.branch, mainRoot));
  // gg work done is handed git with no lock around its writes, and another Ticket's gg run may be writing.
  const git = lockedGit.lockedGit(deps.git, commonDir, { locks: deps.locks });
  const closing = { git, gh: deps.gh, mainRoot, log };
  await remove(closing, executionRecord, await checkedTip(closing, executionRecord, number));
  return number;
}
