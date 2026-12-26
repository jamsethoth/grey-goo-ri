// A fault's next step (#815): what its stop advises after its reason, for `lib/terminal.ts` alone: a fix sentence
// chosen by the kind of fault, then the hand-back. The advice follows the reason in the fault's comment and log line,
// and is never part of its Terminal Reason.
import * as effectErrors from './effect-errors.ts';
import * as effects from './effects/index.ts';
import * as flow from './flow.ts';
import type * as model from './model.ts';
import type * as outcome from './outcome.ts';
import type * as record from './record.ts';

// Every fault no class explains: an unexpected one, class unknown, an admission step that threw.
const READ_ERROR =
  'Read the error in this comment: fix what it names on this machine or in the repository; if it names nothing ' +
  'there, it may be a fault in gg.';

// How a remote Action failed: whether its retries ran out, and whether its Effect is a push.
interface Failed {
  spent: boolean;
  push: boolean;
}

// The fix sentence of each Failure Class. Waiting is the fix only when retries ran out: a final failure of a class gg
// retries is unexpected. A spent push names it, as its Terminal Reason does; every other remote Effect lands on GitHub.
const FIXES: Record<outcome.FailureClass, (failed: Failed) => string> = {
  transient: ({ spent, push }) => {
    if (!spent) return READ_ERROR;
    return push ? 'Wait until the push goes through again.' : 'Wait until GitHub answers again.';
  },
  'rate-limited': ({ spent }) => (spent ? 'Wait until the rate limit resets.' : READ_ERROR),
  auth: () => 'Sign in again, with gh auth login or the git credential the error names.',
  quota: () => READ_ERROR,
  budget: () => READ_ERROR,
  permission: () =>
    'Give the account gg runs as the access the error names, such as a token scope or a branch protection rule.',
  rejected: () => 'The remote rejected the push: bring the branch to a state it accepts, as the error says.',
  invalid: () => 'GitHub refused the request itself, so the same request fails again: change what the error names.',
  unknown: () => READ_ERROR,
};

// The fix sentence of a fault: by the class its retries ran out on, or its final remote failure's, else the unexpected
// fault's.
function fix(err: unknown): string {
  const spent = err instanceof effectErrors.RetriesExhaustedError;
  const failed = spent
    ? err.spent
    : (err as { remoteFailure?: effectErrors.FinalRemoteFailure } | null | undefined)?.remoteFailure;
  if (!failed) return READ_ERROR;
  return FIXES[failed.failureClass]({ spent, push: effects.lookup(failed.effect)?.remote === 'origin' });
}

// What a fault's hand-back reads: the Ticket's record, the Vertex or end state its Terminal Reason names, the end its
// report interrupted, the pinned Flow, and whether the Ticket's worktree directory exists.
export interface Faulted {
  record: Pick<record.ExecutionRecord, 'ticket' | 'visits'>;
  vertex: string;
  worktreeExists: boolean;
  interrupted: record.TerminalStop['interrupted'];
  flow: model.ResolvedFlow;
}

// The Vertex that led to the end a fault interrupted, when a resume takes it: the Flow still has it, and it has not
// used its Visit Bound.
function ledToEnd({ record: executionRecord, interrupted, flow: resolved }: Faulted): string | null {
  const vertex = interrupted?.terminalReason.decidedBy.vertex;
  if (vertex === undefined || flow.isEnd(vertex)) return null;
  const target = resolved.ticket.vertices.get(vertex);
  if (!target) return null;
  return target.max === null || (executionRecord.visits.get(vertex) ?? 0) < target.max ? vertex : null;
}

// The commands that hand the Ticket back. A fault at a Vertex resumes there, or, when gg never made the worktree a
// resume runs git in, starts over. One in an end's report had nothing of the Flow left to run: it resumes at the
// Vertex that led to the end, or the person picks one the Flow has.
function handBack(faulted: Faulted): string {
  const { vertex, interrupted } = faulted;
  const { ticket } = faulted.record;
  const abandon = `To forget its position instead, run \`gg work abandon ${ticket}\`.`;
  if (!flow.isEnd(vertex))
    return faulted.worktreeExists
      ? `Then commit or discard any changes in the worktree, and run \`gg work resume ${ticket} --at ${vertex}\`, ` +
          `which starts a new Visit of ${vertex} from the branch as it is now. ${abandon}`
      : 'gg made no worktree for the Ticket, so there is nothing to resume: run ' +
          `\`gg work abandon ${ticket}\`, which forgets its position, then run \`gg run ${ticket}\` again.`;
  const reached = interrupted
    ? `The Ticket had already reached ${interrupted.terminal}, and only gg's report of it failed: what that end ` +
      'leaves to do is under Interrupted below. '
    : '';
  const led = ledToEnd(faulted);
  if (led !== null)
    return (
      `${reached}To have gg go on, commit or discard any changes in the worktree, then run ` +
      `\`gg work resume ${ticket} --at ${led}\`, which starts a new Visit of ${led}, the Vertex that led to that ` +
      `end, from the branch as it is now. To record it as finished by hand, once its PR is merged, run ` +
      `\`gg work done ${ticket}\`. ${abandon}`
    );
  return (
    `${reached}To run a Vertex again, run \`gg work resume ${ticket} --at <vertex>\` with a Vertex the Flow has: ` +
    `${[...faulted.flow.ticket.vertices.keys()].join(', ')}. To record it as finished by hand, run ` +
    `\`gg work done ${ticket}\`. ${abandon}`
  );
}

// A fault's next step: its fix sentence, then its hand-back.
export const nextStep = (err: unknown, faulted: Faulted): string => `${fix(err)} ${handBack(faulted)}`;
