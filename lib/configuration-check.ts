// What the configuration check finds, which gg doctor and gg run both judge by (V1): each source's Flows as the
// validator resolves them, the settings, the user Flows that do not fit the repository, the State Database, the
// Execution Records whose Flow is gone, and preflight over every admitted Flow's Harnesses. The commands differ only
// in how they present it, and in gg run's choice of Flow (#362). Both also read the repository's GitHub owner/name.
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import * as config from './config.ts';
import type * as github from './github.ts';
import * as contract from './harnesses/contract.ts';
import * as interpreter from './interpreter.ts';
import * as jsonValue from './json-value.ts';
import type * as model from './model.ts';
import * as referencePaths from './reference-paths.ts';
import * as record from './record.ts';
import * as settingsModule from './settings.ts';
import * as stateDatabase from './state-database/index.ts';
import type * as runContext from './run-context.ts';
import * as report from './validate/report.ts';
import * as validator from './validate/index.ts';

// A user Flow's name carries its source, so no Flow shadows another (ADR 0022).
const USER_PREFIX = 'user:';
const SOURCE_NAMES = { repository: 'the repository', user: "the user's directory" };
export type SourceName = keyof typeof SOURCE_NAMES;
export const sourceText = (source: SourceName): string => SOURCE_NAMES[source];

// One declared Flow by its qualified name: the Flow as written and its Resolved Flow when it resolved (as the validator
// gives them, named so), the files and commands it uses, the name its source declares it under, its source, and the
// files that source names.
export interface DeclaredFlow {
  declared: model.DeclaredFlowJson;
  resolved?: model.ResolvedFlowJson;
  uses: validator.Uses;
  declaredName: string;
  source: SourceName;
  files: config.SourceFiles;
}

// Each Flow of one source the validator gave, under the name `qualified` gives it.
function sourceFlows(
  validated: ReturnType<typeof validateSource>,
  source: { name: SourceName; files: config.SourceFiles },
  qualified: (declaredName: string) => string,
): [string, DeclaredFlow][] {
  const resolvedFlows = new Map(Object.entries(validated.flows));
  const uses = new Map(Object.entries(validated.uses));
  return Object.entries(validated.declared).map(([declaredName, declared]) => {
    const name = qualified(declaredName);
    const resolved = resolvedFlows.get(declaredName);
    const flow: DeclaredFlow = {
      declared: { ...declared, name },
      ...(resolved && { resolved: { ...resolved, name } }),
      uses: uses.get(declaredName) ?? { files: [], commands: [] },
      declaredName,
      source: source.name,
      files: source.files,
    };
    return [name, flow];
  });
}

// One source through the validator, against the repository's commands and labelPrefix, its schemas and templates read
// from its own files.
function validateSource(
  source: config.Source,
  files: config.SourceFiles,
  { harnesses, repository }: { harnesses: unknown; repository: config.Source },
) {
  return validator.validate(source, {
    harnesses,
    readSchema: (name) => JSON.parse(config.namedFile(files, name)),
    readTemplate: (name) => config.namedFile(files, name),
    contract: { commands: repository.commands, labelPrefix: repository.labelPrefix },
  });
}

const declaresFlows = (source: config.Source) =>
  ['flows', 'procedures', 'agents'].some((key) => Object.hasOwn(source, key));

// The user's Flows, which serve every repository: one that names a command this repository does not declare does not
// fit it, a warning in gg doctor and an error only when selected (Q21), so the validator's own undeclared-command
// errors give way to that.
function userFlows(configuration: config.Configuration, harnesses: unknown) {
  const { user, repository, repositoryFile, files } = configuration;
  const flows = new Map<string, DeclaredFlow>();
  const misfits = new Map<string, report.Problem>();
  if (!declaresFlows(user)) return { flows, errors: [], warnings: [], misfits };
  const validated = validateSource(user, files.user, { harnesses, repository });
  // A Problem's location names the user's source, as its Flows' names do.
  // eslint-disable-next-line id-denylist -- a Problem's location is at
  const located = (problem: report.Problem) => ({ ...problem, at: `${USER_PREFIX}${problem.at || 'gg.json'}` });
  const fits = (problem: report.Problem) => problem.code !== 'no-flow-declared' && !validator.isMissingCommand(problem);
  for (const [name, flow] of sourceFlows(
    validated,
    { name: 'user', files: files.user },
    (declared) => USER_PREFIX + declared,
  )) {
    flows.set(name, flow);
    const [command] = flow.uses.commands.filter((named) => !report.hasOwnKey(repository.commands, named));
    if (command === undefined) continue;
    const { declaredName } = flow;
    const found = report.newReport();
    const message =
      `Flow ${name} names command ${JSON.stringify(command)}, which ${repositoryFile} does not declare, so it cannot ` +
      'run in this repository';
    report.warn(found, `${USER_PREFIX}flows.${declaredName}`, 'undeclared-command', message, { command });
    misfits.set(name, found.warnings[0]!);
  }
  return {
    flows,
    errors: validated.errors.filter(fits).map(located),
    warnings: validated.warnings.map(located),
    misfits,
  };
}

// Every declared Flow of both sources by its qualified name, the Problems of their Flows, and each user Flow that does
// not fit the repository.
function declaredFlows(configuration: config.Configuration, harnesses: unknown) {
  const { repository, files } = configuration;
  const validated = validateSource(repository, files.repository, { harnesses, repository });
  const user = userFlows(configuration, harnesses);
  // With a user Flow to run, a repository that declares none still has its contract to run it under.
  const repositoryErrors = validated.errors.filter(
    (problem) => problem.code !== 'no-flow-declared' || !user.flows.size,
  );
  const flows = new Map(sourceFlows(validated, { name: 'repository', files: files.repository }, (name) => name));
  for (const [name, flow] of user.flows) flows.set(name, flow);
  return {
    flows,
    errors: [...repositoryErrors, ...user.errors],
    warnings: [...validated.warnings, ...user.warnings],
    misfits: user.misfits,
  };
}

// What a resumed Execution whose Flow is gone says, in the Run's log and in gg doctor (A2).
export const missingFlowAdvice = (flow: string, ticket: number): string =>
  `runs Flow ${flow}, which is no longer declared; declare it again to resume it, or run gg work abandon ${ticket} ` +
  'to start over';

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
function agentsByHarness(flows: model.DeclaredFlowJson[], harnesses: Record<string, unknown>) {
  const vertices = flows.flatMap((flow) =>
    Object.entries(flow.ticket.vertices).map(([id, { use, agent }]) => ({ key: `${flow.name}.${id}`, use, agent })),
  );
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

// Each Vertex's registered Harness, checked by name before any GitHub access, in the Flow as written: a Flow with an
// error is checked too, so gg doctor and gg run list the same errors (#362).
async function harnessProblems(
  failed: report.Report,
  flow: model.DeclaredFlowJson,
  { harnesses, commands }: { harnesses: Record<string, unknown>; commands: Record<string, string> },
) {
  for (const [id, { agent }] of Object.entries(flow.ticket.vertices)) {
    const harnessName = referencePaths.isRecord(agent) ? agent.harness : undefined;
    // A Vertex without an Agent (publish) runs on no Harness; an unset or unregistered one is the validator's error.
    if (typeof harnessName !== 'string' || !Object.hasOwn(harnesses, harnessName)) continue;
    const harness = harnesses[harnessName] as PreflightHarness;
    const location = `flows.${flow.name}.ticket.vertices.${id}`;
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
}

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

// A repository without a State Database, as an error: only gg init creates one (#150).
function stateDatabaseProblems(found: report.Report, commonDir: string) {
  const path = stateDatabase.filePath(commonDir);
  if (!existsSync(path))
    report.error(found, '', 'state-database-missing', stateDatabase.missingMessage(commonDir), { path });
}

// Each Execution Record a Run would resume whose Flow is not admitted: gg run keeps it and exits 2 for its Ticket (A2).
// Each row the reader refuses: gg run holds its Ticket for a human (#439). gg doctor lists every one as an error.
function recordProblems(commonDir: string, admitted: ReadonlySet<string>, database: Database): report.Problem[] {
  const found = report.newReport();
  const onCorrupt = ({ recordNumber: ticket, field, reason }: record.RecordCorruptError) => {
    const message =
      `Execution Record ticket-${ticket} cannot be read: ${reason}; gg run holds Ticket ${ticket} for a human, and ` +
      `gg work abandon ${ticket} forgets it`;
    report.error(found, `records.ticket-${ticket}`, 'corrupt-record', message, {
      ticket,
      ...(field !== undefined && { field }),
      reason,
    });
  };
  for (const executionRecord of database.loadAll(commonDir, 'ticket', { onCorrupt })) {
    const { ticket, flow } = executionRecord;
    if (admitted.has(flow) || interpreter.resumption(executionRecord, database) !== 'resume') continue;
    const message = `Execution Record ticket-${ticket} ${missingFlowAdvice(flow, ticket)}`;
    report.error(found, `records.ticket-${ticket}`, 'unknown-flow', message, {
      name: flow,
      declared: [...admitted],
      ticket,
    });
  }
  return found.errors;
}

// The records' reads the check makes through the database it is given.
type Database = Pick<stateDatabase.StateDatabase, 'loadAll' | 'hasTicketEnd'>;

// What the check reads: both sources, the registered Harnesses, and the repository's common dir, which must hold the
// State Database (gg doctor may leave it out, and then checks neither it nor its records), read through `database`,
// the real one when none is given.
interface CheckOptions {
  config: config.Configuration;
  harnesses: Record<string, unknown>;
  commonDir?: string;
  database?: Database;
  // gg doctor --probe: each used Harness's doctor adds its model probes; preflight runs the cheap checks alone.
  probe?: boolean;
}

// The checked configuration: every declared Flow, the configuration's errors (the settings' first, as #301 lists
// them, then each source's), the environment's (the State Database, then the Harnesses), the records whose Flow is
// gone or whose row cannot be read, the warnings, each misfit by its Flow's name, and the Settings when they hold no
// error. The records are read only when a caller asks: gg run reports each for its own Ticket (A2), so its preflight
// never opens the State Database. `passes` holds each Harness check that ran and passed, as `harness <name>: <check>:
// <message>`, which gg doctor prints and gg run does not (#494).
export interface CheckedConfiguration {
  flows: Map<string, DeclaredFlow>;
  configurationErrors: report.Problem[];
  environmentErrors: report.Problem[];
  recordProblems: () => report.Problem[];
  warnings: report.Problem[];
  misfits: Map<string, report.Problem>;
  passes: string[];
  // The Harnesses that failed preflight, each of whose Agents a fallback entry covers: run.unavailable for the Run
  // (ADR 0037 point 6).
  unavailable: string[];
  settings?: config.Settings;
}

// Harness preflight runs over every admitted Flow, since a resumed Execution runs the Flow its record pins, and leaves
// out a misfit, which gg run admits nowhere.
export async function check({
  config: configuration,
  harnesses,
  commonDir,
  database = stateDatabase,
  probe = false,
}: CheckOptions): Promise<CheckedConfiguration> {
  const parsed = settingsModule.parse(configuration);
  const declared = declaredFlows(configuration, harnesses);
  const admitted = [...declared.flows].filter(([name]) => !declared.misfits.has(name));
  const environment = report.newReport();
  if (commonDir !== undefined) stateDatabaseProblems(environment, commonDir);
  const readable = commonDir !== undefined && !environment.errors.length;
  // Declared Commands that hold no error are kept when another setting has one, so the Harnesses resolve their tools
  // with them (D5 of #422).
  const commands = parsed.settings?.commands ?? parsed.commands ?? {};
  for (const [, { declared }] of admitted) await harnessProblems(environment, declared, { harnesses, commands });
  const used = agentsByHarness(
    admitted.map(([, { declared }]) => declared),
    harnesses,
  );
  const passes: string[] = [];
  await doctorProblems(environment, used, { harnesses, probe, passes });
  return {
    flows: declared.flows,
    configurationErrors: [...(parsed.errors ?? []), ...declared.errors],
    environmentErrors: environment.errors,
    recordProblems: () =>
      readable ? recordProblems(commonDir, new Set(admitted.map(([name]) => name)), database) : [],
    warnings: [...declared.warnings, ...environment.warnings],
    misfits: declared.misfits,
    passes,
    unavailable: [],
    ...(parsed.settings && { settings: parsed.settings }),
  };
}

// The repository's GitHub owner/name, or the error both commands give when gh cannot say: gg run reads it once its
// preflight passes and before any other GitHub read, gg doctor beside the configuration (#372).
export async function readRepository(
  gh: github.Gh,
  path: string,
): Promise<{ repository: string | null; errors: report.Problem[] }> {
  const { repository, error } = await gh.repositoryName(path);
  if (repository !== null) return { repository, errors: [] };
  const found = report.newReport();
  const message = `cannot read the GitHub owner/name of ${path}: ${error}`;
  report.error(found, '', 'repository-unread', message, { path, reason: error });
  return { repository, errors: found.errors };
}
