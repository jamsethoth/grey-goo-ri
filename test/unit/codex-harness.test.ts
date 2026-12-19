import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as codex from '../../lib/harnesses/codex.ts';
import * as contract from '../../lib/harnesses/contract.ts';
import * as realClis from '../../lib/harnesses/real-clis.ts';
import type * as model from '../../lib/model.ts';
import * as codexPluginHome from '../support/codex-plugin-home.ts';
import * as codexServerListing from '../support/codex-server-listing.ts';

// The Codex Harness as a declaration (#481): its Capabilities, gg's Codex home, and the argv and environment of its
// launch profile, each as #479 recorded the CLI (test/fixtures/codex/, docs/research/codex-cli.md).

// A listing of stdio servers holding no token, as Codex 0.171.0 prints it.
const { serverList } = codexServerListing;
const {
  RUN_DIRECTORY,
  CWD,
  SESSION,
  SCHEMA,
  WRITER,
  READER,
  CONTEXT,
  recording,
  codexCli,
  codexHomeWith,
  callFor,
  launched,
  flagValue,
  overrides,
} = codexPluginHome;

// Every kind of launch, by a label naming it: each access, fresh and resumed, with and without a listed plugin and a
// listed MCP server.
async function everyLaunch(t: TestContext) {
  const home = codexHomeWith(t);
  const harness = codex.createCodex({ codexHome: home });
  const listings = await codex.list(codexCli({ mcp: serverList('playwright', 'node_repl') }), home);
  const launches: [string, codex.Launch][] = [];
  for (const access of ['read-only', 'workspace-write'])
    for (const resume of [null, SESSION])
      for (const plugins of [[], ['superpowers']])
        for (const mcp of [[], ['playwright']]) {
          const agent: model.Agent = { ...READER, access, plugins, mcp };
          const label = `${access} ${resume === null ? 'fresh' : 'resumed'} [${plugins.join()}] [${mcp.join()}]`;
          const tools = harness.resolveTools(agent, CONTEXT);
          launches.push([label, harness.launchArgs(callFor(agent, { access, resume }), tools, listings)]);
        }
  return { home, launches };
}

// The argv a recording ran: a model call's under its command, a command's at the top.
const recordedArgv = (name: string) => {
  const recorded = recording(name) as { command?: { argv: string[] }; argv?: string[] };
  return recorded.command?.argv ?? recorded.argv ?? [];
};

// The `-c` overrides of a recorded call that every launch passes: all but the model, the effort and the project, which
// differ by call (decision 1, D10 A).
const recordedProfile = (name: string) =>
  overrides(recordedArgv(name)).filter((override) => !/^(?:model|model_reasoning_effort|projects)=/.test(override));

// --- The declaration

// The hand-off hook's lines are quoted for the shell each starts in, which changes a budgeted call's argv (#730), as
// the launch guard's key does a guarded call's (#743).
test('the launch profile is codex-exec at version 5', () => {
  assert.deepEqual(codex.launchProfile, { name: 'codex-exec', version: 5 });
});

// A field not shown exact is unsupported, and hint only where something real reaches the call (Q15 A): skills reach
// Codex as text only (D10 A); config MCP servers run under their approval key (D17 A); plugins are switched by the
// plugins table (D11 A); both access intents hold under MXC; no recording shows network blocked or allowed; the
// context budget is enforced by the hand-off hook, its firing recorded (`hooks-on`), its hand-off a stand-in (#485).
test('Codex declares every Capability field, each intent as #479 showed it', () => {
  const declared = codex.capabilities as Record<string, unknown>;
  assert.deepEqual(
    contract.CAPABILITY_FIELDS.filter((field) => declared[field] === undefined),
    [],
  );
  assert.deepEqual(
    {
      skills: declared.skills,
      mcp: declared.mcp,
      plugins: declared.plugins,
      access: declared.access,
      network: declared.network,
      contextBudget: declared.contextBudget,
    },
    {
      skills: 'hint',
      mcp: 'exact',
      plugins: 'exact',
      access: 'exact',
      network: 'unsupported',
      contextBudget: 'exact',
    },
  );
});

// The stream reports reasoning tokens and each command and tool call, but no cost (F11); the schema is held by
// --output-schema; a Session resumes by id; and the call runs in Codex's sandbox, never Claude's Trusted-Command Mode.
test("Codex's other Capabilities are as its stream and sandbox showed them", () => {
  const { sandbox, structuredOutput, sessionResume, costReporting, reasoningTokenReporting, toolCallReporting } =
    codex.capabilities;
  assert.deepEqual(
    {
      sandbox,
      structuredOutput,
      resumes: sessionResume.supported,
      costReporting,
      reasoningTokenReporting,
      toolCallReporting,
    },
    {
      sandbox: process.platform === 'win32' ? 'codex-windows' : 'codex-posix',
      structuredOutput: true,
      resumes: true,
      costReporting: false,
      reasoningTokenReporting: true,
      toolCallReporting: true,
    },
  );
  assert.notEqual(codex.capabilities.confinement, 'trusted-commands');
});

// --- gg's Codex home (Q8 A)

test("the Codex home is codex under GG_HOME, never the user's own", () => {
  const home = join('home', 'person');
  assert.equal(
    codex.codexHome({ GG_HOME: join('elsewhere', 'gg'), CODEX_HOME: join(home, '.codex') }, home),
    join('elsewhere', 'gg', 'codex'),
  );
  assert.equal(codex.codexHome({ CODEX_HOME: join(home, '.codex') }, home), join(home, '.agents', 'gg', 'codex'));
});

test('the launch uses the Codex home the ADR records', async (t) => {
  const { home, launch } = await launched(t, READER);
  assert.equal(launch.env.CODEX_HOME, home);
  const cli = codexCli();
  await codex.list(cli, home);
  assert.deepEqual(
    cli.launches.map(({ env }) => env?.CODEX_HOME),
    [home, home],
  );
});

// --- The launch profile

test('a read-only Agent launches with the read-only sandbox', async (t) => {
  const { launch } = await launched(t, READER);
  assert.equal(flagValue(launch.argv, '-s'), 'read-only');
});

test('a workspace-write Agent launches with workspace-write and mxc', async (t) => {
  const { launch } = await launched(t, WRITER);
  assert.equal(flagValue(launch.argv, '-s'), 'workspace-write');
  assert.ok(overrides(launch.argv).includes('windows.sandbox="mxc"'), JSON.stringify(launch.argv));
});

// F1, F2: the user's auto-reviewer never runs, no hook runs until #485's budget hook asks for one (DoD 4 not built:
// #479 recorded no plugin hook under exec), and the response is the final message Codex writes to -o.
const EVERY_CALL =
  'every call sets approval_policy never, features.hooks explicitly, and reads the final message from -o';
test(EVERY_CALL, async (t) => {
  const { launches } = await everyLaunch(t);
  const wrong = launches.filter(([, { argv, lastMessage }]) => {
    const passed = overrides(argv);
    return (
      !passed.includes('approval_policy="never"') ||
      !passed.includes('features.hooks=false') ||
      argv.includes('--dangerously-bypass-hook-trust') ||
      flagValue(argv, '-o') !== lastMessage ||
      !lastMessage.startsWith(RUN_DIRECTORY)
    );
  });
  assert.equal(launches.length, 16);
  assert.deepEqual(
    wrong.map(([label, { argv }]) => `${label}: ${JSON.stringify(argv)}`),
    [],
  );
});

// The empty start #479 proved (finding 1, D10 A): every key the recorded calls ran under, allow_login_shell=false
// among them, read from the recordings, on every kind of launch, with the project never trusted (Q18 A).
test('every launch passes each key of the recorded profile, with the project untrusted', async (t) => {
  const profile = recordedProfile('login-shell-off');
  assert.ok(profile.includes('allow_login_shell=false') && profile.includes('skills.include_instructions=false'));
  const { launches } = await everyLaunch(t);
  const untrusted = `projects={${JSON.stringify(CWD)}={trust_level="untrusted"}}`;
  const missing = launches.flatMap(([label, { argv }]) =>
    [...profile, untrusted].filter((key) => !overrides(argv).includes(key)).map((key) => `${label}: ${key}`),
  );
  assert.deepEqual(missing, []);
});

test("a fresh read-only call launches with exactly the profile's argv", async (t) => {
  const { launch } = await launched(t, READER);
  const schemaPath = flagValue(launch.argv, '--output-schema') ?? '';
  assert.deepEqual(launch.argv, [
    'exec',
    ...['-s', 'read-only', '-C', CWD],
    ...['-c', 'model="gpt-6.1-sol"', '-c', 'model_reasoning_effort="high"'],
    ...['-c', 'approval_policy="never"', '-c', 'windows.sandbox="mxc"', '-c', 'mcp_oauth_credentials_store="keyring"'],
    ...['-c', `projects={${JSON.stringify(CWD)}={trust_level="untrusted"}}`],
    ...['-c', 'features.hooks=false', '-c', 'features.apps=false', '-c', 'features.tool_suggest=false'],
    ...['-c', 'check_for_update_on_startup=false', '-c', 'project_doc_max_bytes=0'],
    ...['-c', 'skills.include_instructions=false', '-c', 'allow_login_shell=false'],
    // A read-only call's commands are kept from the real CLIs by name (#743, ADR 0044).
    ...Object.entries(realClis.commandEnv({ agent: READER, access: 'read-only', runDirectory: RUN_DIRECTORY })).flatMap(
      ([name, value]) => ['-c', `shell_environment_policy.set.${name}=${JSON.stringify(value)}`],
    ),
    ...['--disable', 'plugins'],
    ...['--json', '--output-schema', schemaPath, '-o', launch.lastMessage, '-'],
  ]);
});

test('the model and effort are overrides, left out when the Agent sets none', async (t) => {
  const { launch } = await launched(t, { ...READER, model: null, effort: null });
  assert.deepEqual(
    overrides(launch.argv).filter((override) => /^model/.test(override)),
    [],
  );
  assert.ok(launch.argv.includes('--json'), JSON.stringify(launch.argv));
});

// Resume and fork take exec's -s and -C only before the subcommand, and a resumed turn runs in the invocation's cwd
// (codex-cli.md question 2), so every resume passes both, for each access.
test('a resume carries the sandbox the way the ADR records', async (t) => {
  for (const agent of [READER, WRITER]) {
    const { launch } = await launched(t, agent, { call: { resume: SESSION } });
    const resumeAt = launch.argv.indexOf('resume');
    assert.deepEqual(launch.argv.slice(0, resumeAt + 2), [
      'exec',
      ...['-s', String(agent.access), '-C', CWD],
      ...['resume', SESSION],
    ]);
  }
});

// Ported (feature-flow 89e1d67 lib/stages.mjs:2-6): Codex holds the strict schema gg sends, from a file.
test('the output schema goes to the file --output-schema names, as sent', async (t) => {
  const { launch } = await launched(t, READER);
  const path = flagValue(launch.argv, '--output-schema') ?? '';
  assert.ok(path.startsWith(RUN_DIRECTORY), `the schema file is in the Run directory: ${path}`);
  assert.deepEqual(JSON.parse(launch.files[path] ?? 'null'), SCHEMA);
});

// The Run's Tickets share its directory, so each call's final message has a file of its own.
test("two calls' final messages go to two files in the Run directory", async (t) => {
  const first = await launched(t, READER, { call: { marker: 'gg:e1:review:1:p:0:r1:1' } });
  const second = await launched(t, READER, { call: { marker: 'gg:e2:review:1:p:0:r1:1' } });
  assert.notEqual(first.launch.lastMessage, second.launch.lastMessage);
  assert.ok(first.launch.lastMessage.startsWith(RUN_DIRECTORY), first.launch.lastMessage);
});

// --- Repository instruction files (Q18 A, DoD 3)

// #479 planted each name of the discovery set alone in a repository, AGENTS.override.md among them, and recorded what
// reaches a call with and without project_doc_max_bytes=0; the profile passes it on every launch.
test('no repository instruction file reaches a call', async (t) => {
  const planted = readdirSync(new URL('../fixtures/codex/', import.meta.url))
    .map((file) => /^prompt-input-only-(.+)-max-bytes-0\.json$/.exec(file)?.[1])
    .filter((slug) => slug !== undefined)
    .sort();
  assert.deepEqual(planted, ['agents-md', 'agents-override-md', 'dot-agents-md', 'team_guide-md']);
  const reaching = planted.filter((slug) =>
    JSON.stringify(recording(`prompt-input-only-${slug}-max-bytes-0`)).includes('SENTINEL-'),
  );
  assert.deepEqual(reaching, []);
  // Without the key, the two names Codex loads by default reach the call: the recordings can show a leak.
  assert.ok(JSON.stringify(recording('prompt-input-only-agents-override-md')).includes('SENTINEL-AGENTSOVERRIDEMD'));
  assert.ok(JSON.stringify(recording('prompt-input-only-agents-md')).includes('SENTINEL-AGENTSMD'));
  assert.ok(recordedProfile('prompt-input-only-agents-md-max-bytes-0').includes('project_doc_max_bytes=0'));
  const { launches } = await everyLaunch(t);
  assert.deepEqual(
    launches.filter(([, { argv }]) => !overrides(argv).includes('project_doc_max_bytes=0')).map(([label]) => label),
    [],
  );
  assert.equal(launches.length, 16);
});

// --- A declared plugin the listing leaves out (#602)

// The recorded listing with superpowers left out, as #534's record 1 listed it, printed twice with what each wrote to
// stderr.
const SHORT = codexPluginHome.shortPluginList('superpowers');
const SHORT_TWICE = [
  { stdout: SHORT.stdout, stderr: 'the first listing wrote this' },
  { stdout: SHORT.stdout, stderr: 'the second listing wrote this' },
];
const LISTS_SUPERPOWERS: model.Agent = { ...READER, plugins: ['superpowers'] };

// A call gg sends for LISTS_SUPERPOWERS, run in `home`.
const sentFor = (home: string) => ({
  ...callFor(LISTS_SUPERPOWERS, { cwd: home, runDirectory: home }),
  persona: { bytes: 'PERSONA' },
  brief: 'BRIEF',
  previousUsage: null,
  tools: codex.resolveTools(LISTS_SUPERPOWERS),
  timeouts: {},
  env: {},
});

const noHooks = () => ({ started: () => undefined, signal: new AbortController().signal });

type Cli = ReturnType<typeof codexCli>;

// What a site reports of LISTS_SUPERPOWERS over `cli`, as its error's text.
type Site = (cli: Cli, home: string) => Promise<string>;

// Each member of the Codex Harness that matches an Agent's plugins against a listing: how a case reaches its error,
// whether it lists the plugins itself and so lists them again (Q3 B), and which listing's stderr its error carries;
// null for each member that never does.
const PLUGIN_SITES: Record<string, { reported: Site; relists: boolean; stderr: string } | null> = {
  validate: {
    reported: async (cli, home) =>
      (await codex.createCli(cli, { codexHome: home, skillsHome: home }).validate(LISTS_SUPERPOWERS)).errors.join('; '),
    relists: true,
    stderr: 'the second listing wrote this',
  },
  run: {
    reported: async (cli, home) => {
      const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
      return (await harness.run(sentFor(home), noHooks())).failure?.message ?? '';
    },
    relists: true,
    stderr: 'the second listing wrote this',
  },
  // Given its listing, it lists nothing itself.
  launchArgs: {
    reported: async (cli, home) => {
      const harness = codex.createCodex({ codexHome: home, skillsHome: home });
      const listings = await codex.list(cli, home);
      try {
        harness.launchArgs(callFor(LISTS_SUPERPOWERS), harness.resolveTools(LISTS_SUPERPOWERS, CONTEXT), listings);
        return '';
      } catch (err) {
        return (err as Error).message;
      }
    },
    relists: false,
    stderr: 'the first listing wrote this',
  },
  // It reads no listing.
  resolveTools: null,
  // Its probes' Agents list no plugin.
  doctor: null,
  // Not implemented until their slices.
  interactiveArgs: null,
  metrics: null,
};

// Q1 A, Q3 B: every site that reports a declared plugin not installed names the ids the listing held and what it
// printed on stderr, and each that lists the plugins itself lists them once more, alone, first and says so.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('every site reporting a declared plugin not installed names what the listing held, after listing it again alone', async (t) => {
  const homes = { codexHome: codexHomeWith(t), skillsHome: codexHomeWith(t) };
  const members = { ...codex.createCodex(homes), ...codex.createCli(codexCli(), homes) };
  assert.deepEqual(
    Object.entries(members)
      .filter(([, member]) => typeof member === 'function')
      .map(([member]) => member)
      .sort(),
    Object.keys(PLUGIN_SITES).sort(),
    'each member of the Harness is a site or says why not',
  );
  const broken: string[] = [];
  for (const [member, site] of Object.entries(PLUGIN_SITES)) {
    if (site === null) continue;
    const cli = codexCli({ pluginListings: SHORT_TWICE });
    const message = await site.reported(cli, codexHomeWith(t));
    const lacks = (what: string) => broken.push(`${member}: no ${what} in ${JSON.stringify(message)}`);
    if (!message.includes('plugin superpowers is not installed')) lacks('plugin superpowers is not installed');
    if (!message.includes('codex plugin list --json')) lacks('codex plugin list --json');
    for (const id of SHORT.ids) if (!message.includes(id)) lacks(id);
    if (!message.includes(site.stderr)) lacks(site.stderr);
    if (site.relists && !/\bagain\b/.test(message)) lacks('word that it listed again');
    const listed = codexPluginHome.commandsOf(cli.launches);
    const expected = site.relists ? ['plugin list', 'mcp list', 'plugin list'] : ['plugin list', 'mcp list'];
    if (listed.join() !== expected.join()) broken.push(`${member}: listed ${listed.join(', ')}`);
  }
  assert.deepEqual(broken, []);
});

// Q3 B: when the second listing holds the plugin, preflight passes and the call starts codex exec.
test('a declared plugin the second listing holds passes preflight and starts the call', async (t) => {
  const whole = [{ stdout: SHORT.stdout }, { stdout: codexPluginHome.RECORDED_PLUGINS }];
  const home = codexHomeWith(t);
  const validated = await codex
    .createCli(codexCli({ pluginListings: whole }), { codexHome: home, skillsHome: home })
    .validate(LISTS_SUPERPOWERS);
  const cli = codexCli({ pluginListings: whole });
  await codex.createCli(cli, { codexHome: home, skillsHome: home }).run(sentFor(home), noHooks());
  assert.deepEqual(
    { ok: validated.ok, errors: validated.errors, launched: cli.launches.map(({ args }) => args[0]) },
    { ok: true, errors: [], launched: ['plugin', 'mcp', 'plugin', 'exec'] },
  );
});

// --- A Visit's scratch directory (ADR 0039 point 6)

const SCRATCH = join('gg home', 'scratch', 'e1.review.1');

// Every kind of launch everyLaunch builds, each as three calls over one home and listing: one that leaves `scratch`
// out, one with it null, and one with a scratch directory.
async function everyScratchLaunch(t: TestContext) {
  const home = codexHomeWith(t);
  const harness = codex.createCodex({ codexHome: home });
  const listings = await codex.list(codexCli({ mcp: serverList('playwright', 'node_repl') }), home);
  const sites = [];
  for (const access of ['read-only', 'workspace-write'])
    for (const resume of [null, SESSION])
      for (const plugins of [[], ['superpowers']])
        for (const mcp of [[], ['playwright']]) {
          const agent: model.Agent = { ...READER, access, plugins, mcp };
          const tools = harness.resolveTools(agent, CONTEXT);
          const launch = (call: Partial<codex.CodexCall>) =>
            harness.launchArgs(callFor(agent, { access, resume, ...call }), tools, listings);
          const label = `${access} ${resume === null ? 'fresh' : 'resumed'} [${plugins.join()}] [${mcp.join()}]`;
          sites.push({
            label,
            access,
            without: launch({}),
            unset: launch({ scratch: null }),
            granted: launch({ scratch: SCRATCH }),
          });
        }
  return sites;
}

// The permission profile default_permissions selects, and the -c overrides that define it.
function permissionProfile(argv: string[]) {
  const passed = overrides(argv);
  const selected = passed.flatMap((override) => /^default_permissions=(".*")$/.exec(override)?.[1] ?? []);
  const name = selected.length === 1 ? (JSON.parse(selected[0]!) as string) : null;
  const defined = passed.filter(
    (override) => override.startsWith('permissions') && name !== null && override.includes(name),
  );
  return { selected: selected.length, defined };
}

// Codex uses a permission profile only when no --sandbox is passed (its permissions docs, read 2026-12-05), so a
// read-only scratch call drops -s; a workspace-write one keeps it and adds the directory as a writable root.
test('every launch with a scratch directory grants it, and a null one leaves the launch as it was', async (t) => {
  const wrong = (await everyScratchLaunch(t)).flatMap(({ label, access, without, unset, granted }) => {
    const { argv } = granted;
    const grants =
      access === 'read-only'
        ? !argv.includes('-s') && permissionProfile(argv).selected === 1
        : flagValue(argv, '-s') === 'workspace-write' && flagValue(argv, '--add-dir') === SCRATCH;
    return [
      ...(isDeepStrictEqual(unset, without) ? [] : [`${label}: a null scratch changed the launch`]),
      ...(grants ? [] : [`${label}: no grant of the scratch`]),
    ];
  });
  assert.deepEqual(wrong, []);
});

test('a read-only call with a scratch directory runs under a profile: worktree read, scratch write', async (t) => {
  const { launch } = await launched(t, READER, { call: { scratch: SCRATCH } });
  const { selected, defined } = permissionProfile(launch.argv);
  assert.deepEqual(
    {
      sandboxFlag: launch.argv.includes('-s') || launch.argv.includes('--sandbox'),
      cwd: flagValue(launch.argv, '-C'),
      selected,
      worktreeRead: defined.some((override) => override.includes(`${JSON.stringify(CWD)}="read"`)),
      scratchWrite: defined.some((override) => override.includes(`${JSON.stringify(SCRATCH)}="write"`)),
    },
    { sandboxFlag: false, cwd: CWD, selected: 1, worktreeRead: true, scratchWrite: true },
  );
});

// Resume and fork take exec's flags only before the subcommand (ADR 0031 point 3), --add-dir among them.
test('a workspace-write call with a scratch directory adds it as a writable root, before a resume', async (t) => {
  const found = [];
  for (const resume of [null, SESSION]) {
    const { launch } = await launched(t, WRITER, { call: { scratch: SCRATCH, resume } });
    const { argv } = launch;
    found.push({
      sandbox: flagValue(argv, '-s'),
      addDir: flagValue(argv, '--add-dir'),
      beforeResume:
        resume === null || (argv.includes('--add-dir') && argv.indexOf('--add-dir') < argv.indexOf('resume')),
    });
  }
  const expected = { sandbox: 'workspace-write', addDir: SCRATCH, beforeResume: true };
  assert.deepEqual(found, [expected, expected]);
});
