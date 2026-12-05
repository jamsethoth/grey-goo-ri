// An Agent's fallback list, for lib/validate/agents.ts and flows.ts alone: its shape at agents.<name>.fallback, each
// entry naming a declared Agent and its `when` a Rule Table condition over the fields ADR 0037 lists, and the Agents a
// Vertex's Agent reaches through the lists. #611 Q1 A: #610 adds every other refusal.

import * as fallback from '../fallback.ts';
import type * as model from '../model.ts';
import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import * as rules from '../rules.ts';
import type * as agentChecks from './agents.ts';
import * as report from './report.ts';

const ENTRY_KEYS = ['use', 'when'];
// A list as typed, undefined when left out.
export type List = readonly fallback.Entry[] | undefined;

// An entry's `when`: an object of conditions, each on a field ADR 0037 lists. A null is a null-value, reported apart.
function checkWhen(problems: report.Report, location: string, when: unknown) {
  if (!referencePaths.isRecord(when)) {
    report.error(problems, location, 'not-an-object', 'when must be an object of conditions');
    return;
  }
  report.unknownKeys(problems, when, fallback.WHEN_FIELDS, location);
  for (const [field, condition] of Object.entries(when))
    if (fallback.WHEN_FIELDS.includes(field) && condition !== null && !rules.isCondition(condition)) {
      const message =
        `condition on ${JSON.stringify(field)} must be a string, boolean or integer, ` +
        `or an object of ${procedures.OPERATORS.join(', ')} with integers`;
      report.error(problems, location, 'invalid-rule-condition', message, { field });
    }
}

// One entry: an object of `use`, a declared Agent, and `when`.
function checkEntry(problems: report.Report, location: string, entry: unknown, agents: unknown) {
  if (entry === null) return;
  if (!referencePaths.isRecord(entry)) {
    report.error(problems, location, 'not-an-object', 'a fallback entry must be an object of use and when');
    return;
  }
  report.unknownKeys(problems, entry, ENTRY_KEYS, location);
  for (const key of ENTRY_KEYS)
    if (entry[key] === undefined)
      report.error(problems, location, 'required-key-missing', `a fallback entry must name ${key}`, { key });
  const { use, when } = entry;
  if (use != null && !report.hasOwnKey(agents, use))
    report.error(
      problems,
      location,
      'undeclared-agent',
      `falls back to agent ${JSON.stringify(use)}, which is not declared`,
      {
        agent: use,
      },
    );
  if (when != null) checkWhen(problems, `${location}.when`, when);
}

// The list at `location`, typed when none of its entries reported; undefined when left out or null.
export function checkList(
  problems: report.Report,
  location: string,
  list: unknown,
  agents: unknown,
): List | report.Reported {
  if (list == null) return undefined;
  if (!Array.isArray(list)) return report.error(problems, location, 'not-a-list', 'fallback must be a list of entries');
  const before = problems.errors.length;
  list.forEach((entry, index) => checkEntry(problems, `${location}[${index}]`, entry, agents));
  return report.reportedSince(problems, before) ?? (list as fallback.Entry[]);
}

// Each Agent `start` reaches through the lists, in turn through theirs, by name and once, `start` itself left out; a
// refused Agent's list reaches none.
export function reached(start: string, agents: ReadonlyMap<string, agentChecks.CheckedAgent>): string[] {
  const found = new Set([start]);
  for (const name of found) {
    const typed = agents.get(name)?.typed;
    if (typed && !report.isReported(typed)) for (const { use } of typed.fallback ?? []) found.add(use);
  }
  found.delete(start);
  return [...found];
}

// A Vertex's Agent, then each Agent it reaches.
export const withReached = (agent: agentChecks.VertexAgent) => [agent, ...Object.values(agent.fallbacks ?? {})];

// What the Resolved Flow carries of the Agents a Vertex's Agent reaches: each as typed, or the first that was not,
// and nothing when it reaches none, so a Vertex with no fallback resolves as before.
export function typedReached({ fallbacks = {} }: agentChecks.VertexAgent): {
  fallbacks?: Record<string, model.Agent> | undefined | report.Reported;
} {
  const entries = Object.entries(fallbacks);
  if (!entries.length) return {};
  const typed: Record<string, model.Agent> = {};
  for (const [name, { typed: agent }] of entries) {
    if (agent == null || report.isReported(agent)) return { fallbacks: agent ?? undefined };
    typed[name] = agent;
  }
  return { fallbacks: typed };
}
