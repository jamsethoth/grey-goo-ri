import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const { WRITER, READER, pluginList, codexCli, commandsOf, codexHomeWith } = codexPluginHome;

const START = new URL('../fixtures/codex/start.jsonl', import.meta.url);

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

// Each call lists afresh before it spawns, so a plugin gone since preflight fails that call (ADR 0031 point 7, D3 A).
test("a call's run lists both before it starts codex exec, and the later slices' members throw", async (t) => {
  const home = tempDirectory.tempDirectory(t, 'gg-codex-listings-');
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: { plugin: '{"installed":[]}', mcp: '[]' }[args[0] ?? ''] ?? readFileSync(START, 'utf8'),
    exitCode: 0,
  }));
  const harness = codex.createCli(cli, { codexHome: home, skillsHome: home });
  const agent = { harness: 'codex', persona: 'reviewer.md', model: 'gpt-6-luna', effort: 'low', access: 'read-only' };
  const call = { marker: 'marker-1', agent, schema: {}, cwd: '.', resume: null, runDirectory: home };
  const sent = { ...call, access: 'read-only', persona: { bytes: 'PERSONA' }, brief: 'BRIEF', previousUsage: null };
  const tools = { plugins: [], mcp: [], hinted: [] };
  const hooks = { started: () => undefined, signal: new AbortController().signal };
  await harness.run({ ...sent, tools, timeouts: {}, env: {} }, hooks);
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
