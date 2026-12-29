// A fault's next step (#815): what its stop advises after its reason, for `lib/terminal.ts` alone: a fix sentence
// chosen by the kind of fault, then the hand-back. The advice follows the reason in the fault's comment and log line,
// and is never part of its Terminal Reason.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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

// What a fault's hand-back reads: the Ticket's record, whose worktree path it checks on disk, the Vertex or end state
// its Terminal Reason names, the end its report interrupted, and the pinned Flow, for a Vertex's Visit Bound.
export interface Faulted {
  record: Pick<record.ExecutionRecord, 'ticket' | 'execution' | 'visits' | 'worktree'>;
  vertex: string;
  interrupted: record.TerminalStop['interrupted'];
  flow: model.ResolvedFlow;
}

// Whether a Vertex the pinned Flow has has used its Visit Bound, so gg refuses a resume there.
function boundUsed({ record: executionRecord, flow: resolved }: Faulted, vertex: string): boolean {
  const max = resolved.ticket.vertices.get(vertex)?.max ?? null;
  return max !== null && (executionRecord.visits.get(vertex) ?? 0) >= max;
}

// The Vertex that led to the end a fault interrupted, when a resume takes it: the Flow still has it, and it has not
// used its Visit Bound.
function ledToEnd(faulted: Faulted): string | null {
  const vertex = faulted.interrupted?.terminalReason.decidedBy.vertex;
  if (vertex === undefined || flow.isEnd(vertex) || !faulted.flow.ticket.vertices.has(vertex)) return null;
  return boundUsed(faulted, vertex) ? null : vertex;
}

const abandonOf = ({ ticket, execution }: Faulted['record']) =>
  `To mark its record abandoned instead, run \`gg work abandon ${ticket}\`; ` +
  `\`gg work restore ${ticket} ${execution}\` brings it back.`;

// The hand-back of a fault at a Vertex: a resume there, when one can work. It runs git in the Ticket's worktree, so
// with none made, or a folder at its path that is no git worktree, the Ticket starts over; and gg refuses it at a
// Vertex that has used its Visit Bound until its `max` is raised.
function resumeAt(faulted: Faulted, vertex: string): string {
  const { ticket, worktree } = faulted.record;
  if (!existsSync(worktree))
    return (
      'gg made no worktree for the Ticket, so there is nothing to resume: run ' +
      `\`gg work abandon ${ticket}\`, which marks its record abandoned, then run \`gg run ${ticket}\` again.`
    );
  if (!existsSync(join(worktree, '.git')))
    return (
      "The folder at the Ticket's worktree path is not a git worktree, so there is nothing to resume: run " +
      `\`gg work abandon ${ticket}\`, which marks its record abandoned and prints that path, remove or move ` +
      `the folder, then run \`gg run ${ticket}\` again.`
    );
  const resume =
    `run \`gg work resume ${ticket} --at ${vertex}\`, which starts a new Visit of ${vertex} from the branch as it ` +
    `is now. ${abandonOf(faulted.record)}`;
  return boundUsed(faulted, vertex)
    ? `Then commit or discard any changes in the worktree. ${vertex} has used its Visit Bound, so raise its ` +
        `\`max\` in the Flow first, then ${resume}`
    : `Then commit or discard any changes in the worktree, and ${resume}`;
}

// The commands that hand the Ticket back. A fault at a Vertex resumes there. One in an end's report had nothing of
// the Flow left to run: it resumes at the Vertex that led to the end, or the person picks one the Flow has.
function handBack(faulted: Faulted): string {
  const { vertex, interrupted } = faulted;
  const { ticket } = faulted.record;
  const abandon = abandonOf(faulted.record);
  if (!flow.isEnd(vertex)) return resumeAt(faulted, vertex);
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
