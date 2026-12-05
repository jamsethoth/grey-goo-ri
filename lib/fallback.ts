// The Fallback (ADR 0037): an Agent's ordered list of { use, when }, walked from the Vertex's Agent before every
// Attempt to pick the Agent that runs it, whether a failure is caught, and the Run Fields its `when` reads, kept for
// one gg run.

import type * as rules from './rules.ts';
import type * as visit from './visit.ts';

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

export function choose(walk: Walk): Choice {
  void walk;
  return { agent: '', fallback: null, caught: false };
}

// A gg run's Run Fields at its start: no quota failure yet, and the Harnesses preflight found unavailable.
export function runFields(unavailable: Iterable<string> = []): RunFields {
  void unavailable;
  return { quota: new Set(), unavailable: new Set() };
}
