import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as cliDoctor from '../../lib/harnesses/cli-doctor.ts';
import * as codex from '../../lib/harnesses/codex.ts';
import type * as model from '../../lib/model.ts';
import type * as runContext from '../../lib/run-context.ts';
import * as cliReplay from '../support/cli-replay.ts';
import * as codexPluginHome from '../support/codex-plugin-home.ts';
import * as codexServerListing from '../support/codex-server-listing.ts';
import * as recordedCodexCli from '../support/recorded-codex-cli.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const { WRITER, READER, RECORDED_PLUGINS, SESSION, pluginList, codexCli, commandsOf, codexHomeWith } = codexPluginHome;

const START = new URL('../fixtures/codex/start.jsonl', import.meta.url);

// A call gg sends for `agent`, run in `home`, changed by `call`.
const sentFor = (agent: model.Agent, home: string, call: Partial<codex.CodexCall> = {}) => ({
  ...codexPluginHome.callFor(agent, { cwd: home, runDirectory: home, ...call }),
  persona: { bytes: 'PERSONA' },
  brief: 'BRIEF',
  previousUsage: null,
  tools: codex.resolveTools(agent),
  timeouts: {},
  env: {},
});

const noHooks = () => ({ started: () => undefined, signal: new AbortController().signal });

const LISTS_SUPERPOWERS: model.Agent = { ...READER, plugins: ['superpowers'] };

// The Codex Harness's listings of gg's Codex home (#481 Q2 A).

// The plugin listing reads OpenAI's catalog and once took 87 s, so neither listing runs under the cheap limit (F16).
test('each listing runs under the probe wall limit, not the cheap one', async () => {
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: args[0] === 'plugin' ? '{"installed":[]}' : '[]',
    exitCode: 0,
  }));
  await codex.list(cli, 'codex-home');
  assert.deepEqual(
    cli.launches.map(({ wallMs }) => wallMs),
    [cliDoctor.PROBE_WALL_MS, cliDoctor.PROBE_WALL_MS],
  );
});

// A cancel of the call stops its listings at once, not after their wall limit (F15).
test("each listing runs under the call's cancel signal", async () => {
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: args[0] === 'plugin' ? '{"installed":[]}' : '[]',
    exitCode: 0,
  }));
  const { signal } = new AbortController();
  await codex.list(cli, 'codex-home', signal);
  assert.deepEqual(
    cli.launches.map((launch) => launch.signal === signal),
    [true, true],
  );
});

// A plugin's servers stay out of the server listing, as feature-flow listed them (#481 D9 B).
test('the plugin listing runs as is and the server listing with the plugins feature off', async () => {
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: args[0] === 'plugin' ? '{"installed":[]}' : '[]',
    exitCode: 0,
  }));
  await codex.list(cli, 'codex-home');
  assert.deepEqual(cli.launches.map(({ args }) => args).sort(), [
    ['mcp', 'list', '--json', '-c', 'features.plugins=false'],
    ['plugin', 'list', '--json'],
  ]);
});

// A call of an Agent that lists a plugin lists both afresh before it spawns, so a plugin gone since preflight fails
// that call (ADR 0031 point 7, D3 A).
test("a plugin Agent's call lists both before it starts codex exec, and the later slices' members throw", async (t) => {
  const home = codexHomeWith(t);
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: { plugin: RECORDED_PLUGINS, mcp: '[]' }[args[0] ?? ''] ?? readFileSync(START, 'utf8'),
    exitCode: 0,
  }));
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  const hooks = noHooks();
  await harness.run(sentFor(LISTS_SUPERPOWERS, home), hooks);
  assert.deepEqual(
    cli.launches.map(({ args }) => args[0]),
    ['plugin', 'mcp', 'exec'],
  );
  assert.deepEqual(
    cli.launches.slice(0, 2).map((launch) => launch.signal === hooks.signal),
    [true, true],
  );
  assert.throws(() => harness.interactiveArgs({}, 'opening'), { message: 'not implemented' });
  assert.throws(() => harness.metrics('thread-0'), { message: 'not implemented' });
});

// --- The MCP servers validate refuses (#517)

// A token in a listed server's definition, which no refusal may carry.
const SENTINEL = 'gg-sentinel-7f3a9c2e-token';
const { serverList, stdioServer, httpServer } = codexServerListing;

// The keys of a transport that hold no token, a value or a variable's name: what starts the server, where it runs, and
// the headers helper, a command Codex prints as "<redacted>" (#517 Q4 A).
const NO_TOKEN_KEYS = ['type', 'command', 'args', 'cwd', 'url', 'http_headers_helper'];

// Every key of Codex 0.171.0's listing that can hold a token, read from both transports' listings.
const tokenKeys = () =>
  [stdioServer('stdio'), httpServer('http')]
    .flatMap(({ transport }) => Object.keys(transport))
    .filter((key) => !NO_TOKEN_KEYS.includes(key));

// A server per token key: a literal (env, http_headers) or a variable forwarded from gg's environment (env_vars,
// bearer_token_env_var, env_http_headers), and the keys its refusal names.
const HOLDING = [
  {
    key: 'env',
    server: stdioServer('literal-env', { env: { GITHUB_TOKEN: SENTINEL } }),
    refused: ['env.GITHUB_TOKEN'],
  },
  {
    key: 'env_vars',
    server: stdioServer('forwards-env', { env_vars: ['GG_CASE_TOKEN', { name: 'GG_CASE_REMOTE', source: 'remote' }] }),
    refused: ['env_vars.GG_CASE_TOKEN', 'env_vars.GG_CASE_REMOTE'],
  },
  {
    key: 'http_headers',
    server: httpServer('literal-header', { http_headers: { Authorization: `Bearer ${SENTINEL}` } }),
    refused: ['http_headers.Authorization'],
  },
  {
    key: 'bearer_token_env_var',
    server: httpServer('forwards-bearer', { bearer_token_env_var: 'GG_CASE_TOKEN' }),
    refused: ['bearer_token_env_var'],
  },
  {
    key: 'env_http_headers',
    server: httpServer('forwards-header', { env_http_headers: { 'X-Api-Key': 'GG_CASE_TOKEN' } }),
    refused: ['env_http_headers.X-Api-Key'],
  },
];

// Servers that hold no token: a launcher command that resolves its own, a headers helper, and Codex's own login.
const CLEAN = [
  stdioServer('launcher'),
  httpServer('helper', { http_headers_helper: '<redacted>' }),
  httpServer('oauth'),
];

// What Codex's validate gives an Agent listing `listed` over a server listing of `servers`.
async function validated(t: TestContext, servers: Record<string, unknown>[], listed: string[]) {
  const home = tempDirectory.tempDirectory(t, 'gg-codex-mcp-');
  const cli = recordedCodexCli.recordedCodexCli({ servers });
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  const agent = { harness: 'codex', persona: 'reviewer.md', model: null, effort: null, mcp: listed };
  return (await harness.validate(agent)) as Partial<runContext.Validated>;
}

const namesOf = (servers: { name: string }[]) => servers.map(({ name }) => name);

// gg holds no MCP token (#517 Q4 A): each key that keeps one is refused, by server and key, never its value.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('validate refuses each listed server whose definition holds a literal or forwards a variable, by server and key', async (t) => {
  assert.deepEqual(HOLDING.map(({ key }) => key).sort(), tokenKeys().sort(), 'a case per token key');
  const servers = [...HOLDING.map(({ server }) => server), ...CLEAN];
  const given = await validated(t, servers, namesOf(servers));
  assert.deepEqual(
    {
      ok: given.ok,
      errors: given.errors,
      refused: given.refusedServers?.map(({ server, key }) => `${server} ${key}`).sort(),
    },
    {
      ok: false,
      errors: [],
      refused: HOLDING.flatMap(({ server, refused }) => refused.map((key) => `${server.name} ${key}`)).sort(),
    },
  );
  assert.ok(!JSON.stringify(given).includes(SENTINEL), JSON.stringify(given));
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a listed server holding no token is accepted: a launcher command, a headers helper or Codex's own login", async (t) => {
  const given = await validated(t, CLEAN, namesOf(CLEAN));
  assert.deepEqual(
    { ok: given.ok, errors: given.errors, refusedServers: given.refusedServers },
    { ok: true, errors: [], refusedServers: [] },
  );
});

// A listing in another shape could hide a token, so a listed server lacking a token key of 0.171.0's shape, or on a
// transport it does not print, is refused as an unexpected listing that names the server and the key (#517 Q3 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a listed server whose listing lacks a token key, or names another transport, is refused naming server and key', async (t) => {
  const lacking = tokenKeys().map((key, index) => {
    // Named apart from its key, so only the error can name the key.
    const name = `unexpected-${index}`;
    const candidates = [stdioServer(name, { env: { GITHUB_TOKEN: SENTINEL } }), httpServer(name)];
    const server = candidates.find(({ transport }) => key in transport)!;
    const transport: Record<string, unknown> = { ...server.transport };
    delete transport[key];
    return { server: { ...server, transport }, key };
  });
  const elsewhere = { ...httpServer('other-transport'), transport: { type: 'sse', url: 'https://other.example.test' } };
  const cases = [...lacking, { server: elsewhere, key: 'transport' }];
  const given = await validated(
    t,
    cases.map(({ server }) => server),
    namesOf(cases.map(({ server }) => server)),
  );
  assert.equal(given.ok, false);
  const errors = given.errors ?? [];
  // A whole word, so `env` is not found inside `env_vars`.
  const word = (text: string) => new RegExp(`(?<![\\w-])${text}(?![\\w-])`);
  const unnamed = cases.filter(
    ({ server, key }) => !errors.some((error) => word(server.name).test(error) && word(key).test(error)),
  );
  assert.deepEqual(namesOf(unnamed.map(({ server }) => server)), [], errors.join('\n'));
  assert.ok(!JSON.stringify(given).includes(SENTINEL), JSON.stringify(given));
});

// The listing holds every configured server, but an Agent runs only those it lists (D17 A).
test('a server the Agent does not list refuses nothing, whatever its listing holds', async (t) => {
  const unlisted = { ...stdioServer('unlisted'), transport: { type: 'sse', env: { GITHUB_TOKEN: SENTINEL } } };
  const given = await validated(t, [unlisted, stdioServer('launcher')], ['launcher']);
  assert.deepEqual(
    { ok: given.ok, errors: given.errors, refusedServers: given.refusedServers },
    { ok: true, errors: [], refusedServers: [] },
  );
});

// A call's launch lists afresh (ADR 0031 point 7), so a token added to a server since preflight fails that call before
// it spawns, naming server and key, never the token (#517, decide level).
test('a server holding a token since preflight fails the call before spawn, naming server and key', async (t) => {
  const home = tempDirectory.tempDirectory(t, 'gg-codex-mcp-');
  const state: recordedCodexCli.CodexState = { servers: [stdioServer('github')] };
  const cli = recordedCodexCli.recordedCodexCli(state);
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  const agent = { harness: 'codex', persona: 'reviewer.md', model: null, effort: null, mcp: ['github'] };
  assert.equal((await harness.validate(agent)).ok, true);
  state.servers = [stdioServer('github', { env: { GITHUB_TOKEN: SENTINEL } })];
  const call = { marker: 'marker-1', agent, schema: {}, cwd: '.', resume: null, runDirectory: home };
  const sent = { ...call, access: 'read-only', persona: { bytes: 'PERSONA' }, brief: 'BRIEF', previousUsage: null };
  const tools = codex.resolveTools(agent);
  const hooks = { started: () => undefined, signal: new AbortController().signal };
  const ran = await harness.run({ ...sent, tools, timeouts: {}, env: {} }, hooks);
  assert.match(ran.failure?.message ?? '', /mcp server github has a token at env\.GITHUB_TOKEN/);
  assert.deepEqual(
    cli.launches.filter(({ args }) => args[0] === 'exec'),
    [],
  );
  assert.ok(!JSON.stringify(ran).includes(SENTINEL), JSON.stringify(ran));
});

// A transport type is read from Codex's output, so a name every object inherits is no transport Codex prints (#517 F1).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a listed server whose transport type is an inherited object property is refused as an unexpected listing', async (t) => {
  const servers = Object.getOwnPropertyNames(Object.prototype).map((type, index) => ({
    ...stdioServer(`inherited-${index}-server`),
    transport: { type, env: { GITHUB_TOKEN: SENTINEL } },
  }));
  const given = await validated(t, servers, namesOf(servers));
  const errors = given.errors ?? [];
  const unrefused = servers.filter(
    ({ name }) =>
      !errors.some(
        (error) => error.includes(name) && error.includes('its transport is of a type Codex 0.171.0 does not print'),
      ),
  );
  assert.deepEqual(
    unrefused.map(({ transport }) => transport.type),
    [],
    errors.join('\n'),
  );
  assert.ok(!JSON.stringify(given).includes(SENTINEL), JSON.stringify(given));
});

// --- The listings (Q2 A; ported, lib/toolkit.mjs:73-96, test/core.test.mjs:298-338)

test('a failed listing is an error naming its command', async (t) => {
  const home = codexHomeWith(t);
  await assert.rejects(codex.list(codexCli({ fails: 'plugin' }), home), /codex plugin list --json/);
  await assert.rejects(codex.list(codexCli({ fails: 'mcp' }), home), /codex mcp list --json/);
  const { ok, errors } = await codex
    .createCli(codexCli({ fails: 'plugin' }), { codexHome: home })
    .validate({ ...READER, plugins: ['superpowers'] });
  assert.equal(ok, false);
  assert.match(errors.join('; '), /codex plugin list --json/);
});

// An empty list would leave every plugin and server on, so a listing Codex printed in another shape fails.
test('a listing of an unexpected shape is an error naming its command', async (t) => {
  const home = codexHomeWith(t);
  const good = pluginList([['kit', 'm', '1.0.0']]);
  const badPlugins = ['not json', '{"installed":{}}', '{"installed":[{}]}', '{"installed":[{"pluginId":""}]}'];
  const badServers = ['not json', '{}', '[{}]', '[{"name":""}]'];
  const listed = async (plugins: string, mcp: string) => {
    try {
      await codex.list(codexCli({ plugins, mcp }), home);
      return 'listed';
    } catch (err) {
      return (err as Error).message;
    }
  };
  const answers = [
    ...(await Promise.all(badPlugins.map((plugins) => listed(plugins, '[]')))),
    ...(await Promise.all(badServers.map((mcp) => listed(good, mcp)))),
  ];
  assert.deepEqual(
    answers.map((message) => /codex (?:plugin|mcp) list --json/.exec(message)?.[0] ?? message),
    [...badPlugins.map(() => 'codex plugin list --json'), ...badServers.map(() => 'codex mcp list --json')],
  );
});

test('validate lists plugins and servers once however many Agents it checks, only for one listing them', async (t) => {
  const home = codexHomeWith(t);
  const cli = codexCli({ mcp: serverList('playwright') });
  const { validate } = codex.createCli(cli, { codexHome: home });
  await validate(READER);
  assert.deepEqual(commandsOf(cli.launches), [], 'an Agent that lists neither starts no CLI');
  await validate({ ...READER, plugins: ['superpowers'] });
  await validate({ ...WRITER, mcp: ['playwright'] });
  await validate({ ...WRITER, plugins: ['build-web-apps'], mcp: ['playwright'] });
  assert.deepEqual(commandsOf(cli.launches).sort(), ['mcp list', 'plugin list']);
});

test('a failed listing is not listed again', async (t) => {
  const home = codexHomeWith(t);
  const cli = codexCli({ plugins: 'not json' });
  const { validate } = codex.createCli(cli, { codexHome: home });
  const first = await validate({ ...READER, plugins: ['superpowers'] });
  const second = await validate({ ...WRITER, plugins: ['superpowers'] });
  assert.match(first.errors.join('; '), /codex plugin list --json/);
  assert.match(second.errors.join('; '), /codex plugin list --json/);
  assert.deepEqual(commandsOf(cli.launches).sort(), ['mcp list', 'plugin list']);
});

// Q2 A: run (#482) lists again before each spawn, so a plugin removed after preflight fails that call.
test('each listing before a call lists afresh', async (t) => {
  const home = codexHomeWith(t);
  const cli = codexCli();
  await codex.list(cli, home);
  await codex.list(cli, home);
  assert.deepEqual(commandsOf(cli.launches).sort(), ['mcp list', 'mcp list', 'plugin list', 'plugin list']);
});

// --- An Agent that lists no plugin (#664)

const WHOLE: cliReplay.Answer = { stdout: RECORDED_PLUGINS, exitCode: 0 };
const SHORT: cliReplay.Answer = { stdout: codexPluginHome.shortPluginList('superpowers').stdout, exitCode: 0 };
const FAILED: cliReplay.Answer = { stdout: '', exitCode: 1 };

// The Codex CLI as recorded, with two servers configured, each plugin listing answering the next of `plugins`, and any
// after the last the last.
function cliListing(...plugins: cliReplay.Answer[]) {
  let listed = 0;
  return cliReplay.replayLaunch((args) =>
    args[0] === 'plugin'
      ? plugins[Math.min(listed++, plugins.length - 1)]!
      : recordedCodexCli.answer(args, { servers: ['playwright', 'node_repl'] }),
  );
}

const listingsOf = (launches: { args: string[] }[]) =>
  commandsOf(launches).filter((command) => command.endsWith(' list'));

// A Codex home that holds the plugins and, as a skills folder, the skill `tdd`.
function homeWithSkill(t: TestContext) {
  const home = codexHomeWith(t);
  mkdirSync(join(home, 'tdd'));
  writeFileSync(join(home, 'tdd', 'SKILL.md'), '---\nname: tdd\ndescription: Tests first.\n---\n');
  return home;
}

// Every tool field an Agent that lists no plugin may set, and every kind of call gg sends for it.
const NO_PLUGIN_AGENTS: Record<string, model.Agent> = {
  'no tools': READER,
  'no tools, workspace-write': WRITER,
  'an empty plugin list': { ...READER, plugins: [] },
  'an MCP server': { ...READER, mcp: ['playwright'] },
  'a skill': { ...READER, skills: ['tdd'] },
  'a contextBudget': { ...READER, contextBudget: 100_000 },
};
const CALLS: Record<string, Partial<codex.CodexCall>> = {
  'a fresh call': {},
  'a resume': { resume: SESSION },
  'a fork': { resume: SESSION, fork: true },
  'a call with a scratch directory': { scratch: join('gg home', 'scratch', 'e1.review.1') },
};
const NO_PLUGIN_CALLS = Object.entries(NO_PLUGIN_AGENTS).flatMap(([tools, agent]) =>
  Object.entries(CALLS).map(([kind, call]) => ({ label: `${kind}, ${tools}`, agent, call })),
);

type Cli = ReturnType<typeof codex.createCli>;

// What a member of the Harness does for an Agent that lists no plugin, and the listings it runs.
interface Use {
  label: string;
  listings: string[];
  made: (harness: Cli, home: string) => Promise<unknown>;
}

// Each member built over the CLI, with its uses for an Agent that lists no plugin; null for each not implemented until
// its slice.
const NO_PLUGIN_USES: Record<keyof Cli, Use[] | null> = {
  run: NO_PLUGIN_CALLS.map(({ label, agent, call }) => ({
    label,
    listings: ['mcp list'],
    made: (harness, home) => harness.run(sentFor(agent, home, call), noHooks()),
  })),
  validate: Object.entries(NO_PLUGIN_AGENTS).map(([label, agent]) => ({
    label,
    listings: agent.mcp === undefined ? [] : ['mcp list'],
    made: (harness) => harness.validate(agent),
  })),
  // Its probes' Agents list no plugin.
  doctor: [
    { label: 'cheap', listings: [], made: (harness) => harness.doctor({ probe: false, agents: {} }) },
    { label: '--probe', listings: ['mcp list'], made: (harness) => harness.doctor({ probe: true, agents: {} }) },
  ],
  interactiveArgs: null,
  metrics: null,
};

// The plugin listing reads OpenAI's catalog, and gg uses nothing of it for an Agent that lists no plugin.
test('no use of an Agent that lists no plugin runs the plugin listing or fails with it', async (t) => {
  const home = homeWithSkill(t);
  const homes = { codexHome: home, skillsHome: home };
  assert.deepEqual(
    Object.keys(NO_PLUGIN_USES).sort(),
    Object.keys(codex.createCli(codexCli(), homes)).sort(),
    'each member of the Harness has its uses or says why not',
  );
  const wrong: string[] = [];
  for (const [member, uses] of Object.entries(NO_PLUGIN_USES))
    for (const { label, listings, made } of uses ?? []) {
      const cli = cliListing(FAILED);
      const given = JSON.stringify(await made(codex.createCli(cli, homes), home));
      const listed = listingsOf(cli.launches);
      if (listed.join() !== listings.join())
        wrong.push(`${member}, ${label}: ran ${listed.join(', ') || 'no listing'}`);
      if (given.includes('codex plugin list')) wrong.push(`${member}, ${label}: failed with the plugin listing`);
    }
  assert.deepEqual(wrong, []);
});

// The launch profile's version stays, so the arguments are those a whole listing gives (ADR 0033 point 4).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('every call of an Agent that lists no plugin starts codex exec as over a whole plugin listing, when that listing fails', async (t) => {
  const home = homeWithSkill(t);
  const homes = { codexHome: home, skillsHome: home };
  const whole = await codex.list(cliListing(WHOLE), home);
  const started: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  for (const { label, agent, call } of NO_PLUGIN_CALLS) {
    const cli = cliListing(FAILED);
    const sent = sentFor(agent, home, call);
    await codex.createCli(cli, homes).run(sent, noHooks());
    started[label] = cli.launches.filter(({ args }) => args[0] === 'exec').map(({ args }) => args);
    expected[label] = [codex.createCodex(homes).launchArgs(sent, sent.tools, whole).argv];
  }
  assert.deepEqual(started, expected);
});

test('a call of an Agent that lists an MCP server alone turns plugins and every other server off', async (t) => {
  const home = codexHomeWith(t);
  const cli = cliListing(FAILED);
  const sent = sentFor({ ...READER, mcp: ['playwright'] }, home);
  await codex.createCli(cli, { codexHome: home, skillsHome: home }).run(sent, noHooks());
  const argv = cli.launches.find(({ args }) => args[0] === 'exec')?.args ?? [];
  assert.deepEqual(
    {
      disabled: codexPluginHome.flagValue(argv, '--disable'),
      tables: codexPluginHome.overrides(argv).filter((override) => /^(?:plugins|mcp_servers)=/.test(override)),
    },
    { disabled: 'plugins', tables: ['mcp_servers={"playwright"={enabled=true},"node_repl"={enabled=false}}'] },
  );
});

test('a call of an Agent that lists a plugin starts no codex exec when the plugin listing fails', async (t) => {
  const home = codexHomeWith(t);
  const cli = cliListing(FAILED);
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  const { failure } = await harness.run(sentFor(LISTS_SUPERPOWERS, home), noHooks());
  assert.match(failure?.message ?? '', /codex plugin list --json failed/);
  assert.deepEqual(commandsOf(cli.launches), ['plugin list', 'mcp list']);
});

// One preflight: `first`, then an Agent that lists a plugin, over plugin listings that answer `plugins`.
async function preflight(t: TestContext, first: (harness: Cli) => Promise<unknown>, plugins: cliReplay.Answer[]) {
  const home = codexHomeWith(t);
  const cli = cliListing(...plugins);
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  await first(harness);
  const before = listingsOf(cli.launches);
  const { errors } = await harness.validate(LISTS_SUPERPOWERS);
  return { before, then: listingsOf(cli.launches).slice(before.length), errors };
}

// What the first use saves must not stand in for the plugin Agent's own listing: that Agent would spend its second
// listing (#602) on it, and a short one would then read as a plugin not installed.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('an Agent that lists only an MCP server, or a doctor probe, leaves a later plugin Agent its listing and its second one', async (t) => {
  const server = (harness: Cli) => harness.validate({ ...READER, mcp: ['playwright'] });
  const probe = (harness: Cli) => harness.doctor({ probe: true, agents: {} });
  assert.deepEqual(
    {
      server: await preflight(t, server, [WHOLE]),
      serverThenShort: await preflight(t, server, [SHORT, WHOLE]),
      probe: await preflight(t, probe, [WHOLE]),
      probeThenShort: await preflight(t, probe, [SHORT, WHOLE]),
    },
    {
      server: { before: ['mcp list'], then: ['plugin list'], errors: [] },
      serverThenShort: { before: ['mcp list'], then: ['plugin list', 'plugin list'], errors: [] },
      probe: { before: ['mcp list'], then: ['plugin list'], errors: [] },
      probeThenShort: { before: ['mcp list'], then: ['plugin list', 'plugin list'], errors: [] },
    },
  );
});
