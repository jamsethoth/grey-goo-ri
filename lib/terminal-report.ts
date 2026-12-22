// A Terminal's report: its comment and label Actions, each write-ahead with its Action Event, the stop it saves
// first, and the state and ticket_end it lands with.
import * as approvalAction from './approval-action.ts';
import * as attempt from './attempt.ts';
import * as config from './config.ts';
import * as effectErrors from './effect-errors.ts';
import * as closeEffect from './effects/close.ts';
import * as comment from './effects/comment.ts';
import type * as effects from './effects/index.ts';
import * as label from './effects/label.ts';
import type * as sideEffect from './effects/side-effect.ts';
import * as eventRead from './event-read.ts';
import * as events from './events.ts';
import * as github from './github.ts';
import * as labels from './labels.ts';
import type * as marker from './marker.ts';
import type * as model from './model.ts';
import * as outcome from './outcome.ts';
import * as record from './record.ts';
import * as remoteEffects from './remote-effects.ts';
import * as render from './render.ts';
import * as leftFiles from './left-files.ts';
import * as visitScope from './visit-scope.ts';
import type * as writeAhead from './write-ahead.ts';

type DiffStatsFile = Parameters<typeof events.diffStats>[0][number];

// What a Terminal reads beside the effects' context, which runExecution builds (lib/run-context.ts): the Event log and
// Run its ticket_end goes to, and how each Terminal Action is entered and marked. A stop token's comment renders from
// the stopped Visit's Configuration Snapshot.
export interface TerminalContext extends sideEffect.EffectContext {
  database: sideEffect.EffectContext['database'] & Pick<record.StateDatabase, 'executionEvents' | 'rowsNaming'>;
  gh: github.Gh;
  git: effects.EvidenceGit & {
    diffStats(worktree: string, base: string, to?: string): Promise<DiffStatsFile[]>;
  } & leftFiles.LeftFilesContext['git'];
  events: ReturnType<typeof events.eventLog>;
  // The configured base branch, which the PR is opened against.
  base?: string;
  run: string;
  // The pinned Flow, whose Approval Request a Pending end names (#709).
  flow: model.ResolvedFlow;
  publicText: (text: string) => string;
  enter: (actionIdentity: marker.ActionIdentity) => Promise<void>;
  markerOf: (actionIdentity: marker.ActionIdentity) => string;
}

// What a Terminal returns to the Run: its end state, and whether it was held, a fault, or carried a run stop.
export interface TerminalResult {
  outcome: string;
  held?: true;
  fault?: true;
  runStop?: { failureClass: string };
  // A Pending Ticket's read GitHub refused, by its Failure Class.
  unread?: string;
}

// Any of a Terminal stop's fields; declaredStop fills the rest.
export type StopDeclaration = Partial<record.TerminalStop> & { outcome: string };

// Every Terminal stop is saved with every field, so a reader never meets a missing key: flags false, the rest null.
export const declaredStop = (stop: StopDeclaration): record.TerminalStop => ({
  outcome: stop.outcome,
  response: stop.response ?? null,
  // The stopped Action's identity, or null for a stop decided before any Action.
  actionRef: stop.actionRef ?? null,
  held: stop.held ?? false,
  abandoned: stop.abandoned ?? false,
  inProgress: stop.inProgress ?? false,
  fresh: stop.fresh ?? false,
  // A stop token's `stopped` table decided, and `comment` names the template its comment renders.
  stopped: stop.stopped ?? false,
  commentTemplate: stop.commentTemplate ?? null,
  advice: stop.advice ?? null,
  detail: stop.detail ?? null,
  error: stop.error ?? null,
  failureClass: stop.failureClass ?? null,
  interrupted: stop.interrupted ?? null,
});

// An Execution's run stop: the first of its Action Events whose Failure Class reaches the whole Run, or null. The
// Events only grow, so no later Terminal can lose it (#251). Two such Events stop nothing (#611): one that retries,
// since such a class has no retry budget, so a fallback caught it; and a cleanup hold, known by its Outcome, whose
// release Event decides. Its Outcome, not its rule, since the read checks the Outcome alone (#611 review F9).
export const runStopEvent = (
  executionEvents: events.ReadEvent[],
): Extract<events.ReadEvent, { type: 'action' }> | null =>
  executionEvents
    .filter((event) => event.type === 'action')
    .find(
      (event) =>
        reachOf(event.failureClass) === 'run' && event.direction !== 'retry' && event.outcome !== 'cleanup-unconfirmed',
    ) ?? null;

const reachOf = (failureClass: string | null) =>
  Object.entries(outcome.FAILURE_CLASSES).find(([name]) => name === failureClass)?.[1].reach;

// The run stop an Execution's result reports, read from its Action Events. A row that fails the read's check is left
// out and named in the log: the Terminal reading it has landed or is landing, and must not fail on another row (#350).
export function runStopOf(
  executionRecord: record.ExecutionRecord,
  log: (line: string) => void,
  database: Pick<record.StateDatabase, 'executionEvents'>,
): { failureClass: string } | null {
  const { commonDir, execution, ticket } = executionRecord;
  const skipped = (err: eventRead.EventCorruptError) => log(`#${ticket} run stop: skipped ${err.message}`);
  const failureClass = runStopEvent(database.executionEvents(commonDir, execution, skipped))?.failureClass;
  return failureClass == null ? null : { failureClass };
}

type StopFlags = Pick<record.TerminalStop, 'error' | 'held' | 'abandoned'>;

// The report a Terminal's Actions are named for. A fault report, a hold and an abandonment each have their own, so
// their Actions never replay the open intent of an end they interrupted.
function reportOf(stop: Partial<StopFlags> | null | undefined): 'fault' | 'hold' | 'abandon' | 'end' {
  if (stop?.error) return 'fault';
  if (stop?.held) return 'hold';
  if (stop?.abandoned) return 'abandon';
  return 'end';
}

// What says which of its Execution's stops a Terminal is: its gg work resumes, each of which begins the next stop.
interface StopContext {
  record: Pick<record.ExecutionRecord, 'commonDir' | 'execution'>;
  database: Pick<record.StateDatabase, 'rowsNaming'>;
}

// A resume whose Event gg cannot read counts too, since two stops with one number share their Action Markers, and gg
// would take the second's Actions for the first's and not make them (#642).
function stopNumber({ record: { commonDir, execution }, database }: StopContext): number {
  let refused = 0;
  const read = database.rowsNaming(commonDir, execution, (err) => {
    if (err.mayBeResume) refused += 1;
  });
  return 1 + refused + read.filter((event) => event.type === 'ticket_resumed').length;
}

// A Terminal's Action identity: `<report>-<effect>`, its Visit the stop's number, Recovery Number 0. An abandonment is
// reported under its State Label.
export const terminalActionIdentity =
  (context: StopContext, name: string, stop: Partial<StopFlags> | null | undefined) =>
  (effect: string): marker.ActionIdentity & { procedure: null } => ({
    vertex: stop?.abandoned ? labels.NEEDS_HUMAN : name,
    visit: stopNumber(context),
    procedure: null,
    action: `${reportOf(stop)}-${effect}`,
    recovery: 0,
  });

// One deterministic Action of a Terminal: bracketed, write-ahead, with its own Action Event.
async function terminalAction<Payload extends writeAhead.Payload, Context>(
  context: TerminalContext & NoInfer<Context>,
  actionIdentity: marker.ActionIdentity,
  made: Omit<sideEffect.SideEffect<Payload, Context>, 'actionMarker' | 'deferred'>,
) {
  await context.enter(actionIdentity);
  return attempt.effectAction(context, { actionIdentity, made: () => made });
}

// Saved before the first Terminal Action, so a restart inside the Terminal runs the same Actions under the same ids and
// ends with the same classification: held, fault with its error, or a run stop. The save that decides a hold, fault or
// abandonment also retires the admission decision it reports.
async function savedStop(context: TerminalContext, given: StopDeclaration | undefined) {
  const { record: executionRecord } = context;
  if (!given) return executionRecord.terminalStop;
  const stop = declaredStop(given);
  executionRecord.terminalStop = stop;
  executionRecord.admissionStop = null;
  context.database.save(executionRecord);
  return stop;
}

// In a fault the report is best effort: a failing comment or label must not keep the state and ticket_end from landing.
function tolerated<Result>(context: TerminalContext, stop: record.TerminalStop | null, pending: Promise<Result>) {
  if (!stop?.error) return pending;
  return pending.catch((err) => {
    if (effectErrors.fatal(err) || err instanceof effectErrors.EarlyTerminalError) throw err;
    context.log(`#${context.record.ticket} fault report failed: ${effectErrors.errorText(err)}`);
  });
}

// A stop token's comment replaces the end comment and carries the Terminal Reason, so the Ticket gets one comment (U6);
// a token that names none posts the Terminal Reason comment.
function commentBody(
  context: TerminalContext,
  { name, stop, reason }: Reporting,
  actionMarker: string,
): Promise<string> {
  const { record: executionRecord } = context;
  // A stop comment, the template the stop token names, reads the stopped Visit's outputs, inputs and response (audit
  // 10). Its heading is gg's Outcome, never the response's claim: a route can reach replan with a response that failed
  // validation.
  if (stop?.stopped && stop.response && stop.commentTemplate)
    return render.publicBody(
      config.namedFile(executionRecord.configurationSnapshot!.files, stop.commentTemplate),
      {
        ...visitScope.visitScope(executionRecord, stop.actionRef!),
        response: stop.response,
        end: name,
        outcome: stop.outcome,
        reason: reason?.text,
      },
      actionMarker,
      context.publicText,
    );
  // A hold's advice is for the human reading its comment, not part of its one-sentence Terminal Reason.
  const shown = stop?.advice ? { ...reason, text: `${reason!.text}\n\n${stop.advice}` } : reason;
  return render.terminalComment({
    end: name,
    reason: shown!,
    marker: actionMarker,
    detail: stop?.detail,
    // A Decision's reply keeps every line (#499), in a fault's comment too, by the reason the fault interrupted.
    detailHead: approvalAction.replyHead(stop?.interrupted?.terminalReason ?? reason, executionRecord.ticket),
    error: stop?.error,
    interrupted: stop?.interrupted,
    redact: context.publicText,
  });
}

// The Terminal being reported: its end state, its saved stop, and its Terminal Reason as the report began.
interface Reporting {
  name: string;
  stop: record.TerminalStop | null;
  reason: record.TerminalReason | null;
}

// A failure to render the body is not the report's to tolerate: only the comment Action is.
async function postComment(
  context: TerminalContext,
  reporting: Reporting,
  { number, effect }: { number: number; effect: string },
) {
  const actionIdentity = terminalActionIdentity(context, reporting.name, reporting.stop)(effect);
  const { worktree, ticket } = context.record;
  const body = await leftFiles.withLeftFiles(
    context,
    { name: reporting.name, worktree, ticket },
    await commentBody(context, reporting, context.markerOf(actionIdentity)),
  );
  return tolerated(
    context,
    reporting.stop,
    terminalAction(context, actionIdentity, {
      effect: comment.effect,
      payload: { target: { kind: 'issue', number }, body, bodyHash: config.sha256(body) },
    }),
  );
}

// An Execution that ends waits for nothing, so the Await Labels it may have on the issue come down: an epic Run reads
// one as Pending.
function asked({ record: executionRecord, labelPrefix }: TerminalContext): string[] {
  const names = labels.labelsFor(labelPrefix);
  const { approvalRequest, visitState } = executionRecord;
  return [
    ...(approvalRequest ? [names.await(approvalRequest.vertex)] : []),
    ...(visitState?.unconfirmedCleanup ? [names.await('cleanup')] : []),
  ];
}

// A hold or abandonment lands only with its label, so a failed one stays open for the next Run. setLabels reports a
// failed update as a label_failed Event.
const landsWithLabel = label.keepOpen(
  ({ add, remove }) => new Error(`label update ${JSON.stringify({ add, remove })} failed`),
);

// The State Label of an end this report interrupted, when gg set it or may have: a Terminal resumed after its label can
// still fail or be stopped in its fetch of the base. needs-human is left out, since a person may have set it.
function interruptedEnds({ record: executionRecord, labelPrefix }: TerminalContext, name: string): string[] {
  return labels.END_STATES.filter((end) => end !== name && end !== labels.NEEDS_HUMAN)
    .map(labels.labelsFor(labelPrefix).state)
    .filter((stateLabel) => label.intendsToAdd(executionRecord, stateLabel));
}

// The end's State Label replaces in-progress; an abandonment, under the human's label, only takes labels down.
async function setStateLabel(context: TerminalContext, { name, stop }: Reporting) {
  const { record: executionRecord, labelPrefix } = context;
  const state = labels.labelsFor(labelPrefix).state;
  const others = [...interruptedEnds(context, name), ...asked(context)];
  if (stop?.abandoned && !stop.inProgress && !others.length) return;
  const change = { add: stop?.abandoned ? [] : [state(name)], remove: [state('in-progress'), ...others] };
  await tolerated(
    context,
    stop,
    terminalAction(context, terminalActionIdentity(context, name, stop)('label'), {
      effect: stop?.held || stop?.abandoned ? landsWithLabel : label.recordAndGoOn,
      payload: { ticket: executionRecord.ticket, ...change },
    }),
  );
}

// A resolve report's Action identity: `resolve-<effect>` at the done end (#133), numbered as a stop's is.
const resolveActionIdentity = (context: StopContext, effect: string): marker.ActionIdentity & { procedure: null } => ({
  vertex: labels.DONE,
  visit: stopNumber(context),
  procedure: null,
  action: `resolve-${effect}`,
  recovery: 0,
});

// gg work done (L12): a person's end, decided by their login. Its comment, label and close Actions are write-ahead as a
// Terminal's are, under the report name resolve, and the done state lands with ticket_resolved. Its label lands or the
// Ticket stays where it was, as a hold's does, so a rerun of gg work done finishes it.
export async function resolve(
  context: TerminalContext,
  { human, reason, close }: { human: string; reason: record.TerminalReason; close: boolean },
) {
  const { record: executionRecord, labelPrefix } = context;
  const { ticket, execution, owner } = executionRecord;
  executionRecord.terminalReason = reason;
  context.database.save(executionRecord);
  const commentAction = resolveActionIdentity(context, 'comment');
  const body = await render.terminalComment({
    end: labels.DONE,
    reason,
    marker: context.markerOf(commentAction),
    redact: context.publicText,
  });
  await terminalAction(context, commentAction, {
    effect: comment.effect,
    payload: { target: { kind: 'issue', number: ticket }, body, bodyHash: config.sha256(body) },
  });
  const state = labels.labelsFor(labelPrefix).state;
  const others = labels.STATE_NAMES.filter((name) => name !== labels.DONE).map(state);
  await terminalAction(context, resolveActionIdentity(context, 'label'), {
    effect: landsWithLabel,
    payload: { ticket, add: [state(labels.DONE)], remove: [...others, ...asked(context)] },
  });
  if (close)
    await terminalAction(context, resolveActionIdentity(context, 'close'), {
      effect: closeEffect.effect,
      payload: { issue: ticket },
    });
  executionRecord.state = labels.DONE;
  context.database.save(executionRecord, () => context.events('ticket_resolved', { execution, ticket, owner, human }));
}

// The state the record lands in: abandoned, held, fault, or the end state itself.
function landedState(name: string, stop: record.TerminalStop | null): string {
  if (stop?.abandoned) return 'abandoned';
  if (stop?.held) return 'held';
  if (stop?.error) return 'fault';
  return name;
}

// The Ticket's change counted against origin's base as it is now: gg never moves the local one.
async function diffStatsOf(context: TerminalContext) {
  const { worktree, configurationSnapshot } = context.record;
  const latestBase = await remoteEffects.latestBase(context, context.base!);
  const files = await attempt.whileBusy(context, () => context.git.diffStats(worktree, latestBase));
  return events.diffStats(files, configurationSnapshot!.testPaths);
}

// Reports the Terminal `name`: the stop given, or the one saved when a resumed Terminal is given none.
export async function report(
  context: TerminalContext,
  name: string,
  given: StopDeclaration | undefined,
): Promise<TerminalResult> {
  const { record: executionRecord } = context;
  const stop = await savedStop(context, given);
  const reporting: Reporting = { name, stop, reason: executionRecord.terminalReason };
  // Read outside the report's effects, which a resumed Terminal does not run again, and before them, so a failed fetch
  // leaves no ready-for-qa comment.
  const diffStats = name === 'ready-for-qa' ? await diffStatsOf(context) : null;
  // An abandonment posts nothing.
  if (!stop?.abandoned) await postComment(context, reporting, { number: executionRecord.ticket, effect: 'comment' });
  // The Epic's planning Flow replans, so needs-replan posts the same comment there (W9).
  if (name === 'needs-replan' && executionRecord.epic)
    await postComment(context, reporting, { number: executionRecord.epic, effect: 'epic-comment' });
  await setStateLabel(context, reporting);
  executionRecord.state = landedState(name, stop);
  // The final state and ticket_end commit together: a Terminal has landed in both or in neither.
  context.database.save(executionRecord, () =>
    context.events('ticket_end', {
      run: context.run,
      execution: executionRecord.execution,
      ticket: executionRecord.ticket,
      owner: executionRecord.owner,
      outcome: name,
      diffStats,
      terminalReason: reporting.reason,
      error: stop?.error,
      interrupted: stop?.interrupted,
    }),
  );
  // Printed where every Terminal lands, so each end prints once, whatever decided it (#670). A hold's advice follows.
  const advice = stop?.advice ? ` ${stop.advice}` : '';
  context.log(`#${executionRecord.ticket} ${name}: ${reporting.reason?.text ?? ''}${advice}`);
  const runStop = runStopOf(executionRecord, context.log, context.database);
  return {
    outcome: name,
    ...(stop?.held && { held: true as const }),
    ...(stop?.error && { fault: true as const }),
    ...(runStop && { runStop }),
  };
}
