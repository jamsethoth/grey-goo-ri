// The Rescue Ref and the write-ahead reset: one mechanism, which a failure routed to another Vertex (R5a), a change of
// Agent within an Action (ADR 0037 point 5) and an Interrupted Attempt (#68, ADR 0011) share. Whatever is rescued moves
// out of the worktree and is kept under refs/gg/rescue/, until `gg work done` closes out the merged Ticket (#825) or
// `gg work reset` removes it; each Effect is write-ahead, so a crash neither repeats nor skips one.
import * as attempt from './attempt.ts';
import * as bounds from './bounds.ts';
import * as checks from './checks.ts';
import * as config from './config.ts';
import * as effectErrors from './effect-errors.ts';
import * as rescueEffect from './effects/rescue.ts';
import * as resetEffect from './effects/reset.ts';
import * as sideEffect from './effects/side-effect.ts';
import * as events from './events.ts';
import type * as fallback from './fallback.ts';
import * as integrity from './integrity.ts';
import * as marker from './marker.ts';
import * as reconcile from './reconcile.ts';
import type { RunContext } from './run-context.ts';
import * as terminal from './terminal.ts';
import type * as visit from './visit.ts';
import type * as visitScope from './visit-scope.ts';
import * as writeAhead from './write-ahead.ts';

// A marker's colons are not valid in a ref name (ADR 0011).
export const rescueRef = (actionMarker: string): string => `refs/gg/rescue/${config.sha256(actionMarker)}`;

const { held } = rescueEffect;

const isEnding = (err: unknown) => effectErrors.fatal(err) || err instanceof effectErrors.EarlyTerminalError;

// The History item is saved with the reset's evidence, so Reconciliation adds it exactly once. The intent saves what
// git clean leaves, so a crash after the reset can still finish the restore.
export async function reset(
  runContext: RunContext,
  { actionIdentity, ...given }: { actionIdentity: marker.ActionIdentity } & Omit<resetEffect.Payload, 'left'>,
) {
  const { record: executionRecord, git } = runContext;
  // The worktree as the agent left it: at admission, only dirty state that still matches this is proven the agent's.
  // The ignored Protected Files and tests are in it too: the tree cannot see them, but the restore rewrites them.
  const left = await attempt.whileBusy(runContext, async () => ({
    ...(await runContext.integrity.snapshot(executionRecord.worktree)),
    files: given.untracked
      ? await runContext.integrity.ignoredFiles(executionRecord.worktree, given.untracked.within)
      : {},
  }));
  const payload: resetEffect.Payload = {
    ...given,
    left: { head: left.head, index: left.index, tree: left.tree, files: left.files },
  };
  await attempt.whileBusy(runContext, () =>
    sideEffect.sideEffect(runContext, {
      actionMarker: runContext.markerOf(actionIdentity),
      effect: resetEffect.effect,
      payload,
    }),
  );
}

interface Rescuing {
  actionIdentity: marker.ActionIdentity;
  baseline: integrity.IntegrityBaseline;
  // The sentence the History item starts with: what failed.
  failure: string;
  // The rescue's and the reset's own Action ids, which keep one caller's markers and refs apart from another's.
  ids?: RescueIds;
  // The baseline is the Attempt's own, not the Visit's.
  ownBaseline?: boolean;
}
interface RescueIds {
  rescue: string;
  reset: string;
}
const ROUTED: RescueIds = { rescue: 'rescue', reset: 'reset' };
// An Interrupted Attempt's: no Procedure may declare them (lib/validate/actions.ts), nor collide with a routed rescue.
const INTERRUPTED: RescueIds = { rescue: rescueEffect.INTERRUPTED_RESCUE, reset: 'interrupted-reset' };
type RollbackSet = integrity.RollbackSet;

// The worktree is the baseline's: its HEAD, its index, its tree, and the untracked files a restore would put back.
async function atBaseline(
  runContext: RunContext,
  { head, own }: integrity.IntegrityBaseline,
  untracked: RollbackSet,
): Promise<boolean> {
  const worktree = runContext.record.worktree;
  const now = await runContext.integrity.snapshot(worktree);
  if (now.head !== head || now.index !== own.index || now.tree !== own.tree) return false;
  return integrity.sameFiles(untracked.files, await runContext.integrity.untrackedFiles(worktree, untracked.within));
}

// What the rescue is to make, read before its intent, or null when the worktree equals the baseline, with nothing to
// rescue (N4). A reset touches only what gg's records prove the agent's (R5d): the agent cannot have moved HEAD or the
// index without an Integrity Violation, so that holds. An unmerged index never reaches a reset: a snapshot faults on
// it, or, once a rescue has begun, the ref's verification or the reset's own snapshot holds.
async function planRescue(
  runContext: RunContext,
  { actionIdentity, baseline, failure, ids = ROUTED, ownBaseline }: Rescuing,
  untracked: RollbackSet,
): Promise<rescueEffect.Payload | null> {
  const { record: executionRecord, git } = runContext;
  const { worktree } = executionRecord;
  if (await atBaseline(runContext, baseline, untracked)) return null;
  const left = await runContext.integrity.snapshot(worktree);
  if (left.head !== baseline.head || left.index !== baseline.own.index)
    throw held(
      `HEAD or the index moved since the ${ownBaseline ? 'Attempt' : 'Visit'}'s baseline when ${failure}, so it ` +
        "cannot be proven the agent's; no Rescue Ref was made and nothing was reset.",
    );
  const actionMarker = runContext.markerOf({ ...actionIdentity, action: ids.rescue });
  const tree = await git.rescueTree(worktree, { within: untracked.within });
  const message = `gg rescue: ${failure}\n\n${marker.markerTrailer(actionMarker)}`;
  const commit = await git.rescueCommit(worktree, { tree, parent: left.head, message });
  return { ref: rescueRef(actionMarker), commit, tree, parent: left.head, left };
}

// A rescue that does not hold what is in the worktree would lose work in the reset.
async function verifyRef(runContext: RunContext, { ref }: rescueEffect.Payload, untracked: RollbackSet) {
  const { git, record: executionRecord } = runContext;
  const { worktree } = executionRecord;
  const now = await git.rescueTree(worktree, { within: untracked.within });
  if (now !== (await git.treeOf(worktree, ref)))
    throw held(`Rescue Ref ${ref} does not match the worktree, which something has changed since; nothing was reset.`);
}

// The uncommitted files a baseline started with, which the reset to its HEAD dropped: an earlier pass's work. Whatever
// was changed since that reset is in no Rescue Ref, so it is never overwritten; a file already put back, by a restore
// a crash cut short, is no change.
async function restoreUncommitted(
  { git, integrity: assertions, record: { worktree } }: RunContext,
  { own }: integrity.IntegrityBaseline,
  untracked: RollbackSet,
) {
  const now = await assertions.snapshot(worktree);
  const notBack = new Set((await git.treeDiff(worktree, now.tree, own.tree)).map(({ path }) => path));
  const changed = (await git.treeDiff(worktree, own.index, now.tree)).map(({ path }) => path);
  const files = await assertions.untrackedFiles(worktree, untracked.within);
  // The tree cannot see an ignored file.
  const ignored = Object.keys(await assertions.ignoredFiles(worktree, untracked.within));
  const foreign = [...changed.filter((path) => notBack.has(path)), ...ignored].find(
    (path) => !integrity.sameFile(files[path], untracked.files[path]),
  );
  if (foreign !== undefined) throw new Error(`${foreign} was changed since the reset`);
  await git.restoreTree(worktree, own.tree);
  // git may write a file with other line endings than the saved bytes.
  await assertions.restoreUntracked(worktree, untracked);
}

// The reset once its ref holds the work, and the restore of the baseline's uncommitted files, checked against the
// baseline. Either one failing holds with the state rescued.
async function resetRescued(
  runContext: RunContext,
  { actionIdentity, baseline, failure, ids = ROUTED, ownBaseline }: Rescuing,
  { ref }: rescueEffect.Payload,
  untracked: RollbackSet,
) {
  const named = `Rescue Ref ${ref} keeps the work`;
  const start = ownBaseline ? "that Attempt's baseline head" : "the Visit's baseline head";
  try {
    await reset(runContext, {
      actionIdentity: { ...actionIdentity, action: ids.reset },
      baseline: baseline.head,
      history: {
        kind: 'rescued',
        text: `${failure}. ${named}, and the worktree was reset to ${start}.`,
      },
      untracked,
    });
    if (baseline.own.tree !== baseline.own.index)
      await attempt.whileBusy(runContext, () => restoreUncommitted(runContext, baseline, untracked));
  } catch (err) {
    if (isEnding(err)) throw err;
    throw held(`The reset after ${failure} failed: ${(err as Error).message}. ${named}; nothing more was discarded.`);
  }
  if (!(await attempt.whileBusy(runContext, () => atBaseline(runContext, baseline, untracked))))
    throw held(`The reset after ${failure} did not leave the worktree at its baseline. ${named}.`);
}

// Rescues the worktree to a Rescue Ref and resets it to `baseline`, or does nothing and returns null when it already
// equals it (N4). The caller must first have confirmed the work's writers gone (N1, L6): a surviving writer could write
// after the ref's verification. Without that, `reset: false` only rescues. Anything that cannot be proven or done holds
// the Ticket, naming the ref.
export async function rescueAndReset(
  runContext: RunContext,
  rescuing: Rescuing,
  { reset: resetting = true }: { reset?: boolean } = {},
): Promise<{ ref: string; commit: string } | null> {
  const { actionIdentity, baseline, ids = ROUTED } = rescuing;
  const { record: executionRecord, protectedPaths } = runContext;
  const actionMarker = runContext.markerOf({ ...actionIdentity, action: ids.rescue });
  const resetMarker = runContext.markerOf({ ...actionIdentity, action: ids.reset });
  const { testPaths } = executionRecord.configurationSnapshot!;
  const untracked = integrity.rollbackSet(baseline, protectedPaths, checks.testPathSet(testPaths));

  const intent = writeAhead.findEntry(executionRecord, actionMarker, 'intent');
  const intended = intent && writeAhead.payloadOf(intent, rescueEffect.readPayload);
  const payload = intended ?? (await attempt.whileBusy(runContext, () => planRescue(runContext, rescuing, untracked)));
  if (!payload) return null;
  // Not busy as a whole: its Effects are bracketed one by one, the reset's by the reset, and the brackets do not nest.
  await attempt.run(runContext, {
    actionIdentity: { ...actionIdentity, action: ids.rescue },
    busy: false,
    work: async () => {
      await attempt.whileBusy(runContext, () =>
        sideEffect.sideEffect(runContext, { actionMarker, effect: rescueEffect.effect, payload, deferred: true }),
      );
      if (!resetting) return;
      if (!writeAhead.findEntry(executionRecord, resetMarker, 'intent')) {
        await attempt.whileBusy(runContext, () => verifyRef(runContext, payload, untracked));
        effectErrors.crashPoint(runContext, resetMarker, 'before-intent');
      }
      await resetRescued(runContext, rescuing, payload, untracked);
    },
    finish: () => ({ resolution: attempt.EFFECT_COMPLETED }),
  });
  return { ref: payload.ref, commit: payload.commit };
}

// A failed or stopped write Vertex whose effective target is a Vertex (R5a, U5): its work moves to a Rescue Ref and the
// worktree back to the Visit's baseline, and the ref is the Vertex's `rescue` output (W3), which the caller records to
// be saved with the next Vertex's entry. A Visit with no baseline ran no agent, and a read-only one wrote nothing.
// Before the traversal counts, so a crash here routes the same way again.
export async function rescueRouted(
  runContext: RunContext,
  baseline: integrity.IntegrityBaseline | null,
  { actionIdentity, resolution }: { actionIdentity: marker.ActionIdentity; resolution: visitScope.ActionResolution },
) {
  const executionRecord = runContext.record;
  const { access, testPaths } = executionRecord.configurationSnapshot!;
  if (!baseline || access === 'read-only' || !bounds.routesToVertex(runContext, resolution.outcome)) return null;
  const rescued = await rescueAndReset(runContext, {
    actionIdentity: { ...actionIdentity, attempt: resolution.attempt ?? 1 },
    baseline,
    failure: `${terminal.actionText(actionIdentity)} at ${actionIdentity.vertex} ended with ${resolution.outcome}`,
  });
  if (!rescued) return null;
  const files = await attempt.whileBusy(runContext, () =>
    runContext.git.diffStats(executionRecord.worktree, baseline.head, rescued.commit),
  );
  return {
    ref: rescued.ref,
    diffStat: events.diffStats(files, testPaths),
    output: resolution.output ?? resolution.reason ?? '',
  };
}

// Every change of Agent within an Action starts clean, a return to the Vertex's own included (ADR 0037 point 5, #611
// Q5 A): a writing Agent's work since the Visit's baseline goes to a Rescue Ref and the worktree back to that baseline,
// as a routed failure's does, before the next Attempt: the Attempt before it, or a recovery pass's first Attempt's, the
// last of the pass before, whose Agent is left.
export async function startClean(
  runContext: RunContext,
  { previous, name, left }: fallback.RunningAgent,
): Promise<void> {
  const baseline = runContext.record.visitState?.firstAttemptBaseline;
  if (!baseline || runContext.record.configurationSnapshot!.access === 'read-only') return;
  const actionIdentity = left!;
  const { attempt: number, action, vertex } = actionIdentity;
  const failure = `Attempt ${number} of ${action} at ${vertex} ran as ${previous}, and ${name} takes the next one`;
  await rescueAndReset(runContext, { actionIdentity, baseline, failure });
}

// An Interrupted Attempt is retried once; a second interruption of the same Action holds (ADR 0011).
const CRASH_BUDGET = 1;

const interruptedHold = (reason: string, advice = reconcile.INTERRUPTED_ADVICE) =>
  new effectErrors.EarlyTerminalError({ next: 'hold', name: 'interrupted-attempt', reason, advice });

// After the reset nothing in the worktree is left to restore: the Rescue Refs keep the work. A recovery pass may have
// made none.
const resetAdvice = (ownBaseline: boolean, kept: string) => {
  const show = '`git show` a Rescue Ref above to see the work it keeps.';
  if (!ownBaseline) return `The worktree is at the Visit's baseline; ${show}`;
  return `The worktree is where that Attempt started, with any uncommitted files it had then.${kept && ` ${show}`}`;
};

// The Attempt an Action Marker names, in the Visit at the cursor, whose Procedure its Events name.
function attemptOf(executionRecord: RunContext['record'], actionMarker: string): marker.ActionIdentity {
  const { vertex, visit, action, recovery, attempt } = marker.partsOf(actionMarker);
  const procedure = executionRecord.configurationSnapshot?.procedure.name ?? null;
  return { vertex, visit: Number(visit), procedure, action, recovery: Number(recovery), attempt: Number(attempt) };
}

// An Interrupted Attempt at resume (ADR 0011, N1): its work, whoever wrote it (V9), is rescued to a Rescue Ref and,
// once its processes are known gone, reset to the Attempt's baseline and retried in a fresh Session, once. The rescue
// and the reset are each write-ahead, so a crash resumes at the next. Anything else holds the Ticket, naming the Rescue
// Refs.
export async function recoverInterrupted(runContext: RunContext): Promise<void> {
  const executionRecord = runContext.record;
  const interrupted = writeAhead.openIntents(executionRecord).find((entry) => entry.effect === 'call');
  if (!interrupted) return;
  const actionIdentity = attemptOf(executionRecord, interrupted.actionMarker);
  const { baseline: own, containment } = writeAhead.payloadOf(interrupted, writeAhead.readCallPayload);
  // A first pass goes back to where the Visit started, as a routed failure does, and the Rescue Ref keeps its earlier
  // Attempts' work (D2). A recovery pass goes back to where the Attempt started, so the finished pass's work stays
  // (#822).
  const ownBaseline = actionIdentity.recovery > 0;
  const baseline = (ownBaseline ? null : executionRecord.visitState?.firstAttemptBaseline) ?? own;
  const { action, vertex, attempt: number } = actionIdentity;
  const failure =
    `Attempt ${number} of ${action} at ${vertex}, Action Marker ${interrupted.actionMarker}, ` + 'was interrupted';
  // Only a job's kill-on-close proves the call's processes gone; a missing kind is a crash before it was saved (N1).
  const contained = containment?.kind === 'job';
  // Every hold names each Rescue Ref of the Action's interrupted Attempts that its reason does not already name.
  const named = (reason: string) => rescueEffect.namingInterrupted(executionRecord, interrupted.actionMarker, reason);
  try {
    const rescuing = { actionIdentity, baseline, failure, ids: INTERRUPTED, ownBaseline };
    await rescueAndReset(runContext, rescuing, { reset: contained });
  } catch (err) {
    if (!(err instanceof effectErrors.EarlyTerminalError) || err.ending.next !== 'hold') throw err;
    throw interruptedHold(named(err.ending.reason));
  }
  const kept = named('');
  if (!contained)
    throw interruptedHold(
      `${failure} outside a job that ends its processes, so one may still write; nothing was reset.${kept}`,
    );
  const key = marker.actionKeyOf(actionIdentity);
  const spent = executionRecord.retries[key]?.crash ?? 0;
  if (spent >= CRASH_BUDGET)
    throw interruptedHold(
      `${failure} again after its crash retry, and the worktree was reset to its baseline.${kept}`,
      resetAdvice(ownBaseline, kept),
    );
  // Spent and counted toward the Action Cap before the retry launches, in the save that completes the intent and moves
  // the cursor to the next Attempt: `enter` counts no Attempt the cursor already names.
  (executionRecord.retries[key] ??= {}).crash = spent + 1;
  executionRecord.attempts += 1;
  executionRecord.cursor = { ...executionRecord.cursor, attempt: (actionIdentity.attempt ?? 1) + 1 };
  attempt.endInterrupted(runContext, interrupted.actionMarker);
}
