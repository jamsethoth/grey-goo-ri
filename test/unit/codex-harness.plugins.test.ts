import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as codex from '../../lib/harnesses/codex.ts';
import type * as model from '../../lib/model.ts';
import * as codexPluginHome from '../support/codex-plugin-home.ts';
import * as codexServerListing from '../support/codex-server-listing.ts';

// The Codex Harness's plugins and MCP servers at the launch: their tables, what validate and resolveTools give, and
// which listed plugins Codex admits.

const {
  READER,
  CONTEXT,
  RECORDED_IDS,
  pluginList,
  codexCli,
  commandsOf,
  DESCRIPTIVE,
  codexHomeWith,
  callFor,
  launched,
  flagValue,
  overrides,
} = codexPluginHome;
const { serverList } = codexServerListing;

// --- Plugins and MCP servers (decision 7, D11 A, D17 A)

// Ported (feature-flow 89e1d67 lib/toolkit.mjs:123-149, test/core.test.mjs:340-367): Codex splits a -c key on every
// '.', so each id goes inside one inline-table value. The remote catalog is not turned off, the ported line's other
// half: gg's admitted plugins are remote ones (Q3 C), and the table alone decides which load (owner D1 A).
test('listed plugins and servers are one inline table each', async (t) => {
  const agent: model.Agent = { ...READER, plugins: ['superpowers'], mcp: ['playwright'] };
  const { launch } = await launched(t, agent, { mcp: serverList('playwright', 'node_repl', 'my server') });
  const passed = overrides(launch.argv);
  assert.ok(
    passed.includes(
      'plugins={"_default"={enabled=false},' +
        '"github@openai-curated-remote"={enabled=false},' +
        '"openai-developers@openai-curated-remote"={enabled=false},' +
        '"superpowers@openai-curated-remote"={enabled=true},' +
        '"build-web-apps@openai-curated-remote"={enabled=false},' +
        '"openai-templates@openai-curated-remote"={enabled=false},' +
        '"pages@openai-curated-remote"={enabled=false},' +
        '"sites@openai-curated-remote"={enabled=false},' +
        '"plugin-management@openai-curated-remote"={enabled=false},' +
        '"work-pets@openai-curated-remote"={enabled=false},' +
        '"visualize@openai-curated-remote"={enabled=false}}',
    ),
    JSON.stringify(passed),
  );
  assert.ok(
    passed.includes(
      'mcp_servers={"playwright"={enabled=true},"node_repl"={enabled=false},"my server"={enabled=false}}',
    ),
    JSON.stringify(passed),
  );
  assert.deepEqual(
    passed.filter((override) => override.startsWith('plugins.')),
    [],
  );
  assert.equal(launch.argv.includes('--disable'), false, JSON.stringify(launch.argv));
});

// D11 A: the table excludes a plugin its Codex home enables (prompt-input-plugin-excluded), so every installed plugin
// the Agent does not list is named in it, disabled.
test('every installed plugin an Agent does not list is disabled in the table', async (t) => {
  const { launch } = await launched(t, { ...READER, plugins: ['superpowers@openai-curated-remote'] });
  const table = overrides(launch.argv).find((override) => override.startsWith('plugins=')) ?? '';
  assert.equal(RECORDED_IDS.length, 10);
  assert.deepEqual(
    RECORDED_IDS.filter((id) => id !== 'superpowers@openai-curated-remote').filter(
      (id) => !table.includes(`"${id}"={enabled=false}`),
    ),
    [],
  );
});

test('an Agent that lists no plugin launches with plugins disabled and no plugin table', async (t) => {
  const { launch } = await launched(t, READER);
  assert.equal(flagValue(launch.argv, '--disable'), 'plugins');
  assert.deepEqual(
    overrides(launch.argv).filter((override) => override.startsWith('plugins')),
    [],
  );
});

// Ported (test/core.test.mjs:350, 363-366): a dotted id stays one quoted key, and TOML forbids a raw DEL.
test('an id with a dot or a DEL stays one quoted key of its table', async (t) => {
  const plugins = pluginList([
    ['a.b', 'm', '1.0.0'],
    ['kit', 'm', '1.0.0'],
  ]);
  const folders = { 'a.b': { keys: ['name', 'skills'], files: [] }, kit: { keys: ['name', 'skills'], files: [] } };
  const { launch } = await launched(
    t,
    { ...READER, plugins: ['kit'] },
    { plugins, folders, mcp: serverList('x\u007fy') },
  );
  const passed = overrides(launch.argv);
  assert.ok(passed.includes('plugins={"_default"={enabled=false},"a.b@m"={enabled=false},"kit@m"={enabled=true}}'));
  assert.ok(passed.includes('mcp_servers={"x\\u007fy"={enabled=false}}'), JSON.stringify(passed));
});

// D17 A: under approval_policy never a config server's tool runs only with the server's approval key, passed after
// its table (mcp-approve).
test('every listed server gets its approval key after the servers table', async (t) => {
  const agent: model.Agent = { ...READER, mcp: ['playwright', 'files'] };
  const { launch } = await launched(t, agent, { mcp: serverList('playwright', 'files', 'node_repl') });
  const passed = overrides(launch.argv);
  const tableAt = passed.findIndex((override) => override.startsWith('mcp_servers={'));
  assert.ok(tableAt >= 0, JSON.stringify(passed));
  assert.deepEqual(
    passed.slice(tableAt + 1).filter((override) => override.includes('default_tools_approval_mode')),
    [
      'mcp_servers.playwright.default_tools_approval_mode="approve"',
      'mcp_servers.files.default_tools_approval_mode="approve"',
    ],
  );
});

test('a launch over no configured server passes no servers table', async (t) => {
  const { launch } = await launched(t, { ...READER, plugins: ['superpowers'] });
  assert.deepEqual(
    overrides(launch.argv).filter((override) => override.startsWith('mcp_servers')),
    [],
  );
  assert.ok(
    overrides(launch.argv).some((override) => override.startsWith('plugins={')),
    JSON.stringify(launch.argv),
  );
});

// Ported (lib/adapters.mjs:59, test/core.test.mjs:399-414): a missing plugin fails at preflight, at validate, and
// again at the launch after the listing before each call, so no exec starts; the plugin listing runs once more first
// (#602 Q3 B).
test('a missing listed plugin fails before spawn', async (t) => {
  const home = codexHomeWith(t);
  const cli = codexCli();
  const agent: model.Agent = { ...READER, plugins: ['ponytail@other'] };
  const { ok, errors } = await codex.createCli(cli, { codexHome: home }).validate(agent);
  assert.equal(ok, false);
  assert.match(errors.join('; '), /plugin ponytail@other\b/);
  assert.deepEqual(commandsOf(cli.launches).sort(), ['mcp list', 'plugin list', 'plugin list']);
  const harness = codex.createCodex({ codexHome: home });
  const listings = await codex.list(codexCli(), home);
  assert.throws(
    () => harness.launchArgs(callFor(agent), harness.resolveTools(agent, CONTEXT), listings),
    /plugin ponytail@other\b/,
  );
});

// Ported (test/core.test.mjs:369-374).
test('a listed server that is not configured fails before spawn, naming it', async (t) => {
  const home = codexHomeWith(t);
  const agent: model.Agent = { ...READER, mcp: ['ghost', 'playwright'] };
  const { ok, errors } = await codex
    .createCli(codexCli({ mcp: serverList('playwright') }), { codexHome: home })
    .validate(agent);
  assert.equal(ok, false);
  assert.match(errors.join('; '), /\bghost\b/);
  assert.doesNotMatch(errors.join('; '), /playwright/);
  const harness = codex.createCodex({ codexHome: home });
  const listings = await codex.list(codexCli({ mcp: serverList('playwright') }), home);
  assert.throws(() => harness.launchArgs(callFor(agent), harness.resolveTools(agent, CONTEXT), listings), /\bghost\b/);
});

// Ported (lib/toolkit.mjs:132-136, test/core.test.mjs:351-352): a qualified name matches its id exactly, a bare one
// any id it starts, and two such ids are one error naming both.
test('a bare plugin name matching two installed plugins is refused naming both', async (t) => {
  const plugins = pluginList([
    ['x', 'a', '1.0.0'],
    ['x', 'b', '1.0.0'],
  ]);
  const home = codexHomeWith(t, { ['x']: { keys: ['name', 'skills'], files: [] } }, plugins);
  const validate = codex.createCli(codexCli({ plugins }), { codexHome: home }).validate;
  const bare = await validate({ ...READER, plugins: ['x'] });
  assert.deepEqual(bare.errors, ['plugin x ambiguous: x@a, x@b']);
  const qualified = await validate({ ...READER, plugins: ['x@b'] });
  assert.deepEqual(qualified, { ok: true, errors: [], refusedServers: [], hinted: [] });
});

// --- What validate and resolveTools give

test('validate refuses plugins or mcp that are not lists of names', async (t) => {
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t) });
  const plugins = await validate({ ...READER, plugins: 'superpowers' });
  const mcp = await validate({ ...READER, mcp: [7] });
  assert.equal(plugins.ok, false);
  assert.match(plugins.errors.join('; '), /plugins/);
  assert.equal(mcp.ok, false);
  assert.match(mcp.errors.join('; '), /mcp/);
});

test('skills are marked hinted', () => {
  assert.deepEqual(codex.resolveTools({ ...READER, skills: ['tdd'] }, CONTEXT).hinted, ['skills']);
  assert.deepEqual(codex.resolveTools(READER, CONTEXT).hinted, []);
});

test('resolveTools gives the plugins and servers the Agent lists, at once', () => {
  const tools = codex.resolveTools({ ...READER, plugins: ['superpowers'], mcp: ['playwright'] }, CONTEXT);
  assert.deepEqual(tools, { plugins: ['superpowers'], mcp: ['playwright'], hinted: [] });
});

// --- Which listed plugins Codex admits (Q3 C, with the folder check)

// Every installed plugin, listed alone: a plugin whose apps stay off is admitted, one bringing MCP servers is not.
test("of gg's ten installed plugins nine are admitted, openai-developers refused naming its MCP servers", async (t) => {
  const home = codexHomeWith(t);
  const { validate } = codex.createCli(codexCli(), { codexHome: home });
  const results = await Promise.all(
    RECORDED_IDS.map(async (id) => [id, await validate({ ...READER, plugins: [id] })] as const),
  );
  const refused = results.filter(([, { ok }]) => !ok);
  assert.equal(results.length, 10);
  assert.deepEqual(
    refused.map(([id]) => id),
    ['openai-developers@openai-curated-remote'],
  );
  assert.match(refused[0]?.[1].errors.join('; ') ?? '', /openai-developers@openai-curated-remote.*mcpServers/);
});

test('a plugin whose folder holds an MCP server file is refused whatever its manifest says', async (t) => {
  const folders = { superpowers: { keys: [...DESCRIPTIVE, 'skills'], files: ['.mcp.json'] } };
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t, folders) });
  const { ok, errors } = await validate({ ...READER, plugins: ['superpowers'] });
  assert.equal(ok, false);
  assert.match(errors.join('; '), /superpowers@openai-curated-remote.*mcpServers/);
});

test('a plugin whose folder holds a hooks file is refused whatever its manifest says', async (t) => {
  const folders = { superpowers: { keys: [...DESCRIPTIVE, 'skills'], files: [join('hooks', 'hooks.json')] } };
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t, folders) });
  const { ok, errors } = await validate({ ...READER, plugins: ['superpowers'] });
  assert.equal(ok, false);
  assert.match(errors.join('; '), /superpowers@openai-curated-remote.*hooks/);
});

test('a plugin whose manifest declares hooks or another working key is refused naming it', async (t) => {
  const folders = {
    superpowers: { keys: [...DESCRIPTIVE, 'skills', 'hooks'], files: [] },
    'build-web-apps': { keys: [...DESCRIPTIVE, 'skills', 'lspServers'], files: [] },
  };
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t, folders) });
  const hooks = await validate({ ...READER, plugins: ['superpowers'] });
  const other = await validate({ ...READER, plugins: ['build-web-apps'] });
  assert.match(hooks.errors.join('; '), /superpowers@openai-curated-remote.*hooks/);
  assert.match(other.errors.join('; '), /build-web-apps@openai-curated-remote.*lspServers/);
});

test('a listed plugin with no manifest in its folder is refused', async (t) => {
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t, {}) });
  const { ok, errors } = await validate({ ...READER, plugins: ['superpowers'] });
  assert.equal(ok, false);
  assert.match(errors.join('; '), /superpowers@openai-curated-remote.*manifest/);
});

// features.apps=false keeps every plugin's apps off (D10 A), so gg takes only a listed plugin's skills and notes on
// the Action that its apps were off: nothing is dropped silently (request section 2).
test('a listed plugin with apps is admitted and its apps are noted as off', async (t) => {
  const { launch } = await launched(t, { ...READER, plugins: ['github', 'superpowers'] });
  assert.deepEqual(launch.appsOff, ['github@openai-curated-remote']);
  assert.ok(overrides(launch.argv).includes('features.apps=false'), JSON.stringify(launch.argv));
});
