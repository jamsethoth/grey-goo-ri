// The Fallback (ADR 0037): an Agent's ordered list of { use, when }, walked from the Vertex's Agent before every
// Attempt to pick the Agent that runs it, whether a failure is caught, and the Run Fields its `when` reads, kept for
// one gg run.

import type * as marker from './marker.ts';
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

// A failure the walk may catch: every fixed row an Attempt fails by, but cleanup-unconfirmed and an Integrity
// Violation, which stop before the list is read (ADR 0037 point 4); `claimed` is no failure.
const CATCHABLE: ReadonlySet<string | null> = new Set(
  outcome.FIXED_ROWS.map(({ name }) => name).filter(
    (name) => !['cleanup-unconfirmed', 'integrity-violation', 'claimed'].includes(name),
  ),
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
// already passed ends it, so a cycle (#610 refuses one) cannot hang a Run.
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

// The Agent an Attempt runs as: its name (null for a Vertex's inline Agent, which takes no list), the Agent and Persona
// its Visit pinned, the entry that picked it, whether the last Attempt's failure is caught, the Agent that ran the
// Attempt before (null for none), and whether it differs from that one, which starts it clean (#611 Q5 A).
export interface RunningAgent {
  name: string | null;
  agent: model.Agent;
  persona: NonNullable<visit.ConfigurationSnapshot['persona']>;
  fallback: Taken | null;
  caught: boolean;
  previous: string | null;
  changed: boolean;
}
type Context = Pick<RunContext, 'record' | 'flow' | 'runFields' | 'markerOf'>;
// The Attempt before, as the walk reads it: the Agent that ran it, by name (undefined in a version 6 row, whose calls
// all ran as the Vertex's own), and its Resolution.
type Last = { agent: string | null | undefined; resolution: visit.TableResolution } | null;

// The walk at the Visit's pinned Agents after `last`. shortcut: the Vertex's own Agent's name is the Flow's `use`, so a
// Visit resumed under a Flow that renamed it reads the new name; pin it in the snapshot if that ever matters.
export function pick(context: Omit<Context, 'markerOf'>, last: Last): RunningAgent {
  const snapshot = context.record.configurationSnapshot!;
  const own = context.flow.ticket.vertices.get(snapshot.vertex)?.use ?? null;
  const ownAgent = { name: own, agent: snapshot.agent!, persona: snapshot.persona! };
  if (own === null) return { ...ownAgent, fallback: null, caught: false, previous: null, changed: false };
  const pinned = Object.entries(snapshot.fallbacks ?? {}).map(([name, { agent }]) => [name, agent] as const);
  const choice = choose({
    start: own,
    agents: new Map([...pinned, [own, snapshot.agent!]]) as unknown as ReadonlyMap<string, Listed>,
    vertex: snapshot.vertex,
    visit: snapshot.visit,
    last: last && { agent: last.agent ?? own, resolution: last.resolution },
    run: context.runFields,
  });
  const picked = choice.agent === own ? ownAgent : { name: choice.agent, ...snapshot.fallbacks![choice.agent]! };
  const previous = last && (last.agent ?? own);
  return {
    ...picked,
    fallback: choice.fallback,
    caught: choice.caught,
    previous,
    changed: !!last && previous !== picked.name,
  };
}

// The Agent Attempt `actionIdentity.attempt` runs as: the walk after the saved result of the Attempt before it, none
// for a first Attempt.
export function running(context: Context, actionIdentity: marker.ActionIdentity): RunningAgent {
  const attempt = actionIdentity.attempt ?? 1;
  const before = attempt > 1 ? context.markerOf({ ...actionIdentity, attempt: attempt - 1 }) : null;
  const evidence = before === null ? undefined : writeAhead.findEntry(context.record, before, 'evidence')?.evidence;
  const called = evidence?.usageDelta === undefined ? null : (evidence as writeAhead.CallEvidence);
  return pick(context, called && { agent: called.agent?.name, resolution: called as visit.TableResolution });
}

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
