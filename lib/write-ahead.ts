// The write-ahead log an Execution Record keeps: the intent, evidence and completion of every side effect, by its
// Action Marker, so Reconciliation can tell which effects landed (request 3.5). The State Database's writes append to
// it (record.createStateDatabase); these read it.
import type * as approvalAction from './approval-action.ts';
import type * as effects from './effects/index.ts';
import type * as integrity from './integrity.ts';
import type * as events from './events.ts';
import * as jsonValue from './json-value.ts';
import type * as record from './record.ts';
import * as recordReadNode from './record-read-node.ts';
import * as recordReadVisit from './record-read-visit.ts';
import type * as visit from './visit.ts';

// What an intent saves ahead of its effect: an Effect's payload (lib/effects/), a consumed Decision's, or an agent
// Attempt's baseline. From record version 7 an agent Attempt's also names the Agent it runs as and the fallback entry
// that picked it, so a call gg's exit cuts off names the Agent that ran it, which a later Run's walk may not give
// (#611 Q2 A); a version 6 row has neither.
export type CallPayload = {
  baseline: integrity.IntegrityBaseline;
  containment?: CallContainment;
  agent?: CutOffAgent;
  fallback?: TakenEntry | null;
};
// What contains a call's processes, saved by a second write once its Harness has started: `job` (lib/containment.ts)
// or `none`, an open string (#128 adds `cgroup`). A call with none saved is uncontained (N1).
export type CallContainment = { kind: string };
// The payload an agent call's intent saves, read from its row: its baseline, any other form refused by its path (#384).
export const readCallPayload: recordReadNode.Read<CallPayload> = recordReadNode.object((field, has) => ({
  baseline: recordReadVisit.integrityBaseline(field('baseline')),
  ...(has('containment') && {
    containment: recordReadNode.object((kind) => ({ kind: recordReadNode.text(kind('kind')) }))(field('containment')),
  }),
  ...(has('agent') && { agent: recordReadVisit.cutOffAgent(field('agent')) }),
  ...(has('fallback') && { fallback: recordReadNode.nullable(recordReadVisit.takenEntry)(field('fallback')) }),
}));
export type Payload = effects.Payload | approvalAction.Consumption | CallPayload;

// What a side effect leaves as Evidence: an Effect's own (effects.Evidence: a sha, an id, a url), or an agent call's
// completion: its Resolution, which the next Attempt reads, and the Usage the call spent (#23). A call gg's own exit
// cut off keeps the Agent and Persona it ran as, since it has no Session to name them (#504 D2 A). From record
// version 7 every call keeps the Agent that ran it, by name (null for a Vertex's inline Agent), and the fallback entry
// that picked it, null when the Vertex's own Agent ran (#611 Q2 A); a version 6 row has neither.
export interface CutOffAgent {
  name?: string | null;
  harness: string;
  model: string | null;
  effort: string | null;
  persona: string;
  personaHash: string;
}
export type CallEvidence = visit.Resolution & {
  usageDelta: events.Usage;
  agent?: CutOffAgent;
  fallback?: TakenEntry | null;
};
// The fallback entry that picked a call's Agent, as saved (fallback.Taken): its condition is configuration, so JSON.
export interface TakenEntry {
  from: string;
  entry: number;
  matched: jsonValue.JsonValue;
}
export type Evidence = effects.Evidence | CallEvidence;

// One step of a side effect in the write-ahead log.
export interface WriteAheadEntry {
  step: 'intent' | 'evidence' | 'complete';
  actionMarker: string;
  effect: string | null;
  payload: Payload | null;
  evidence: Evidence | null;
  time: string;
}

// Every entry carries every field, so `payload` and `evidence` are null where its step has none.
export const entryOf = (
  step: WriteAheadEntry['step'],
  actionMarker: string,
  effect: string | null,
  { payload = null, evidence = null }: { payload?: Payload | null; evidence?: Evidence | null } = {},
): WriteAheadEntry => ({
  step,
  actionMarker,
  effect,
  payload,
  evidence,
  time: new Date().toISOString(),
});

// An entry's payload as the reader of its effect gives it, so its reader holds it typed by that effect, never cast
// (#384). The reader reads the payload as a save writes it: in memory an absent optional key can be an own key holding
// undefined, which the reader, built for parsed JSON, would take as present.
export const payloadOf = <Value>(entry: Pick<WriteAheadEntry, 'payload'>, read: recordReadNode.Read<Value>): Value =>
  read({ value: jsonValue.checked(entry.payload, 'payload'), path: 'payload' });

// A marker's first entry at a step.
export const findEntry = (
  executionRecord: record.ExecutionRecord,
  actionMarker: string,
  step: WriteAheadEntry['step'],
): WriteAheadEntry | undefined =>
  executionRecord.writeAheadLog.find((entry) => entry.actionMarker === actionMarker && entry.step === step);

// The effect a marker's intent named, or null before its intent.
export function effectOf(executionRecord: record.ExecutionRecord, actionMarker: string): string | null {
  return (
    executionRecord.writeAheadLog.find((entry) => entry.actionMarker === actionMarker && entry.step === 'intent')
      ?.effect ?? null
  );
}

// The evidence that proves a marker's effect landed. A failed effect saves evidence too (a label write that did not
// land saves { ok: false }), which proves nothing: that Action is reconciled and redone as if it had none.
export const evidenceOf = (
  executionRecord: record.ExecutionRecord,
  actionMarker: string,
): WriteAheadEntry | undefined =>
  executionRecord.writeAheadLog.find(
    (entry) =>
      entry.actionMarker === actionMarker &&
      entry.step === 'evidence' &&
      !(entry.evidence && 'ok' in entry.evidence && !entry.evidence.ok),
  );

export function openIntents(executionRecord: Pick<record.ExecutionRecord, 'writeAheadLog'>): WriteAheadEntry[] {
  const done = new Set(
    executionRecord.writeAheadLog.filter((entry) => entry.step === 'complete').map((entry) => entry.actionMarker),
  );
  return executionRecord.writeAheadLog.filter((entry) => entry.step === 'intent' && !done.has(entry.actionMarker));
}
