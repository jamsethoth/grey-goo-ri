import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import * as commandCleanup from '../command-cleanup.ts';
import type * as events from '../events.ts';
import type * as exec from '../exec.ts';
import type * as model from '../model.ts';
import type * as runContext from '../run-context.ts';
import * as claudeDoctor from './claude-doctor.ts';
import * as claudeHandoffHook from './claude-handoff-hook.ts';
import * as claudePlugins from './claude-plugins.ts';
import * as claudeStream from './claude-stream.ts';
import * as cliCall from './cli-call.ts';
import * as contract from './contract.ts';
import * as realClis from './real-clis.ts';

// The paths that configure Claude Code, which gg protects from every agent (request 3.2).
export const protectedPaths: string[] = ['.claude/', '.mcp.json', 'CLAUDE.md'];

export const name = 'claude';

// The launch profile the Config Hash pins: its name and version (request 3.2, decision 8 of #424). A change to the
// argv, environment or settings file launchArgs builds bumps the version.
export const launchProfile = { name: 'claude-headless', version: 8 };

// Decision 1 of #424, with the reporting the recordings showed (#425). No profile turns Claude's sandbox on, so every
// platform runs in Trusted-Command Mode (ADR 0025).
export const capabilities = {
  skills: 'hint',
  mcp: 'unsupported',
  plugins: 'exact',
  access: 'exact',
  network: 'exact',
  contextBudget: 'exact',
  interactive: false,
  backgroundSessions: false,
  sessionResume: { supported: true, preconditions: [] as string[] },
  structuredOutput: true,
  sandbox: 'none',
  confinement: 'trusted-commands',
  peakContextReporting: true,
  costReporting: true,
  turnCountReporting: true,
  toolCallReporting: true,
  reasoningTokenReporting: false,
  backgroundWork: 'none',
};

// What resolveTools gives a Claude Agent: the tools Claude offers it (`--tools`), the permission rules gg's settings
// file holds, each listed plugin's directory, and the Agent fields Claude only hints.
export type ClaudeTools = {
  tools: string[];
  allow: string[];
  deny: string[];
  pluginDirectories: string[];
  hinted: string[];
};

// What launchArgs reads of the call gg sends (docs/interfaces/harness.md, SentCall).
export interface ClaudeCall {
  agent: model.Agent;
  persona: { name: string; bytes: string; hash: string };
  schema: object;
  resume: string | null;
  runDirectory: string;
  access: string;
  network?: boolean;
  // The Visit's scratch directory, the one place a read-only Agent may write, or null (ADR 0039).
  scratch?: string | null;
  // Resume a copy of the Session, leaving the Session itself as it was (gg ask-session, #430 Q1 A).
  fork?: boolean;
}

// A launch: the argv after the executable, the environment gg adds, and the files it names, by path, which the
// Harness writes before it spawns.
export interface Launch {
  argv: string[];
  env: Record<string, string>;
  files: Record<string, string>;
}

export interface Validated extends runContext.Validated {
  hinted: string[];
}

// The Agent fields the Capability matrix rules on by being listed.
const LISTED_FIELDS = ['skills', 'mcp', 'plugins', 'contextBudget'] as const;

// A field counts as listed unless it is absent or an empty list.
const listed = (value: unknown) => value !== undefined && !(Array.isArray(value) && !value.length);

const hintedOf = (agent: Record<string, unknown>) =>
  LISTED_FIELDS.filter((field) => capabilities[field] === 'hint' && listed(agent[field]));

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

// An Agent Claude cannot run as asked fails, never runs degraded (request 3.1).
export function validate(agent: unknown): Validated {
  const fields = (agent ?? {}) as Record<string, unknown>;
  // A listed field Claude declares unsupported is the validator's error, from the matrix (#429).
  const errors: string[] = [];
  if (fields.plugins !== undefined && !isStrings(fields.plugins)) errors.push('plugins must be a list of plugin names');
  const budget = fields.contextBudget;
  if (budget !== undefined && !(Number.isInteger(budget) && (budget as number) > 0))
    errors.push('contextBudget must be a positive integer of tokens');
  // Claude declares mcp unsupported, so it runs no listed MCP server to refuse (#517).
  return { ok: !errors.length, errors, refusedServers: [], hinted: hintedOf(fields) };
}

// One table of command rules, emitted for the shell of the platform (G5 C). Claude's built-in read-only set joins
// them on either shell: the recording showed it allows read-only PowerShell commands itself (#425 Q5 A, ADR 0025).
const READ_ONLY_GIT = ['git diff:*', 'git log:*', 'git show:*', 'git status:*'];
const DENIED_COMMANDS = ['git add:*', 'git commit:*', 'git push:*', 'gh:*'];
const WEB_TOOLS = ['WebFetch', 'WebSearch'];

const shellOf = (platform: NodeJS.Platform) => (platform === 'win32' ? 'PowerShell' : 'Bash');

function resolveToolsIn(configDirectory: string, agent: unknown, context: runContext.ToolsContext): ClaudeTools {
  const fields = (agent ?? {}) as Record<string, unknown>;
  const shell = shellOf(context.platform);
  const writes = fields.access === 'workspace-write';
  const network = fields.network === true;
  const commands = Object.values(context.commands).flatMap((line) => [line, `${line}:*`]);
  const rule = (command: string) => `${shell}(${command})`;
  const plugins = isStrings(fields.plugins) ? fields.plugins : [];
  const failures: string[] = [];
  const pluginDirectories = plugins.flatMap((plugin) => {
    try {
      return [claudePlugins.pluginDirectory(plugin, configDirectory)];
    } catch (err) {
      failures.push((err as Error).message);
      return [];
    }
  });
  // Every plugin that fails, in one error: preflight shows one line a Vertex (request section 4).
  if (failures.length) throw new Error(failures.join('; '));
  return {
    tools: [shell, 'Read', 'Grep', 'Glob', ...(writes ? ['Edit', 'Write'] : []), ...(network ? WEB_TOOLS : [])],
    // No one answers a prompt, so a search or most page reads need a rule; a bare tool name allows any page (#771).
    allow: [...[...commands, ...READ_ONLY_GIT].map(rule), ...(network ? WEB_TOOLS : [])],
    deny: [...DENIED_COMMANDS.map(rule), ...(network ? [] : WEB_TOOLS)],
    pluginDirectories,
    hinted: hintedOf(fields),
  };
}

// Files under the Run directory, which the Run's parallel Tickets share, are named by their content's hash.
const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

// The margin above contextBudget at which Claude compacts, a backstop behind gg's own hand-off (#430).
const AUTOCOMPACT_PERCENT = 125;
// The window --autocompact accepts, in tokens (Claude Code docs, model-config, read 2026-11-18); a budget above 800,000
// compacts less than 25% past it, at the 1,000,000 cap, and a budget above 1,000,000 compacts before gg's hand-off.
const AUTOCOMPACT_RANGE = { least: 100_000, most: 1_000_000 };
const autocompactAt = (budget: number) =>
  Math.min(AUTOCOMPACT_RANGE.most, Math.max(AUTOCOMPACT_RANGE.least, Math.ceil((budget * AUTOCOMPACT_PERCENT) / 100)));

// A directory as an absolute rule path over everything under it: Claude matches it in POSIX form after `//`, a Windows
// drive as its lowercase letter (Claude Code's permissions docs, read 2026-12-05).
function rulePathOf(directory: string) {
  const posix = directory.replaceAll('\\', '/');
  const drive = /^([A-Za-z]):\//.exec(posix)?.[1];
  return `/${drive === undefined ? posix : `/${drive.toLowerCase()}${posix.slice(2)}`}/**`;
}

// What the call's access, which a Vertex may cap below its Agent's, adds to the Agent's tools and rules. A writer's
// acceptEdits covers a directory --add-dir adds. It deletes with rm and Remove-Item and copies with cp, but asks before
// every rename (mv since Claude 2.1.340) and every PowerShell copy, so a rule allows each and Claude checks its paths
// (#724, ADR 0025 points 6 and 7). A read-only Agent may edit and write in its scratch directory alone; manual mode
// with no prompt refuses the rest (ADR 0039 point 6).
const WRITER_RULES = {
  Bash: ['Bash(mv:*)'],
  PowerShell: ['PowerShell(Move-Item:*)', 'PowerShell(Rename-Item:*)', 'PowerShell(Copy-Item:*)'],
};

function accessGrant(call: ClaudeCall, tools: ClaudeTools) {
  const rules = WRITER_RULES[tools.tools.includes('Bash') ? 'Bash' : 'PowerShell'];
  if (call.access === 'workspace-write') return { offered: tools.tools, allow: [...tools.allow, ...rules] };
  if (call.scratch == null) return { offered: tools.tools, allow: tools.allow };
  const rule = rulePathOf(call.scratch);
  return { offered: [...tools.tools, 'Edit', 'Write'], allow: [...tools.allow, `Edit(${rule})`, `Write(${rule})`] };
}

// The argv and environment of the launch profile (request 3.2, bullets 1-3), and the files they name.
export function launchArgs(call: ClaudeCall, tools: ClaudeTools): Launch {
  const readOnly = call.access !== 'workspace-write';
  const { model: modelName, effort, contextBudget } = call.agent;
  const { offered, allow } = accessGrant(call, tools);
  // Past its budget an Agent is asked to hand off (#430); its hook keeps each Session's last ask in the Run directory.
  const hooks =
    typeof contextBudget === 'number' &&
    claudeHandoffHook.settings(contextBudget, join(call.runDirectory, 'handoff-hook'));
  const settings = JSON.stringify({
    permissions: { allow, deny: tools.deny, blockWritesOutsideWorkingDirectories: true },
    ...(hooks && { hooks }),
  });
  const settingsPath = join(call.runDirectory, `claude-settings-${sha256(settings)}.json`);
  const personaPath = join(call.runDirectory, `persona-${call.persona.hash}.md`);
  const argv = [
    '-p',
    ...['--setting-sources', '', '--strict-mcp-config', '--settings', settingsPath],
    ...(call.scratch == null ? [] : ['--add-dir', call.scratch]),
    ...tools.pluginDirectories.flatMap((directory) => ['--plugin-dir', directory]),
    ...(readOnly ? ['--restricted', '--disallowedTools', 'mcp__*'] : []),
    ...['--permission-mode', readOnly ? 'manual' : 'acceptEdits', '--permission-prompts', 'none'],
    ...['--system-prompt-snapshot', 'off', '--append-system-prompt-file', personaPath],
    ...['--output-format', 'stream-json', '--verbose', '--json-schema', JSON.stringify(call.schema)],
    ...(modelName == null ? [] : ['--model', modelName]),
    ...(effort == null ? [] : ['--effort', effort]),
    ...['--tools', offered.join(',')],
    ...(typeof contextBudget === 'number' ? ['--autocompact', String(autocompactAt(contextBudget))] : []),
    ...(call.resume === null ? [] : ['--resume', call.resume, ...(call.fork === true ? ['--fork-session'] : [])]),
  ];
  const env: Record<string, string> = {
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    ...(tools.tools.includes('PowerShell') && { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }),
    // Claude sets no environment for its commands alone, so the CLI's own carries the launch guard (ADR 0044).
    ...realClis.commandEnv(call),
  };
  return { argv, env, files: { [settingsPath]: settings, [personaPath]: call.persona.bytes } };
}

// The Claude Harness over one Claude configuration directory, where its installed plugins are listed.
export function createClaude({ configDirectory }: { configDirectory: string }) {
  return {
    name,
    protectedPaths,
    launchProfile,
    capabilities,
    validate,
    resolveTools: (agent: unknown, context: runContext.ToolsContext) => resolveToolsIn(configDirectory, agent, context),
    launchArgs,
  };
}

// Claude Code's own configuration directory, as the CLI finds it.
const CONFIG_DIRECTORY = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');

export const { resolveTools } = createClaude({ configDirectory: CONFIG_DIRECTORY });

// The members that start the CLI: run, and the three later slices fill (interactiveArgs, metrics, doctor).
export interface ClaudeCli {
  run: runContext.Harness['run'];
  interactiveArgs(agent: unknown, opening: string, options?: unknown): string[];
  metrics(session: string): events.Usage | null;
  doctor(options: runContext.DoctorOptions): Promise<runContext.DoctorReport>;
}

// What run reads of the call beyond launchArgs's (docs/interfaces/harness.md, SentCall).
interface RunCall extends ClaudeCall {
  brief: string;
  cwd: string;
  previousUsage: events.Usage | null;
  tools: ClaudeTools;
  timeouts: { stallMs?: number; wallMs?: number };
  env: Record<string, string>;
}

// The limits a call runs under when its Agent sets none (decision 3 of #425, G4 A).
const DEFAULT_TIMEOUTS = { stallMs: 900_000, wallMs: 7_200_000 };

// Where Claude Code writes a Session's transcript: projects/<cwd, each character not a letter or digit as "-">/<id>.
const transcriptPathOf = (configDirectory: string, cwd: string, sessionId: string | null) =>
  sessionId === null
    ? null
    : join(configDirectory, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);

// The repository's own Claude configuration as the call found it: each file of .claude by its path and its hash.
function repositoryDigestOf(cwd: string): string | null {
  const directory = join(cwd, '.claude');
  if (!existsSync(directory)) return null;
  const listed = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => `${relative(directory, file).split(sep).join('/')}\0${sha256(readFileSync(file))}`);
  return sha256(listed.sort().join('\n'));
}

// A call's Usage (request 3.7): the result's tokens and cost are the Session's running total, the stream's counts this
// call's own, which a resumed call adds to the earlier total. Claude gives the tokens, cost and turns only in its
// closing result line, which always has a subtype, so a stream stopped before it reports them null, with no cost basis
// (#487); a count that line leaves out is null too, never the earlier total (#549 Q1 A).
function usageOf(stream: claudeStream.ClaudeStream, previous: events.Usage | null) {
  const earlier = (field: contract.CountField) => previous?.[field] ?? 0;
  const resultLine = stream.finalEventSubtype !== null;
  const peaks = [previous?.peakContextTokens, stream.peakContextTokens].filter((peak) => typeof peak === 'number');
  const cumulative = contract.usageOf((field) => {
    if (field === 'reasoningTokens') return null;
    if (field === 'peakContextTokens') return peaks.length ? Math.max(...peaks) : null;
    if (field === 'toolCalls' || field === 'compactions') return earlier(field) + stream[field];
    if (!resultLine) return null;
    if (field === 'turns') return stream.turns === null ? null : earlier(field) + stream.turns;
    // A result that names no model, as an authentication failure's, leaves the Session's total where it was.
    return stream.totals ? stream.totals[field] : earlier(field);
  });
  const delta = contract.usageDelta(cumulative, previous, stream.peakContextTokens);
  const costBasis = resultLine && cumulative.costUsd !== null ? ('reported' as const) : null;
  return { cumulative: { ...cumulative, costBasis }, delta: { ...delta, costBasis } };
}

type RunResult = Awaited<ReturnType<runContext.Harness['run']>>;

// A call that ended, or could not start, with what its stream says.
function resultOf({ status, stream, failure, ended }: cliCall.CliCallEnded<claudeStream.ClaudeStream>, call: RunCall) {
  const usage = usageOf(stream, call.previousUsage);
  if (ended === null) {
    const result = { status, sessionId: null, transcriptPath: null, usage, cleanup: commandCleanup.NO_COMMAND };
    return { response: null, result, failure };
  }
  return {
    response: stream.response,
    result: {
      status,
      sessionId: stream.sessionId,
      transcriptPath: null,
      usage,
      exitCode: ended.code,
      exitSignal: ended.signal,
      finalEventSubtype: stream.finalEventSubtype,
      sessionInit: stream.sessionInit,
      permissionDenials: stream.permissionDenials,
      commandsRun: stream.commandsRun,
      cleanup: ended.cleanup,
      agentCliVersion: stream.cliVersion,
      effectiveModel: stream.model,
    },
    failure,
  };
}

// One Attempt: the files the launch names written into the Run directory and kept, the brief on stdin, and the stream
// read once the launch ends. The stall clock re-arms from the transcript's last write, so a tool that runs silent while
// the transcript grows keeps the call alive (decision 3).
async function runIn(
  runner: Pick<exec.Exec, 'launch'>,
  configDirectory: string,
  call: RunCall,
  hooks: runContext.HarnessHooks,
): Promise<RunResult> {
  const launched = launchArgs(call, call.tools);
  for (const [path, text] of Object.entries(launched.files)) writeFileSync(path, text);
  realClis.placeStandIns(call);
  const repositoryDigest = repositoryDigestOf(call.cwd);
  const transcriptPath = (stream: claudeStream.ClaudeStream) =>
    transcriptPathOf(configDirectory, call.cwd, stream.sessionId);
  const lastWrite = (lines: string[]) => {
    const path = transcriptPath(claudeStream.read(lines));
    return path !== null && existsSync(path) ? statSync(path).mtimeMs : null;
  };
  const ended = await cliCall.run(runner, hooks, {
    launch: {
      command: realClis.located('claude', { cwd: call.cwd }),
      args: launched.argv,
      cwd: call.cwd,
      env: { ...launched.env, ...call.env },
      input: call.brief,
      stallMs: call.timeouts.stallMs ?? DEFAULT_TIMEOUTS.stallMs,
      wallMs: call.timeouts.wallMs ?? DEFAULT_TIMEOUTS.wallMs,
    },
    read: claudeStream.read,
    lastActivity: lastWrite,
  });
  const { response, result, failure } = resultOf(ended, call);
  return { response, result: { ...result, transcriptPath: transcriptPath(ended.stream), repositoryDigest }, failure };
}

const notImplemented = (): never => {
  throw new Error('not implemented');
};

// A gg doctor --probe call, its files in its runDirectory, as an Attempt of its Agent would launch, with the hook
// events in its stream, which show whether the hand-off hook ran (#430 Q5 A).
const probeLaunch =
  (configDirectory: string): claudeDoctor.ProfileLaunch =>
  (call) => {
    const tools = resolveToolsIn(configDirectory, call.agent, { commands: {}, platform: process.platform });
    const launched = launchArgs(call, tools);
    return { ...launched, argv: [...launched.argv, '--include-hook-events'] };
  };

// The members that start the CLI, over the runner's launch, where configDirectory holds the CLI's transcripts.
// interactiveArgs and metrics come with slice 7 and gg stats (owner, #425 Q4 A).
export const createCli = (
  runner: Pick<exec.Exec, 'launch' | 'childInJob'>,
  { configDirectory = CONFIG_DIRECTORY }: { configDirectory?: string } = {},
): ClaudeCli => ({
  run: (call, hooks) => runIn(runner, configDirectory, call as unknown as RunCall, hooks),
  interactiveArgs: notImplemented,
  metrics: notImplemented,
  doctor: (options) =>
    claudeDoctor.doctor(runner, options, {
      profile: probeLaunch(configDirectory),
      rewrites: (plugin) =>
        claudePlugins.rewrites(claudePlugins.pluginDirectory(plugin, configDirectory), shellOf(process.platform)),
    }),
});
