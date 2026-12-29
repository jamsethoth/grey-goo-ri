// `gg work`: a person's verbs over the Tickets gg runs: abandon, approve, done, resume and withdraw.
import { readFileSync } from 'node:fs';
import * as admission from './admission.ts';
import * as approvalAnswer from './approval-answer.ts';
import * as approval from './approval.ts';
import * as commentEffect from './effects/comment.ts';
import * as clockModule from './clock.ts';
import * as closeEffect from './effects/close.ts';
import * as closeOut from './close-out.ts';
import * as effects from './effects/index.ts';
import type * as config from './config.ts';
import * as eventsModule from './events.ts';
import type * as github from './github.ts';
import * as integrityModule from './integrity.ts';
import * as labelRemoval from './label-removal.ts';
import * as labels from './labels.ts';
import type * as locks from './locks.ts';
import * as options from './options.ts';
import * as reconcile from './reconcile.ts';
import * as resumeNoteModule from './resume-note.ts';
import * as record from './record.ts';
import * as runContext from './run-context.ts';
import * as stateDatabase from './state-database/index.ts';
import * as terminal from './terminal.ts';
import * as terminalReport from './terminal-report.ts';
import * as visitInputs from './visit-inputs.ts';

// What gg work abandon reaches: the repository's State Database and ticket lock, and GitHub for its State, Await
// and Decide Labels.
export interface AbandonOptions {
  ticket: number;
  commonDir: string;
  cwd: string;
  labelPrefix: string;
  gh: github.Gh;
  locks: Pick<locks.Locks, 'tryAcquire' | 'release'>;
}

// Request 3.5's abandon: keep the worktree, forget the position. The record's row goes, as the recovery advice tells a
// person to do by hand, since admission skips a record that is merely marked finished; its Events, worktree and branch
// stay, so the next gg run starts a new Execution on that branch. Readiness refuses a Ticket with any State Label, and
// an in-progress one with no record behind it reads as stuck, so every State Label goes first, with every Await Label,
// whose Approval Request lives in the row (#690), and every Decide Label (#698), and the row only once they have. A
// row the reader refuses goes the same way: the person who types abandon is the human its hold waits for (#439, Q2 A).
export async function abandon({ ticket, commonDir, cwd, labelPrefix, gh, locks }: AbandonOptions): Promise<string> {
  return underCommandLock({ commonDir, ticket, locks, verb: 'abandon' }, async () => {
    const { executionRecord, corrupt } = reconcile.loadExecutionRecord(commonDir, ticket, stateDatabase);
    // What the text says it forgot and kept: the row's Flow, worktree and branch, or why it could not be read.
    const forgotten = executionRecord
      ? {
          record: ` of Flow ${executionRecord.flow}`,
          kept:
            `its Events, its worktree ${executionRecord.worktree} and its branch ${executionRecord.branch} are kept. ` +
            `gg run ${ticket} --flow <name> starts a new Execution on that branch.`,
        }
      : corrupt && {
          record: `, which could not be read (${corrupt.reason})`,
          kept: `its Events, worktree and branch are kept. gg run ${ticket} --flow <name> starts a new Execution.`,
        };
    if (!forgotten) throw new Error(`Ticket ${ticket} has no Execution Record to abandon`);
    const gone = await takeDownStopLabels(
      { gh, ticket, cwd, labelPrefix },
      `Execution Record ticket-${ticket} is kept`,
    );
    stateDatabase.removeRecord(commonDir, 'ticket', ticket);
    const plural = gone.length > 1 ? 's' : '';
    const removed = gone.length ? ` and removed the ${gone.join(', ')} label${plural}` : '';
    const { record: what, kept } = forgotten;
    return `gg work abandon deleted Execution Record ticket-${ticket}${what}${removed}; ${kept}\n`;
  });
}

// Stub for #818's red: it brings nothing back.
export const restore = async (_options: WithdrawOptions): Promise<string> => '';

// What gg work approve reaches: the repository's State Database for the Approval Request, GitHub for the Ticket's
// labels, the reply's comment and the Decide Label, and the reply file the person gave, if any (#708 Q2 A).
export interface ApproveOptions extends Omit<approvalAnswer.Answer, 'reply' | 'database'> {
  replyFile: string | undefined;
  // --replace (#712): `run` is the gg run that posts the new request, once the withdrawal has let the ticket lock go.
  replace?: Pick<WithdrawOptions, 'locks' | 'clock'> & { run: () => Promise<void> };
}

// gg work approve: a person's answer to the Ticket's live Approval Request, as their own act under their gh login
// (ADR 0003). The reply file is read first, as gg work resume reads its own, so one it cannot read stops it there.
export async function approve({ replyFile, replace, ...where }: ApproveOptions): Promise<string> {
  const reply = replyFile === undefined ? undefined : resumeNoteGiven({ replyFile });
  const answer = { ...where, reply, database: stateDatabase };
  if (!replace) return await approvalAnswer.answer(answer);
  const { run, ...held } = replace;
  return await approvalAnswer.replace(answer, { run, takeBack: () => takeBack({ ...where, ...held }, 'answer') });
}

// gg work withdraw: takes back a person's answer to the live Approval Request before gg run takes the Decision (#712).
export type WithdrawOptions = AbandonOptions & { clock?: clockModule.Clock };
export async function withdraw(options: WithdrawOptions): Promise<string> {
  const { ticket } = options;
  const taken = (await takeBack(options)).join(', ');
  return `gg work withdraw took back ${taken} from Ticket ${ticket}; gg run ${ticket} asks again.\n`;
}

// Under the ticket lock, so no gg run takes the Decision meanwhile; gives the Decide Labels it took back.
async function takeBack(
  { locks, clock = clockModule.WALL_CLOCK, ...where }: WithdrawOptions,
  verb = 'withdraw',
): Promise<string[]> {
  return underCommandLock({ ...where, locks, verb }, () =>
    approvalAnswer.withdraw({ ...where, clock, database: stateDatabase }),
  );
}

// The record states a person hands back or resolves: each end a hold, a fault, an abandonment or a stopping end lands
// in (owner, 2026-11-06), and ready-for-qa, so that a branch merged with main after it is reviewed again (#640) and one
// whose PR is merged is closed out (#825).
const ENDED_STATES = [labels.NEEDS_HUMAN, 'needs-replan', 'held', 'fault', 'abandoned', 'ready-for-qa'];
const endedList = `${ENDED_STATES.slice(0, -1).join(', ')} or ${ENDED_STATES.at(-1)}`;

// A Pending Ticket waits for a Decision or a cleanup confirmation with its record still active (L11, J6).
const isPending = (executionRecord: record.ExecutionRecord) =>
  executionRecord.state === 'active' &&
  (executionRecord.approvalRequest !== null || reconcile.heldForCleanup(executionRecord));

// What gg work done reaches: the deps a Run has, with the locks, and whether the person passed --close.
export interface DoneOptions {
  ticket: number;
  commonDir: string;
  cwd: string;
  labelPrefix: string;
  deps: runContext.Deps & { locks: locks.Locks };
  close: boolean;
  log: (line: string) => void;
}

// Whether gg work done closes the issue (Q4 A): never while the branch's PR is open, since the issue would stay open
// and its dependents blocked; once merged, if the issue is still open; with no PR, or one closed unmerged, only when
// the person passed --close.
async function closesIssue(executionRecord: record.ExecutionRecord, { deps, cwd, close }: DoneOptions) {
  const { ticket, branch } = executionRecord;
  const pr = await deps.gh.findPr(branch, cwd);
  if (pr?.state === 'OPEN') throw new Error(`PR #${pr.number} of Ticket ${ticket} is open; merge or close it first`);
  if (pr?.state !== 'MERGED' && !close)
    throw new Error(`Ticket ${ticket} has no merged PR; pass --close when no change was needed`);
  return (await deps.gh.viewIssue(ticket, cwd)).state === 'OPEN';
}

// L12's gg work done: a person finished the Ticket by hand, or merged the PR of a ready-for-qa one, so gg records its
// end as done, decided by their gh login. Only the merged one's worktree, branch and Rescue Refs are removed (#825).
export async function done(options: DoneOptions): Promise<string> {
  const { ticket, commonDir, cwd, labelPrefix, deps, log } = options;
  const database = deps.database ?? stateDatabase;
  // Before the lock, which would leave its file in a repository gg init never set up (#150).
  database.open(commonDir);
  return underTicketLock({ commonDir, ticket, locks: deps.locks, verb: 'resolve' }, async () => {
    const executionRecord = database.load(commonDir, 'ticket', ticket);
    if (!executionRecord) throw new Error(`Ticket ${ticket} has no Execution Record to resolve`);
    if (!ENDED_STATES.includes(executionRecord.state) && !isPending(executionRecord))
      throw new Error(
        `Ticket ${ticket} is ${executionRecord.state}; gg work done takes a Ticket that is ${endedList}, or Pending`,
      );
    const mergedPr = await closeOut.closeOut(executionRecord, options);
    // A close intent left open landed or not; the close Effect is safe to make again, so a rerun finishes it.
    const closeOpen = effects.openIntents(executionRecord, closeEffect.effect).length > 0;
    const close = (await closesIssue(executionRecord, options)) || closeOpen;
    // gg:state:done is created as a Run creates its State Labels.
    await deps.gh.ensureLabels(cwd, { prefix: labelPrefix });
    const human = await deps.gh.login(cwd);
    // The Flow is not read, so a Ticket whose Flow is gone is still resolved.
    const pinned = admission.pinnedFlow(new Map(), executionRecord.flow, executionRecord.configHash);
    const context = runContext.createRunContext({
      deps,
      pinned,
      record: executionRecord,
      events: eventsModule.eventLog(commonDir, {}, deps.database),
      protectedPaths: [],
      log,
      cwd,
      labelPrefix,
    });
    // Each person's gg work done may deliver its report once more (#60), so a retry spent on a failed comment is
    // launched again rather than refused for good.
    context.laterRunReport = true;
    context.resolving = true;
    const reason = terminal.resolvedReason(ticket, human, mergedPr);
    await terminalReport.resolve(context, { human, reason, close });
    const closed = close ? `, and closed issue #${ticket}` : '';
    return `gg work done resolved Ticket ${ticket} as done, decided by ${human}${closed}.\n`;
  });
}

// What gg work resume reaches, under the ticket lock gg run's admission holds: the Flow the record runs under, and the
// deps of the Run that resumes it.
interface ResumeOptions {
  ticket: number;
  vertex: string;
  resumeNote: string | undefined;
  commonDir: string;
  cwd: string;
  labelPrefix: string;
  flows: ReadonlyMap<string, config.Pinned>;
  deps: Pick<runContext.Deps, 'gh' | 'git' | 'integrity' | 'locks' | 'database' | 'clock'>;
  events: ReturnType<typeof eventsModule.eventLog>;
  run: string;
  log: (line: string) => void;
}

// Why the Ticket cannot re-enter at `vertex`, or null: the Flow must have the Vertex, and a Visit in the record must
// have produced each input it requires (L16).
function unenterable(executionRecord: record.ExecutionRecord, { vertex, flows }: ResumeOptions): string | null {
  const flow = flows.get(executionRecord.flow)?.flow;
  if (!flow) return `Ticket ${executionRecord.ticket} runs under Flow ${executionRecord.flow}, which is not declared`;
  const target = flow.ticket.vertices.get(vertex);
  if (!target)
    return `Flow ${flow.name} has no Vertex ${vertex}; its Vertices are ${[...flow.ticket.vertices.keys()].join(', ')}`;
  const missing = Object.entries(target.inputs).filter(([name, input]) => {
    try {
      visitInputs.resolveInputs(executionRecord, vertex, { [name]: input });
      return false;
    } catch {
      return true;
    }
  });
  // A Vertex's Visit Bound holds on a resume as on a route; a person who wants more Visits raises it in the Flow.
  const visits = executionRecord.visits.get(vertex) ?? 0;
  if (target.max !== null && visits >= target.max)
    return `Vertex ${vertex} has used its Bound of ${target.max} Visit${target.max === 1 ? '' : 's'}`;
  if (!missing.length) return null;
  const names = missing.map(([name]) => name).join(', ');
  return `Vertex ${vertex} needs the inputs ${names}, which no Visit in the record produced`;
}

// The Resume Note a person gave gg work resume on the command line: --reply's text, or --reply-file's, `-` reading
// standard input, without a byte-order mark; undefined when they gave neither. A blank note is refused, as git refuses
// an empty commit message, since GLOSSARY.md's Resume Note holds only words a person wrote. gg work approve reads its
// reply file here too (#708).
export function resumeNoteGiven(
  given: { reply?: string; replyFile?: string },
  read: (file: string | 0) => string = (file) => readFileSync(file, 'utf8'),
): string | undefined {
  const { reply, replyFile } = given;
  if (reply !== undefined && replyFile !== undefined)
    throw new options.UsageError('work resume takes --reply or --reply-file, not both');
  const note = replyFile === undefined ? reply : read(replyFile === '-' ? 0 : replyFile).replace(/^\uFEFF/, '');
  if (note !== undefined && !note.trim()) {
    const flag = replyFile === undefined ? '--reply' : '--reply-file';
    throw new options.UsageError(`a reply takes words; ${flag} gave none`);
  }
  return note;
}

// L12's gg work resume, the step gg run takes first when it is given one, under the ticket lock, before admission reads
// the record (Q3 A): a person fixed what stopped the Ticket, so its Execution re-enters at a new Visit of the Vertex,
// its Visit, Edge and Action Cap counts kept, and the branch tip the person left is the baseline Reconciliation checks
// from (Q2 A).
// It gives the issue as the resume left it: the stop's labels are down, and admission must not read them as a person's.
export async function resume(context: admission.AdmissionContext, ticket: number): Promise<github.Issue> {
  const { repo, config: settings, deps, flows, events } = context;
  await reposition({
    ticket,
    vertex: context.resume!.vertex,
    resumeNote: context.resume!.resumeNote,
    commonDir: repo.gitCommonDir,
    cwd: repo.mainRoot,
    labelPrefix: settings.labelPrefix,
    flows,
    deps,
    events,
    run: context.runId,
    log: context.log,
  });
  return deps.gh.viewIssue(ticket, repo.mainRoot);
}

async function reposition(options: ResumeOptions): Promise<void> {
  const { ticket, vertex, commonDir, cwd, deps, events } = options;
  const database = deps.database ?? stateDatabase;
  const executionRecord = database.load(commonDir, 'ticket', ticket);
  if (!executionRecord) throw new Error(`Ticket ${ticket} has no Execution Record to resume`);
  if (!ENDED_STATES.includes(executionRecord.state))
    throw new Error(`Ticket ${ticket} is ${executionRecord.state}; gg work resume takes a Ticket that is ${endedList}`);
  const why = unenterable(executionRecord, options);
  if (why) throw new Error(why);
  const { worktree } = executionRecord;
  const integrity = deps.integrity ?? integrityModule.createIntegrity(deps.git, undefined, deps.locks);
  // isCleanAt's snapshot runs git write-tree, which refuses an unresolved merge with git's raw error.
  const conflicts = await deps.git.conflictedPaths(worktree);
  if (conflicts.length > 0)
    throw new Error(
      `the worktree ${worktree} of Ticket ${ticket} has an unresolved merge; ` +
        `resolve or abort it, then commit or discard its changes first. Conflicted paths:\n${conflicts.join('\n')}`,
    );
  if (!(await integrity.isCleanAt(worktree)))
    throw new Error(`the worktree ${worktree} of Ticket ${ticket} is not clean; commit or discard its changes first`);
  const human = await deps.gh.login(cwd);
  const resumeNote = options.resumeNote ?? (await commentedNote(executionRecord, { ...options, human }));
  const head = await deps.git.headSha(worktree);
  // Completed in memory only: the save that writes ticket_resumed commits them, so a failure before it keeps them open.
  // Looked up before the labels come down, which would hide a label that landed.
  // The person overrides an Interrupted Attempt (Q1 A), so they are told what to check first (ADR 0011).
  if (reconcile.interruptedAttempt(executionRecord)) options.log(`#${ticket} ${reconcile.INTERRUPTED_ADVICE}`);
  const superseded = await reconcile.supersedeOpenIntents(executionRecord, { gh: deps.gh, git: deps.git, cwd });
  await removeStopLabels(executionRecord, options);
  // Kept before the stop is cleared, for every later Agent Brief (Q2 A).
  executionRecord.history.push(...resumeNoteModule.entries(executionRecord, resumeNote));
  Object.assign(executionRecord, {
    state: 'active',
    terminalReason: null,
    terminalStop: null,
    admissionStop: null,
    approvalRequest: null,
    visitState: null,
    cursor: { vertex, visit: (executionRecord.visits.get(vertex) ?? 0) + 1, action: null, recovery: 0, attempt: 1 },
    // The tests the person left are the ones the next Attempts are held to (Test Immutability).
    testCommits: { ...executionRecord.testCommits, baseline: head },
  });
  const { execution, owner } = executionRecord;
  database.save(executionRecord, () =>
    events('ticket_resumed', {
      run: options.run,
      execution,
      ticket,
      owner,
      human,
      vertex,
      head,
      superseded,
      resumeNote,
    }),
  );
}

// With no Resume Note given, the resumer's comments after the stop's comment, the last gg posted, read as an Approval
// reply is (Q1 C); null when gg posted none in the Execution, since then no comment marks where the stop began.
async function commentedNote(
  executionRecord: record.ExecutionRecord,
  { deps, cwd, human }: ResumeOptions & { human: string },
): Promise<string | null> {
  const posted = commentEffect.postedIds(executionRecord);
  if (!posted.length) return null;
  const comments = await deps.gh.comments(executionRecord.ticket, cwd);
  return approval.reply({ comments, actor: human, requestComment: Math.max(...posted), posted });
}

// The State, Await and Decide Labels the stop left: a needs-human label left on would read as a person's override, and
// readiness reads any as busy. gg run's admission labels the Ticket in progress once it runs.
// The resume goes on only once GitHub shows them gone (#663): an out-of-date answer that still showed needs-human would
// abandon the Ticket the person has just handed back.
async function removeStopLabels(executionRecord: record.ExecutionRecord, { deps, cwd, labelPrefix }: ResumeOptions) {
  const { ticket } = executionRecord;
  const { gh, clock = clockModule.WALL_CLOCK } = deps;
  const kept = `Ticket ${ticket} is not resumed`;
  const removed = await takeDownStopLabels({ gh, ticket, cwd, labelPrefix }, kept);
  if (!removed.length) return;
  const then = `${kept}. Run gg work resume again to retry.`;
  await labelRemoval.confirmGone({ gh, ticket, cwd, clock }, removed, then);
}

// Every State, Await and Decide Label the Ticket carries, removed in one label update, as abandon and resume both leave
// it: both discard the Approval Request, so a Decide Label left on would show a Decision where none stands (#698); the
// names it removed, or an error ending in `kept` when the update fails.
async function takeDownStopLabels(
  { gh, ticket, cwd, labelPrefix }: { gh: github.Gh; ticket: number; cwd: string; labelPrefix: string },
  kept: string,
): Promise<string[]> {
  const names = labels.labelsFor(labelPrefix);
  const gone = gh
    .labelNames(await gh.viewIssue(ticket, cwd))
    .filter((name) => ['state', 'await', 'decide'].includes(names.parse(name)?.family ?? ''));
  await labelRemoval.remove({ gh, ticket, cwd }, gone, kept);
  return gone;
}

// A verb's work under the Ticket's lock, for a verb that takes no database: the State Database is opened first, since
// the lock would leave its file in a repository gg init never set up (#150).
const underCommandLock: typeof underTicketLock = async (lock, work) => {
  stateDatabase.open(lock.commonDir);
  return underTicketLock(lock, work);
};

// A verb's work under the Ticket's lock, refused while a Run or another verb holds it.
async function underTicketLock<Result>(
  {
    commonDir,
    ticket,
    locks,
    verb,
  }: { commonDir: string; ticket: number; locks: AbandonOptions['locks']; verb: string },
  work: () => Promise<Result>,
): Promise<Result> {
  const lock = await locks.tryAcquire(commonDir, `ticket-${ticket}`);
  if (!lock)
    throw new Error(
      `another process holds the ticket-${ticket} lock, so Ticket ${ticket} may be running; ${verb} it once that ` +
        'process ends',
    );
  try {
    return await work();
  } finally {
    await locks.release(lock);
  }
}
