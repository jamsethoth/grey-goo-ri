// Harness preflight over the admitted Flows, for lib/configuration-check.ts alone: each Vertex's Agents' Harness
// validated with their tools resolved, each used Harness's doctor once, and the failed Harnesses a fallback covers,
// which are unavailable for the Run (ADR 0037 point 6).
import { isDeepStrictEqual } from 'node:util';
import type * as configurationCheck from './configuration-check.ts';
import * as fallback from './fallback.ts';
import * as contract from './harnesses/contract.ts';
import * as jsonValue from './json-value.ts';
import * as referencePaths from './reference-paths.ts';
import type * as runContext from './run-context.ts';
import * as report from './validate/report.ts';

type DeclaredFlow = Pick<configurationCheck.DeclaredFlow, 'declared' | 'resolved'>;

// A Harness module as preflight calls it, once the contract check has passed it.
interface PreflightHarness {
  validate(agent: unknown): Promise<runContext.Validated>;
  resolveTools: runContext.Harness['resolveTools'];
  doctor(options: runContext.DoctorOptions): runContext.DoctorReport | Promise<runContext.DoctorReport>;
}

// Each registered Harness a Vertex's Agent selects, with the Agents the Flows run on it, as declared: by the name the
// Vertices use, or, for an inline Agent or one that differs from the Agent already under its name, by
// `<flow>.<vertex>` of the first Vertex that runs it, or its next free `#<n>` when that key is taken; an Agent equal to
// one already given is given once (#484 D1 A, F7, D4 A). A Map, so a configured name stays data (#174, F6).
function agentsByHarness(flows: DeclaredFlow[], harnesses: Record<string, unknown>) {
  const vertices = [...flows.flatMap(vertexAgents), ...flows.flatMap(reachedAgents)];
  const used = new Map<string, Map<string, jsonValue.JsonValue>>();
  // Every name a Vertex uses is held before any generated key, so a named Agent keeps its name whatever the Vertex
  // order (#484 D5 A).
  for (const namesPass of [true, false])
    for (const { key, use, agent } of vertices) {
      const harnessName = referencePaths.isRecord(agent) ? agent.harness : undefined;
      if (typeof harnessName !== 'string' || !Object.hasOwn(harnesses, harnessName)) continue;
      const agents = used.get(harnessName) ?? new Map<string, jsonValue.JsonValue>();
      used.set(harnessName, agents);
      if ([...agents.values()].some((given) => isDeepStrictEqual(given, agent))) continue;
      if (namesPass) {
        if (typeof use === 'string' && !agents.has(use)) agents.set(use, agent);
      } else {
        let name = key;
        for (let suffix = 2; agents.has(name); suffix++) name = `${key}#${suffix}`;
        agents.set(name, agent);
      }
    }
  return new Map([...used].map(([harnessName, agents]) => [harnessName, Object.fromEntries(agents)]));
}

// Each Vertex's Agent, keyed `<flow>.<vertex>`.
const vertexAgents = ({ declared }: DeclaredFlow) =>
  Object.entries(declared.ticket.vertices).map(([id, { use, agent }]) => ({
    key: `${declared.name}.${id}`,
    use,
    agent,
  }));
// Each Agent a Vertex's Agent reaches through its fallback list, by its name (ADR 0037).
const reachedAgents = ({ resolved }: DeclaredFlow) =>
  Object.values(resolved?.ticket.vertices ?? {}).flatMap(({ fallbacks = {} }) =>
    Object.entries(fallbacks).map(([use, agent]) => ({ key: use, use, agent: agent as jsonValue.JsonValue })),
  );

type Registered = { harnesses: Record<string, unknown>; commands: Record<string, string> };
// Each Vertex's registered Harness, checked by name before any GitHub access, in the Flow as written: a Flow with an
// error is checked too, so gg doctor and gg run list the same errors (#362). Each Agent the Vertex's Agent reaches
// through its fallback list is checked at the Vertex too, from the Resolved Flow (ADR 0037).
async function harnessProblems(failed: report.Report, flow: DeclaredFlow, registered: Registered) {
  for (const [id, { agent }] of Object.entries(flow.declared.ticket.vertices)) {
    const reached = Object.values(flow.resolved?.ticket.vertices[id]?.fallbacks ?? {});
    const location = `flows.${flow.declared.name}.ticket.vertices.${id}`;
    for (const checked of [agent, ...reached])
      await agentProblems(failed, { id, location, agent: checked }, registered);
  }
}

// One Agent's registered Harness at a Vertex.
async function agentProblems(
  failed: report.Report,
  { id, location, agent }: { id: string; location: string; agent: jsonValue.JsonValue },
  { harnesses, commands }: Registered,
) {
  const harnessName = referencePaths.isRecord(agent) ? agent.harness : undefined;
  // A Vertex without an Agent (publish) runs on no Harness; an unset or unregistered one is the validator's error.
  if (typeof harnessName !== 'string' || !Object.hasOwn(harnesses, harnessName)) return;
  const harness = harnesses[harnessName] as PreflightHarness;
  try {
    contract.assertHarness(harness);
    const { ok, errors, refusedServers } = await harness.validate(agent);
    // A refused MCP server is named by server and key alone, so no token it keeps reaches a Problem (#517 Q4 A).
    for (const { server, key } of refusedServers) {
      const message = `vertex ${id}: harness ${harnessName}: MCP server ${server} has a token at ${key}`;
      report.error(failed, location, 'mcp-server-refused', message, {
        vertex: id,
        harness: harnessName,
        server,
        key,
      });
    }
    if (errors.length || (!ok && !refusedServers.length)) throw new Error(errors.join('; '));
    // The agent Action copies what it returns, so a value it could not copy, a Promise among them, fails here.
    const tools: unknown = harness.resolveTools(agent, { commands, platform: process.platform });
    if (tools instanceof Promise) tools.catch(() => {});
    jsonValue.checked(tools, 'resolveTools');
  } catch (err) {
    const reason = (err as Error).message.split('\n')[0];
    const message = `vertex ${id}: harness ${harnessName}: ${reason}`;
    report.error(failed, location, 'harness-preflight-failed', message, { vertex: id, harness: harnessName, reason });
  }
}

// The failed Harnesses whose every Agent, at every Vertex of every admitted Flow, a fallback entry covers (ADR 0037
// point 6): run.unavailable for the Run, and their failures warnings, which gg doctor still shows. Each failure takes a
// covered code of its own as a warning, since each failed code means an error. A Flow that did not
// resolve fails preflight anyway, so then none is covered.
function coveredHarnesses(environment: report.Report, flows: DeclaredFlow[]): string[] {
  const harnessOf = (problem: report.Problem) =>
    FAILED_CODES.includes(problem.code) ? (problem.params as { harness: string }).harness : undefined;
  const failed = new Set(environment.errors.flatMap((problem) => harnessOf(problem) ?? []));
  if (!failed.size || flows.some(({ resolved }) => !resolved)) return [];
  const vertices = flows.flatMap(({ resolved }) =>
    Object.entries(resolved!.ticket.vertices).map(([id, vertex]) => ({ id, vertex })),
  );
  const covered = [...failed].filter((harness) =>
    vertices.every((place) => {
      const { use, agent, fallbacks } = place.vertex;
      const on = [[use, agent] as const, ...Object.entries(fallbacks ?? {})].filter(
        ([, of]) => of?.harness === harness,
      );
      return on.every(([name]) => name !== null && fallback.covers(place, name, failed));
    }),
  );
  const moved = environment.errors.filter((problem) => covered.includes(harnessOf(problem)!));
  environment.errors = environment.errors.filter((problem) => !moved.includes(problem));
  for (const problem of moved)
    if (problem.code === 'harness-preflight-failed')
      report.warn(environment, problem.at, 'harness-preflight-covered', problem.message, problem.params);
    else if (problem.code === 'harness-doctor-failed')
      report.warn(environment, problem.at, 'harness-doctor-covered', problem.message, problem.params);
  return covered;
}
const FAILED_CODES: readonly string[] = ['harness-preflight-failed', 'harness-doctor-failed'];

const passesContract = (harness: unknown) => {
  try {
    contract.assertHarness(harness);
    return true;
  } catch {
    return false;
  }
};

// Each used Harness's doctor, once however many Vertices run on it (Q1 A, G15): a failed check is one Problem at no
// configuration path, as the State Database's is, an error or a warning as the check says; a passed one is added to
// `passes` (#494).
async function doctorProblems(
  found: report.Report,
  used: Map<string, Record<string, jsonValue.JsonValue>>,
  { harnesses, probe, passes }: { harnesses: Record<string, unknown>; probe: boolean; passes: string[] },
) {
  for (const [harnessName, agents] of used) {
    const harness = harnesses[harnessName] as PreflightHarness;
    // A Harness the contract check refuses is preflight's error at each of its Vertices, so its doctor does not run.
    if (!passesContract(harness)) continue;
    let checks: runContext.DoctorCheck[];
    try {
      ({ checks } = await harness.doctor({ probe, agents }));
    } catch (err) {
      checks = [{ name: 'doctor', ok: false, severity: 'error', message: (err as Error).message.split('\n')[0]! }];
    }
    for (const { name: check, ok, severity, message } of checks) {
      const text = `harness ${harnessName}: ${check}: ${message}`;
      if (ok) {
        passes.push(text);
        continue;
      }
      const params = { harness: harnessName, check, reason: message };
      if (severity === 'warning') report.warn(found, '', 'harness-doctor-failed', text, params);
      else report.error(found, '', 'harness-doctor-failed', text, params);
    }
  }
}

// Every admitted Flow's Harnesses checked into `environment`: each check that passed, as `harness <name>: <check>:
// <message>`, and the failed Harnesses a fallback covers.
export async function preflight(
  environment: report.Report,
  flows: DeclaredFlow[],
  { harnesses, commands, probe }: Registered & { probe: boolean },
): Promise<{ passes: string[]; unavailable: string[] }> {
  for (const flow of flows) await harnessProblems(environment, flow, { harnesses, commands });
  const passes: string[] = [];
  await doctorProblems(environment, agentsByHarness(flows, harnesses), { harnesses, probe, passes });
  return { passes, unavailable: coveredHarnesses(environment, flows) };
}
