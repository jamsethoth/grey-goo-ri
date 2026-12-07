// An Agent's fallback list, for lib/validate/agents.ts and flows.ts alone: its shape at agents.<name>.fallback, each
// entry naming a declared Agent of the same access and its `when` a Rule Table condition over the fields ADR 0037
// lists, on values each can hold; a cycle the lists form; and the Agents a Vertex's Agent reaches through them.

import * as fallback from '../fallback.ts';
import type * as model from '../model.ts';
import * as outcome from '../outcome.ts';
import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import * as rules from '../rules.ts';
import * as agentChecks from './agents.ts';
import * as report from './report.ts';

const ENTRY_KEYS = ['use', 'when'];
// A login or a spending limit fixes these Failure Classes, not another Agent (ADR 0037 point 4).
const USER_FIXED = ['auth', 'budget'];
// A list as typed, undefined when left out.
export type List = readonly fallback.Entry[] | undefined;
type Value = Record<string, unknown>;
// The Agent whose list is checked, by name, the declared Agents, and what each field of a `when` can hold.
interface Owner {
  name: string;
  agents: unknown;
  fields: rules.FieldMap;
}

// The id of every Vertex in the source's Flows, undefined while a Flow's Vertices cannot be read.
function vertexIds({ flows = {} }: Value): string[] | undefined {
  if (!referencePaths.isRecord(flows)) return undefined;
  const ids: string[] = [];
  for (const declared of Object.values(flows)) {
    const ticket = referencePaths.isRecord(declared) ? declared.ticket : undefined;
    const vertices = referencePaths.isRecord(ticket) ? ticket.vertices : undefined;
    if (!referencePaths.isRecord(vertices)) return undefined;
    ids.push(...Object.keys(vertices));
  }
  return report.unique(ids);
}
// What each field of a `when` can hold (ADR 0037 point 2, #610 Q1 A); `vertex` is left out while its ids are unknown.
function whenFields(config: Value): rules.FieldMap {
  const vertices = vertexIds(config);
  return {
    'failure.class': { kind: 'enum', values: Object.keys(outcome.FAILURE_CLASSES) },
    outcome: { kind: 'enum', values: outcome.HARNESS_OUTCOMES },
    visit: { kind: 'integer', min: 1 },
    ...(vertices && { vertex: { kind: 'enum', values: vertices } }),
    'run.quota': { kind: 'boolean' },
    'run.unavailable': { kind: 'boolean' },
  };
}
// Whether a field can hold the value a condition names. A comparison names none, so any fits an integer.
function fits(field: rules.FieldSpec, condition: rules.Condition) {
  if (field.kind === 'enum') return typeof condition === 'string' && field.values.includes(condition);
  if (field.kind === 'boolean') return typeof condition === 'boolean';
  return typeof condition === 'number' ? condition >= field.min! : typeof condition === 'object';
}

// One condition's value: no stop an entry never catches, and one its field can hold.
function checkValue(
  problems: report.Report,
  location: string,
  field: { name: string; type: rules.FieldSpec | undefined },
  condition: rules.Condition,
) {
  const { name, type } = field;
  const value = String(condition);
  if (['failure.class', 'outcome'].includes(name) && fallback.NEVER_CAUGHT.includes(value)) {
    const message = `${name} ${value} stops the Visit before a fallback is read, so no entry catches it`;
    report.error(problems, location, 'fallback-never-caught', message, { field: name, value });
  } else if (type && !fits(type, condition)) {
    const message =
      `condition ${JSON.stringify(condition)} on ${JSON.stringify(name)} ` +
      `does not fit its field, which is ${JSON.stringify(type)}`;
    report.error(problems, location, 'rule-condition-mismatch', message, { field: name, condition, type });
  } else if (name === 'failure.class' && USER_FIXED.includes(value)) {
    const message = `a login or a spending limit fixes a failure of class ${value}, not another Agent`;
    report.warn(problems, location, 'fallback-user-fixed', message, { failureClass: value });
  }
}

// An entry's `when`: an object of conditions, each on a field ADR 0037 lists. A null is a null-value, reported apart.
function checkWhen(problems: report.Report, location: string, when: unknown, fields: rules.FieldMap) {
  if (!referencePaths.isRecord(when)) {
    report.error(problems, location, 'not-an-object', 'when must be an object of conditions');
    return;
  }
  report.unknownKeys(problems, when, fallback.WHEN_FIELDS, location);
  for (const [field, condition] of Object.entries(when)) {
    if (!fallback.WHEN_FIELDS.includes(field) || condition === null) continue;
    if (rules.isCondition(condition)) checkValue(problems, location, { name: field, type: fields[field] }, condition);
    else {
      const message =
        `condition on ${JSON.stringify(field)} must be a string, boolean or integer, ` +
        `or an object of ${procedures.OPERATORS.join(', ')} with integers`;
      report.error(problems, location, 'invalid-rule-condition', message, { field });
    }
  }
}

// A declared Agent as written; one that is not an object is reported at agents.<name>.
function declaredAgent(agents: unknown, name: string): Value {
  const agent = report.hasOwnKey(agents, name) ? (agents as Value)[name] : undefined;
  return referencePaths.isRecord(agent) ? agent : {};
}

// A fallback runs with its Agent's access (ADR 0037 point 5), read-only when left out; an access that is not a
// Permission Intent, and an Agent that is not an object, is reported at its own path.
function checkAccess(problems: report.Report, location: string, use: string, { name, agents }: Owner) {
  if (!referencePaths.isRecord((agents as Value)[use])) return;
  const [access, expected] = [use, name].map((agent) => {
    const { access: written = 'read-only' } = declaredAgent(agents, agent);
    return agentChecks.PERMISSION_INTENTS.find((intent) => intent === written);
  });
  if (!access || !expected || access === expected) return;
  const message = `falls back to agent ${use}, whose access is ${access}, not agent ${name}'s ${expected}`;
  report.error(problems, location, 'fallback-access-differs', message, { agent: use, access, expected });
}

// One entry: an object of `use`, a declared Agent, and `when`.
function checkEntry(problems: report.Report, location: string, entry: unknown, owner: Owner) {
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
  if (report.hasOwnKey(owner.agents, use)) checkAccess(problems, location, use, owner);
  else if (use != null)
    report.error(
      problems,
      location,
      'undeclared-agent',
      `falls back to agent ${JSON.stringify(use)}, which is not declared`,
      {
        agent: use,
      },
    );
  if (when != null) checkWhen(problems, `${location}.when`, when, owner.fields);
}

// The names an Agent's list gives as written, whatever else its checks refuse.
function namedBy(agents: unknown, name: string): string[] {
  const { fallback: list } = declaredAgent(agents, name);
  return (Array.isArray(list) ? list : []).flatMap((entry: unknown) =>
    referencePaths.isRecord(entry) && typeof entry.use === 'string' ? [entry.use] : [],
  );
}
// `names`, and each Agent their lists name as written, in turn through theirs (#610 Q2 A).
export function withNamed(names: Iterable<unknown>, agents: unknown): Set<unknown> {
  const found = new Set(names);
  for (const name of found) if (typeof name === 'string') for (const use of namedBy(agents, name)) found.add(use);
  return found;
}
// The Agents that lead to `name` and it to them, once each in declaration order, as unbounded-cycle names a cycle: one
// error for cycles that share an Agent, at the Agent declared first.
function checkCycle(problems: report.Report, location: string, { name, agents }: Owner) {
  const ahead = (from: string) => withNamed(namedBy(agents, from), agents);
  const reachable = ahead(name);
  const cycle = report
    .entries(agents)
    .map(([other]) => other)
    .filter((other) => reachable.has(other) && ahead(other).has(name));
  if (cycle[0] !== name) return;
  const message = `the fallbacks form a cycle through ${cycle.join(', ')}`;
  report.error(problems, location, 'fallback-cycle', message, { cycle });
}

// The list of Agent `name`, typed when neither it nor its entries reported; undefined when left out or null.
export function checkList(problems: report.Report, config: Value, name: string, list: unknown): List | report.Reported {
  const location = `agents.${name}.fallback`;
  if (list == null) return undefined;
  if (!Array.isArray(list)) return report.error(problems, location, 'not-a-list', 'fallback must be a list of entries');
  const before = problems.errors.length;
  const owner = { name, agents: config.agents, fields: whenFields(config) };
  list.forEach((entry, index) => checkEntry(problems, `${location}[${index}]`, entry, owner));
  checkCycle(problems, location, owner);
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
