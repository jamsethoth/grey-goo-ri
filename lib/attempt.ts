// An Attempt from its start to its saved result: its start, its Action Marker, its work, bracketed busy when the work
// touches the worktree, and one save that holds its result, its side effect's completion, its outputs and its Action
// Event. An Attempt whose marker is already complete returns its saved result without running again.
import * as effectErrors from './effect-errors.ts';
import * as sideEffect from './effects/side-effect.ts';
import * as config from './config.ts';
import type * as events from './events.ts';
import * as fallback from './fallback.ts';
import * as contract from './harnesses/contract.ts';
import * as integrity from './integrity.ts';
import * as jsonValue from './json-value.ts';
import * as marker from './marker.ts';
import type * as outcome from './outcome.ts';
import type * as record from './record.ts';
import type { RunContext } from './run-context.ts';
import type * as visit from './visit.ts';
import * as visitScope from './visit-scope.ts';
import * as writeAhead from './write-ahead.ts';

type Context = sideEffect.EffectContext;
type CutOffContext = Context & { database: Pick<record.StateDatabase, 'loadPinnedConfiguration'> } & Pick<
    RunContext,
    'flow'
  >;

// The Visit's write of an Attempt's result, applied inside the Attempt's save (lib/visit-runner.ts). A held
// completion that leaves no result passes null.
export type Settle = (resolution: visit.Resolution | null) => void;

// What a kind's work leaves as its outputs, and the output fields it drops.
export interface Outputs {
  outputs?: visit.ActionOutputValue;
  dropped?: (keyof visit.ActionOutputValue)[];
}

// The result the save holds, the Action Event's fields beyond the result's, and the evidence its completion saves.
export interface Done<Settled extends visit.Resolution> {
  resolution: Settled;
  fields?: events.EventInput<'action'>;
  evidence?: writeAhead.Evidence;
}

export interface Attempting<Prepared, Worked, Settled extends visit.Resolution> {
  // The identity the Action Event records; the marker is its own unless `actionMarker` names another.
  actionIdentity: marker.ActionIdentity;
  actionMarker?: string;
  // The work touches the worktree, so it runs bracketed busy.
  busy: boolean;
  // Run before the Attempt starts, and only when it is not already complete.
  prepare?: (actionMarker: string) => Promise<Prepared>;
  work: (prepared: Prepared, actionMarker: string) => Promise<Worked>;
  outputs?: (worked: Worked) => Outputs;
  // Run after the work, outside the bracket, and synchronous, so nothing saves between the outputs and the save: the
  // result the save holds, decided over a scope that holds the Attempt's own outputs.
  finish: (worked: Worked, prepared: Prepared) => Done<Settled>;
  // The saved result of a complete Attempt, from the evidence its completion saved; an Effect's by default.
  resumed?: (evidence: writeAhead.Evidence | undefined) => Settled;
  settle?: Settle;
}

// A held completion (J4): its validation of the worktree, and a result that replaces the one the hold saved, or none.
export interface Held<Worked, Settled extends visit.Resolution> {
  actionIdentity: marker.ActionIdentity;
  actionMarker?: string;
  work: () => Promise<Worked>;
  outputs?: (worked: Worked) => Outputs;
  finish: (worked: Worked) => Done<Settled> | (Omit<Done<Settled>, 'resolution'> & { resolution: null });
  settle?: Settle;
}

export const EFFECT_COMPLETED: visit.EffectResolution = {
  outcome: 'ok',
  direction: 'advance',
  row: 'effect-completed',
  rule: { table: 'fixed', row: 'effect-completed' },
};

const completed = (executionRecord: record.ExecutionRecord, actionMarker: string) =>
  !!writeAhead.findEntry(executionRecord, actionMarker, 'complete');

// Whether an Attempt's marker is complete: its result is saved, and it never runs again.
export const complete = (context: Pick<Context, 'record' | 'markerOf'>, actionIdentity: marker.ActionIdentity) =>
  completed(context.record, context.markerOf(actionIdentity));

// An Interrupted Attempt ends with no result once its recovery has rescued its work (ADR 0011): what the caller set on
// the record, its crash retry and the cursor at the next Attempt, is saved with the completion.
export const endInterrupted = (context: Pick<Context, 'record' | 'database'>, actionMarker: string) =>
  context.database.complete(context.record, actionMarker);

// Every count of a cut-off call is unknown, never zero: gg reads no transcript back (#504 Q2 A).
const UNKNOWN_USAGE: events.Usage = { ...contract.usageOf(() => null), costBasis: null };
const CUT_OFF = { outcome: 'interrupted', direction: 'stop', rule: { table: 'fixed', row: 'interrupted' } } as const;
// A call open at a fault is counted as one cut off, under a row of its own, so `interrupted` keeps meaning gg's own
// exit (#739 Q2 C).
export const FAULTED = { outcome: 'fault', direction: 'stop', rule: { table: 'fixed', row: 'faulted' } } as const;

// The Attempt an Action Marker names, under the Procedure its Events name.
function identityOf(actionMarker: string, procedure: string | null): marker.ActionIdentity {
  const { vertex, visit: visitNumber, action, recovery, attempt } = marker.partsOf(actionMarker);
  return {
    vertex,
    visit: Number(visitNumber),
    procedure,
    action,
    recovery: Number(recovery),
    attempt: Number(attempt),
  };
}

// The call of an Interrupted Attempt, which gg's own exit cut off, is counted once, first in the Run that finds it, so
// every way the Run leaves it counts it (#504 D1 A): its evidence and its agent Action Event in one write, which a
// later Run finds and does not repeat (Q1 A). gg saw nothing of the call, so its Session, transcript and tools are null
// and its durationMs 0; its evidence keeps the Agent and Persona it ran as (D2 A). The Configuration Snapshot is still
// the cut-off call's Visit's, since the Run has entered none. A Run that faults counts its open call the same way,
// under `faulted`, before it reports the fault (#739 Q1 A); a failed save is gg's own exit, left to the next Run.
export function endCutOff(context: CutOffContext, ending: typeof CUT_OFF | typeof FAULTED = CUT_OFF) {
  const { record: executionRecord } = context;
  const intent = writeAhead.openIntents(executionRecord).find((entry) => entry.effect === 'call');
  const actionMarker = intent?.actionMarker;
  if (!actionMarker || writeAhead.findEntry(executionRecord, actionMarker, 'evidence')) return;
  const actionIdentity = identityOf(actionMarker, executionRecord.configurationSnapshot!.procedure.name);
  // The Agent the cut-off Attempt ran as and the entry that picked it, as its intent saved them (#611 Q2 A). A version
  // 6 gg's intent names none, since every call then ran as the Visit's own Agent.
  const intended = writeAhead.payloadOf(intent!, writeAhead.readCallPayload);
  const calledAs = intended.agent
    ? { agent: intended.agent, fallback: intended.fallback ?? null }
    : fallback.calledAs(fallback.own(context));
  const { agent } = calledAs;
  const evidence: writeAhead.CallEvidence = {
    ...ending,
    row: ending.rule.row,
    check: null,
    retryAfterMs: null,
    retryKind: null,
    failureClass: null,
    sessionId: null,
    reason: null,
    surfaces: null,
    attempt: actionIdentity.attempt,
    usageDelta: UNKNOWN_USAGE,
    ...calledAs,
  };
  const event = () =>
    context.emit(actionIdentity, context.clock.now(), {
      ...ending,
      signals: {},
      durationMs: 0,
      agent: true,
      harness: agent.harness,
      agentCliVersion: null,
      model: agent.model,
      effort: agent.effort,
      effectiveModel: null,
      effectiveEffort: null,
      repositoryDigest: null,
      personaHash: agent.personaHash,
      fallback: calledAs.fallback,
      tools: null,
      sessionInit: null,
      sessionId: null,
      sessionLineage: null,
      transcriptPath: null,
      usage: { cumulative: UNKNOWN_USAGE, delta: UNKNOWN_USAGE },
      exitCode: null,
      exitSignal: null,
      finalEventSubtype: null,
      permissionDenials: null,
      commandsRun: null,
      ...pinnedLaunch(context, agent.harness),
    });
  context.database.evidence(executionRecord, actionMarker, evidence, event);
}

// The launch settings a call of an earlier Run ran under are its Config Hash's, not this Run's Harness's (#504 D4 A);
// a pin from before #428 has none, and an entry gg never saves is refused (D5 A), so either keeps this Run's.
function pinnedLaunch(context: CutOffContext, harness: string) {
  const { record: executionRecord } = context;
  const then = config.pinnedEntry(
    context.database.loadPinnedConfiguration(executionRecord.commonDir, executionRecord.configHash),
    harness,
  );
  return (
    config.isLaunchEntry(then) && {
      launchProfile: then.name === null ? null : `${then.name}@${then.version}`,
      confinement: then.confinement,
    }
  );
}

// The worktree is busy while `work` runs, so other Tickets' Integrity Assertions leave it alone.
export async function whileBusy<Result>(
  context: Pick<Context, 'record' | 'database'>,
  work: () => Promise<Result>,
): Promise<Result> {
  const { record: executionRecord, database } = context;
  await integrity.markBusy(executionRecord, database);
  let result;
  try {
    result = await work();
  } catch (err) {
    // A crashed process saves nothing more: marking idle would also persist whatever the crash left unsaved.
    if (!effectErrors.fatal(err)) await integrity.markIdle(executionRecord, database);
    throw err;
  }
  await integrity.markIdle(executionRecord, database);
  return result;
}

// The outputs go to the record after the work, outside the bracket, so its idle save cannot publish them; the
// synchronous finish that decides the result reads them, and the save that follows carries them. A finish that throws
// takes them back, so no later save (a fault's report) publishes them without their result and Event.
function keepOutputs(context: Context, actionIdentity: marker.ActionIdentity, { outputs, dropped = [] }: Outputs = {}) {
  const { record: executionRecord } = context;
  const entry = visitScope.outputOf(executionRecord, actionIdentity);
  // Shallow: outputs only set or drop an Action's fields, never change one in place.
  const before = entry && { ...entry.value };
  for (const field of dropped) if (entry) Reflect.deleteProperty(entry.value, field);
  if (outputs) visitScope.recordOutput(executionRecord, actionIdentity, outputs);
  return () => {
    if (entry) entry.value = before!;
    else {
      const added = visitScope.outputOf(executionRecord, actionIdentity);
      if (added) executionRecord.outputs.splice(executionRecord.outputs.indexOf(added), 1);
    }
  };
}

function finishing<Result>(takeBack: () => void, finish: () => Result): Result {
  try {
    return finish();
  } catch (err) {
    takeBack();
    throw err;
  }
}

const eventOf =
  (context: Context, actionIdentity: marker.ActionIdentity, startedAt: number, done: Done<visit.Resolution>) => () =>
    context.emit(actionIdentity, startedAt, {
      outcome: done.resolution.outcome,
      direction: done.resolution.direction,
      rule: done.resolution.rule,
      signals: {},
      ...done.fields,
    });

// The one save. An Attempt with a write-ahead intent completes it here, with its evidence; one without (a Check) saves
// the record. A retried Attempt's result stays in its evidence for the next Attempt to read.
function save(
  context: Context,
  {
    actionIdentity,
    actionMarker,
    startedAt,
  }: { actionIdentity: marker.ActionIdentity; actionMarker: string; startedAt: number },
  done: Done<visit.Resolution>,
  settle: Settle | undefined,
) {
  const { record: executionRecord, database } = context;
  settle?.(done.resolution);
  const event = eventOf(context, actionIdentity, startedAt, done);
  const opened = !!writeAhead.findEntry(executionRecord, actionMarker, 'intent');
  if (opened) database.complete(executionRecord, actionMarker, { evidence: done.evidence, event });
  else database.save(executionRecord, event);
  context.progress.saved();
  if (opened) effectErrors.crashPoint(context, actionMarker, 'after-completion');
}

// An Effect's saved result is fixed, so an Attempt that names no other resumes to it.
const effectResumed = () => EFFECT_COMPLETED;

export async function run<Prepared, Worked, Settled extends visit.Resolution>(
  context: Context,
  attempting: Attempting<Prepared, Worked, Settled>,
): Promise<Settled> {
  const { actionIdentity, busy, prepare, work, outputs, finish, settle } = attempting;
  const resumed = (attempting.resumed ?? effectResumed) as NonNullable<typeof attempting.resumed>;
  const { record: executionRecord } = context;
  const actionMarker = attempting.actionMarker ?? context.markerOf(actionIdentity);
  const savedResult = () =>
    resumed(writeAhead.findEntry(executionRecord, actionMarker, 'evidence')?.evidence ?? undefined);
  const complete = completed(executionRecord, actionMarker);
  // A complete Effect whose evidence proves nothing (a label write that did not land saves { ok: false }) is made
  // again, as an open one would be; its result and Event are saved already.
  const unproven =
    complete &&
    !!writeAhead.findEntry(executionRecord, actionMarker, 'intent') &&
    !writeAhead.evidenceOf(executionRecord, actionMarker);
  if (complete && !unproven) return savedResult();
  const prepared = (prepare ? await prepare(actionMarker) : undefined) as Prepared;
  const startedAt = context.clock.now();
  const working = () => work(prepared, actionMarker);
  const worked = busy ? await whileBusy(context, working) : await working();
  if (unproven) return savedResult();
  const takeBack = keepOutputs(context, actionIdentity, outputs?.(worked));
  const done = finishing(takeBack, () => finish(worked, prepared));
  save(context, { actionIdentity, actionMarker, startedAt }, done, settle);
  return done.resolution;
}

// A held completion's validation reads the worktree, so it is always bracketed. Its result replaces the Resolution the
// hold saved in its completion's evidence, which keeps the Usage the call spent, with its Action Event and whatever its
// caller spent, in one write; one with no result saves only its outputs and the Visit's routing.
export async function runHeld<Worked, Settled extends visit.Resolution>(
  context: Context,
  { actionIdentity, actionMarker, work, outputs, finish, settle }: Held<Worked, Settled>,
): Promise<Settled | null> {
  const { record: executionRecord, database } = context;
  const startedAt = context.clock.now();
  const worked = await whileBusy(context, work);
  const takeBack = keepOutputs(context, actionIdentity, outputs?.(worked));
  const { resolution, ...done } = finishing(takeBack, () => finish(worked));
  settle?.(resolution);
  if (resolution === null) {
    database.save(executionRecord);
    return null;
  }
  const saved = actionMarker ? writeAhead.findEntry(executionRecord, actionMarker, 'evidence') : undefined;
  const settled: visit.Resolution = resolution;
  // The new Resolution replaces the one the hold saved; what the call saved of itself (its Usage, its Agent) stays.
  if (saved?.evidence?.usageDelta !== undefined) saved.evidence = structuredClone({ ...saved.evidence, ...settled });
  database.save(executionRecord, eventOf(context, actionIdentity, startedAt, { ...done, resolution }));
  context.progress.saved();
  if (actionMarker) effectErrors.crashPoint(context, actionMarker, 'after-completion');
  return resolution;
}

// An Attempt's launch that failed for good: its marker, when the launch (or the lookup) began, and the error.
export interface FailedLaunch {
  actionMarker: string;
  startedAt: number;
  err: unknown;
}

// A remote Action whose Attempt fails for good records its Action Event where it fails, in a Visit or a Terminal alike:
// its class, its error, and the outcome and rule of what it leads to (#251). Its save failing is fatal, as any Event's.
export function failed(
  context: Context,
  { actionMarker, startedAt, err }: FailedLaunch,
  { failureClass, consequence }: { failureClass: outcome.FailureClass; consequence: 'run-stop' | 'fault' },
) {
  const { vertex, visit: visitNumber } = marker.partsOf(actionMarker);
  const snapshot = context.record.configurationSnapshot;
  // A Terminal's report runs outside any Procedure.
  const inVisit = snapshot?.vertex === vertex && snapshot.visit === Number(visitNumber);
  const event = () =>
    context.emit(identityOf(actionMarker, inVisit ? snapshot.procedure.name : null), startedAt, {
      outcome: consequence,
      direction: 'stop',
      rule: { table: 'fixed', row: consequence },
      signals: {},
      failureClass,
      error: effectErrors.errorText(err),
    });
  context.database.save(context.record, event);
  context.progress.saved();
}

// One Effect's Attempt: its payload made in the bracket (after `prepare`, when given), launched write-ahead, and
// completed with its Action Event. A Visit's effect Actions, a Terminal's and a Pending report's.
export function effectAction<Payload extends writeAhead.Payload, EffectContext, Prepared = undefined>(
  context: Context & NoInfer<EffectContext>,
  {
    actionIdentity,
    prepare,
    made,
    settle,
  }: {
    actionIdentity: marker.ActionIdentity;
    prepare?: (actionMarker: string) => Promise<Prepared>;
    made: (
      prepared: Prepared,
    ) =>
      | Omit<sideEffect.SideEffect<Payload, EffectContext>, 'actionMarker' | 'deferred'>
      | Promise<Omit<sideEffect.SideEffect<Payload, EffectContext>, 'actionMarker' | 'deferred'>>;
    settle?: Settle;
  },
): Promise<visit.EffectResolution> {
  return run(context, {
    actionIdentity,
    busy: true,
    prepare,
    work: async (prepared, actionMarker) =>
      sideEffect.sideEffect<Payload, EffectContext>(context, {
        actionMarker,
        ...(await made(prepared)),
        deferred: true,
      }),
    finish: () => ({ resolution: EFFECT_COMPLETED }),
    settle,
  });
}
