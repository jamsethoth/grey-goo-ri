// The Fallback (ADR 0037): an Agent's ordered list of { use, when }, walked from the Vertex's Agent before every
// Attempt to pick the Agent that runs it, whether a failure is caught, and the Run Fields its `when` reads, kept for
// one gg run.

import * as marker from './marker.ts';
import type * as model from './model.ts';
import * as outcome from './outcome.ts';
import * as rules from './rules.ts';
import type { RunContext } from './run-context.ts';
import type * as visit from './visit.ts';
import * as writeAhead from './write-ahead.ts';

// One entry of an Agent's fallback list: the Agent it names, and the Rule Table condition that takes it.
export interface Entry {
  use: string;
  when: Record<string, rules.Condition>;
}
// The fields a `when` reads (ADR 0037 point 2).
export const WHEN_FIELDS = ['failure.class', 'outcome', 'visit', 'vertex', 'run.quota', 'run.unavailable'];

// An Agent as the walk reads it: its Harness, which the Run Fields are about, and its list.
export interface Listed {
  harness: string;
  fallback?: readonly Entry[];
}
// The Run Fields one gg run keeps, by Harness name: each Harness that gave a quota failure earlier in the Run, and each
// that failed preflight. Never saved.
export interface RunFields {
  quota: Set<string>;
  unavailable: Set<string>;
}
// The entry a walk took last, as the Action Event's `fallback` names it: the Agent whose list held it, its index, and
// the condition that held.
export interface Taken {
  from: string;
  entry: number;
  matched: Record<string, rules.Condition>;
}
// The Agent the walk ends at, the entry that picked it (null when the Vertex's own Agent runs), and whether the last
// Attempt's failure is caught: an entry held and the walk ends at another Agent than the one that failed.
export interface Choice {
  agent: string;
  fallback: Taken | null;
  caught: boolean;
}
// What a walk reads: the Vertex's Agent by name, every Agent it can reach by name, the Vertex, the Visit number (absent
// at preflight, Q4 A), the Visit's last Attempt with the Agent that ran it, and the Run's Run Fields.
export interface Walk {
  start: string;
  agents: ReadonlyMap<string, Listed>;
  vertex: string;
  visit?: number;
  last?: { agent: string; resolution: visit.TableResolution } | null;
  run: RunFields;
}

// The fixed rows that stop before the list is read, so no entry catches one (ADR 0037 point 4).
export const NEVER_CAUGHT = ['cleanup-unconfirmed', 'integrity-violation'];
// A failure the walk may catch: every other fixed row an Attempt fails by; `claimed` is no failure.
const CATCHABLE: ReadonlySet<string | null> = new Set(
  outcome.FIXED_ROWS.map(({ name }) => name).filter((name) => ![...NEVER_CAUGHT, 'claimed'].includes(name)),
);

// What a `when` reads at the Agent whose list it is (ADR 0037 point 2): the last Attempt's Failure Class and engine
// Outcome, each absent unless it gave one, the Visit and Vertex, and the Run Fields of that Agent's Harness.
function fieldsOf(walk: Walk, harness: string | undefined) {
  const resolution = walk.last?.resolution;
  return {
    ...(resolution?.failureClass != null && { failure: { class: resolution.failureClass } }),
    ...(resolution && outcome.HARNESS_OUTCOMES.includes(resolution.outcome) && { outcome: resolution.outcome }),
    ...(walk.visit !== undefined && { visit: walk.visit }),
    vertex: walk.vertex,
    run: { quota: walk.run.quota.has(harness!), unavailable: walk.run.unavailable.has(harness!) },
  };
}

// From the Vertex's Agent, the first entry whose `when` holds picks the next Agent, until none holds; an Agent the walk
// already passed ends it, so a cycle, which the validator refuses, cannot hang a Run.
export function choose(walk: Walk): Choice {
  let agent = walk.start;
  let taken: Taken | null = null;
  const passed = new Set([agent]);
  for (;;) {
    const listed = walk.agents.get(agent);
    const fields = fieldsOf(walk, listed?.harness);
    const index = rules.evaluate({ rows: (listed?.fallback ?? []).map(({ when }) => ({ when, outcome: '' })) }, fields);
    const entry = index === null ? null : listed!.fallback![index];
    if (!entry || passed.has(entry.use)) break;
    taken = { from: agent, entry: index!, matched: entry.when };
    agent = entry.use;
    passed.add(agent);
  }
  const last = walk.last;
  const caught = !!last && CATCHABLE.has(last.resolution.row) && taken !== null && agent !== last.agent;
  return { agent, fallback: taken, caught };
}

// A gg run's Run Fields at its start: no quota failure yet, and the Harnesses preflight found unavailable.
export function runFields(unavailable: Iterable<string> = []): RunFields {
  return { quota: new Set(), unavailable: new Set(unavailable) };
}

// The Agents a walk reads at a Vertex by name: those its Agent reaches, and its own Agent last, which a cycle reaching
// it back does not replace.
const listedAt = (own: [string, model.Agent], fallbacks: Record<string, model.Agent> = {}) =>
  new Map([...Object.entries(fallbacks), own]) as unknown as ReadonlyMap<string, Listed>;

// Whether preflight passes Agent `start` on a failed Harness at a Vertex (ADR 0037 point 6, #611 Q4 A): the walk from
// it, with run.unavailable true for every failed Harness, no failure yet and no Visit number, ends at an Agent on a
// passing Harness. A Vertex's inline Agent takes no list.
export function covers(
  place: { id: string; vertex: Pick<model.Vertex, 'use' | 'agent' | 'fallbacks'> },
  start: string,
  failed: ReadonlySet<string>,
): boolean {
  const { use, agent, fallbacks } = place.vertex;
  if (use === null || !agent) return false;
  const agents = listedAt([use, agent], fallbacks);
  const chosen = choose({ start, agents, vertex: place.id, run: runFields(failed) }).agent;
  return !failed.has(agents.get(chosen)!.harness);
}

// The Agent an Attempt runs as: its name (null for a Vertex's inline Agent, which takes no list), the Agent and Persona
// its Visit pinned, the entry that picked it, whether the last Attempt's failure is caught, the Agent that ran the
// Action's call before (null for none), that call's Attempt, and whether its Agent differs from that one, which starts
// it clean (#611 Q5 A).
export interface RunningAgent {
  name: string | null;
  agent: model.Agent;
  persona: NonNullable<visit.ConfigurationSnapshot['persona']>;
  fallback: Taken | null;
  caught: boolean;
  previous: string | null;
  left: marker.ActionIdentity | null;
  changed: boolean;
}
type Context = Pick<RunContext, 'record' | 'flow' | 'runFields' | 'markerOf'>;
// The Action's call before, as the walk reads it: the Agent that ran it, by name (undefined in a version 6 row, whose
// calls all ran as the Vertex's own), its Resolution, and its Attempt.
type Last = {
  agent: string | null | undefined;
  resolution: visit.TableResolution;
  identity?: marker.ActionIdentity;
} | null;

// The Vertex's own Agent as its Visit pinned it, by the name pinned with it. A Visit a version 6 gg entered pinned no
// name and no fallback list, so its Agent's name is the Flow's.
export function own(context: Pick<Context, 'record' | 'flow'>): RunningAgent {
  const snapshot = context.record.configurationSnapshot!;
  const name =
    snapshot.use !== undefined ? snapshot.use : (context.flow.ticket.vertices.get(snapshot.vertex)?.use ?? null);
  return {
    name,
    agent: snapshot.agent!,
    persona: snapshot.persona!,
    fallback: null,
    caught: false,
    previous: null,
    left: null,
    changed: false,
  };
}

// The walk at the Visit's pinned Agents after `last`.
export function pick(context: Omit<Context, 'markerOf'>, last: Last): RunningAgent {
  const snapshot = context.record.configurationSnapshot!;
  const ownAgent = own(context);
  const ownName = ownAgent.name;
  if (ownName === null) return ownAgent;
  const pinned = Object.entries(snapshot.fallbacks ?? {}).map(([name, { agent }]) => [name, agent] as const);
  const choice = choose({
    start: ownName,
    agents: listedAt([ownName, snapshot.agent!], Object.fromEntries(pinned)),
    vertex: snapshot.vertex,
    visit: snapshot.visit,
    last: last && { agent: last.agent ?? ownName, resolution: last.resolution },
    run: context.runFields,
  });
  const picked =
    choice.agent === ownName ? ownAgent : { ...ownAgent, name: choice.agent, ...snapshot.fallbacks![choice.agent]! };
  const previous = last && (last.agent ?? ownName);
  return {
    ...picked,
    fallback: choice.fallback,
    caught: choice.caught,
    previous,
    left: last?.identity ?? null,
    changed: !!last && previous !== picked.name,
  };
}

// The Action's call before an Attempt, by its saved evidence: the Attempt before it, or for a recovery pass's first
// Attempt the last call of the passes before. None for the Action's first Attempt, or a version 5 record's, saved
// with no evidence.
function callBefore(context: Context, actionIdentity: marker.ActionIdentity) {
  const attempt = actionIdentity.attempt ?? 1;
  const executionRecord = context.record;
  const found =
    attempt > 1
      ? writeAhead.findEntry(executionRecord, context.markerOf({ ...actionIdentity, attempt: attempt - 1 }), 'evidence')
      : executionRecord.writeAheadLog.findLast((entry) => {
          if (entry.step !== 'evidence' || entry.effect !== 'call') return false;
          const parts = marker.partsOf(entry.actionMarker);
          return (
            parts.vertex === actionIdentity.vertex &&
            Number(parts.visit) === actionIdentity.visit &&
            parts.action === actionIdentity.action &&
            Number(parts.recovery) < actionIdentity.recovery
          );
        });
  const evidence = found?.evidence as writeAhead.CallEvidence | null | undefined;
  if (evidence?.usageDelta === undefined) return null;
  const { recovery, attempt: number } = marker.partsOf(found!.actionMarker);
  return {
    agent: evidence.agent?.name,
    resolution: evidence as visit.TableResolution,
    identity: { ...actionIdentity, recovery: Number(recovery), attempt: Number(number) },
  };
}

// The Agent Attempt `actionIdentity.attempt` runs as: the walk after the saved result of the Action's call before it.
export const running = (context: Context, actionIdentity: marker.ActionIdentity): RunningAgent =>
  pick(context, callBefore(context, actionIdentity));

// Each Agent's retries in an Action are its own: a fallback's under the Action's key with its name (#611 Q3 A).
export const retryKey = (actionKey: string, { name, fallback }: RunningAgent): string =>
  fallback ? `${actionKey}/${name}` : actionKey;

// What a call's evidence keeps of the Agent that ran it, and the entry that picked it (ADR 0038 point 1).
export const calledAs = ({ name, agent, persona, fallback }: RunningAgent) => ({
  agent: {
    name,
    harness: agent.harness,
    model: agent.model,
    effort: agent.effort,
    persona: persona.name,
    personaHash: persona.hash,
  },
  fallback: fallback as writeAhead.TakenEntry | null,
});

// The Agent that ran a Visit's last call, which its commit and comment name, with the entry that picked it: the one its
// evidence keeps, else, for a call a version 6 gg saved, the Vertex's own as the Visit pinned it.
export function ranLast(
  executionRecord: Context['record'],
): Required<writeAhead.CutOffAgent> & { fallback: writeAhead.TakenEntry | null } {
  const snapshot = executionRecord.configurationSnapshot!;
  const evidence = executionRecord.writeAheadLog.findLast((entry) => {
    if (entry.step !== 'evidence' || entry.effect !== 'call') return false;
    const parts = marker.partsOf(entry.actionMarker);
    return parts.vertex === snapshot.vertex && Number(parts.visit) === snapshot.visit;
  })?.evidence as writeAhead.CallEvidence | undefined;
  if (evidence?.agent) return { name: null, ...evidence.agent, fallback: evidence.fallback ?? null };
  const { agent, persona } = snapshot;
  return {
    name: snapshot.use ?? null,
    harness: agent!.harness,
    model: agent!.model,
    effort: agent!.effort,
    persona: persona!.name,
    personaHash: persona!.hash,
    fallback: null,
  };
}
