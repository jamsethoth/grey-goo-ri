// gg's Codex home with its plugins installed as Codex keeps them, the CLI answering its two listings in-process,
// and the launch of a call over them: the Codex Harness's unit tests share these.
import type { TestContext } from 'node:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as codex from '../../lib/harnesses/codex.ts';
import type * as model from '../../lib/model.ts';
import * as cliReplay from './cli-replay.ts';
import * as tempDirectory from './temp-directory.ts';

export const RUN_DIRECTORY = join('common', 'gg', 'runs', 'run-1');

export const CWD = join('worktrees', 'ticket 1');

export const SESSION = '01a2044a-1251-7180-8d49-dc1220e52393';

export const SCHEMA = {
  type: 'object',
  properties: { claim: { type: 'string' } },
  required: ['claim'],
  additionalProperties: false,
};

export const WRITER: model.Agent = {
  harness: 'codex',
  persona: 'implementer.md',
  model: 'gpt-6.1-sol',
  effort: 'high',
  access: 'workspace-write',
};

export const READER: model.Agent = { ...WRITER, persona: 'reviewer.md', access: 'read-only' };

export const CONTEXT = { commands: { test: 'npm test' }, platform: 'win32' as const };

export const recording = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/codex/${name}.json`, import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;

// `codex plugin list --json` in gg's Codex home as #479 recorded it: ten remote plugins, installed and enabled.
export const RECORDED_PLUGINS = recording('cli-plugin-list').stdout as string;

export const RECORDED_IDS = (JSON.parse(RECORDED_PLUGINS) as { installed: { pluginId: string }[] }).installed.map(
  ({ pluginId }) => pluginId,
);

// A plugin listing of the installed plugins `entries` names, each `[name, marketplace, version]`, as the CLI prints it.
export const pluginList = (entries: [string, string, string][]) =>
  JSON.stringify({
    installed: entries.map(([name, marketplaceName, version]) => ({
      pluginId: `${name}@${marketplaceName}`,
      name,
      marketplaceName,
      version,
      installed: true,
      enabled: true,
      source: { source: 'local', path: name },
    })),
    available: [],
  });

// The recorded plugin listing with each plugin `left` names left out, as a short listing leaves it out (#602), and the
// ids it still lists.
export function shortPluginList(...left: string[]) {
  const listed = JSON.parse(RECORDED_PLUGINS) as { installed: { name: string; pluginId: string }[] };
  const installed = listed.installed.filter(({ name }) => !left.includes(name));
  return { stdout: JSON.stringify({ ...listed, installed }), ids: installed.map(({ pluginId }) => pluginId) };
}

// The Codex CLI answering its two listings in-process, and every launch it was asked for; `fails` exits 1 on the
// listing whose first argument it names. With `pluginListings`, each plugin listing answers the next of them, and any
// after the last the last (#602).
export function codexCli({
  plugins = RECORDED_PLUGINS,
  mcp = '[]',
  fails,
  pluginListings,
}: { plugins?: string; mcp?: string; fails?: string; pluginListings?: { stdout: string; stderr?: string }[] } = {}) {
  let pluginListed = 0;
  const pluginAnswer = () =>
    pluginListings === undefined
      ? { stdout: plugins, exitCode: 0 }
      : { ...pluginListings[Math.min(pluginListed++, pluginListings.length - 1)]!, exitCode: 0 };
  return cliReplay.replayLaunch(
    (args) => {
      if (args[0] === 'plugin') return pluginAnswer();
      if (args[0] === 'mcp') return { stdout: mcp, exitCode: 0 };
      throw new Error(`no recording answers codex ${args.join(' ')}`);
    },
    fails === undefined ? {} : { fails },
  );
}

// The first two arguments of each launch, which name the command.
export const commandsOf = (launches: { args: string[] }[]) => launches.map(({ args }) => args.slice(0, 2).join(' '));

// What a plugin's folder holds: its manifest's keys and the files beside it.
export interface Folder {
  keys: string[];
  files: string[];
}

export const DESCRIPTIVE = [
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
];

// gg's ten installed plugins as their folders in gg's Codex home hold them (a read-only look, #481 Q3): two of skills,
// one of apps alone, six of skills and apps, and openai-developers with MCP servers beside them.
export const INSTALLED: Record<string, Folder> = {
  github: { keys: [...DESCRIPTIVE, 'apps', 'interface'], files: ['.app.json'] },
  'openai-developers': {
    keys: [...DESCRIPTIVE, 'skills', 'mcpServers', 'apps', 'interface', 'extensions'],
    files: ['.app.json', '.mcp.json'],
  },
  superpowers: { keys: [...DESCRIPTIVE, 'skills', 'interface'], files: [] },
  'build-web-apps': { keys: [...DESCRIPTIVE, 'skills', 'interface'], files: [] },
  'openai-templates': { keys: [...DESCRIPTIVE, 'skills', 'apps', 'interface'], files: ['.app.json'] },
  pages: {
    keys: ['apps', 'author', 'description', 'interface', 'keywords', 'license', 'name', 'skills', 'version'],
    files: ['.app.json'],
  },
  sites: { keys: [...DESCRIPTIVE, 'skills', 'apps', 'interface'], files: ['.app.json'] },
  'plugin-management': { keys: [...DESCRIPTIVE, 'skills', 'apps', 'interface'], files: ['.app.json'] },
  'work-pets': { keys: [...DESCRIPTIVE, 'skills', 'apps', 'interface'], files: ['.app.json'] },
  visualize: { keys: [...DESCRIPTIVE, 'skills', 'interface', 'apps'], files: ['.app.json'] },
};

// A Codex home holding each listed plugin `folders` names in its cache, where Codex keeps an installed plugin:
// plugins/cache/<marketplace>/<name>/<version>/, with its manifest at .codex-plugin/plugin.json.
export function codexHomeWith(t: TestContext, folders: Record<string, Folder> = INSTALLED, listing = RECORDED_PLUGINS) {
  return installedIn(tempDirectory.tempDirectory(t, 'gg-codex-home-'), folders, listing);
}

// `home` with each listed plugin `folders` names in its cache, as codexHomeWith holds them.
export function installedIn(home: string, folders: Record<string, Folder> = INSTALLED, listing = RECORDED_PLUGINS) {
  const { installed } = JSON.parse(listing) as { installed: codex.InstalledPlugin[] };
  for (const plugin of installed) {
    const folder = folders[plugin.name];
    if (folder === undefined) continue;
    const directory = join(home, 'plugins', 'cache', plugin.marketplaceName, plugin.name, plugin.version);
    mkdirSync(join(directory, '.codex-plugin'), { recursive: true });
    const manifest = Object.fromEntries(folder.keys.map((key) => [key, key === 'name' ? plugin.name : `./${key}`]));
    writeFileSync(join(directory, '.codex-plugin', 'plugin.json'), JSON.stringify(manifest));
    for (const file of folder.files) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), '{}');
    }
  }
  return home;
}

export const callFor = (agent: model.Agent, call: Partial<codex.CodexCall> = {}): codex.CodexCall => ({
  marker: 'gg:e1:implement:1:p:0:r1:1',
  agent,
  schema: SCHEMA,
  cwd: CWD,
  resume: null,
  runDirectory: RUN_DIRECTORY,
  access: String(agent.access),
  ...call,
});

// The launch of a call for `agent` over a Codex home and its listings.
export async function launched(
  t: TestContext,
  agent: model.Agent,
  { call = {}, mcp = '[]', folders = INSTALLED, plugins = RECORDED_PLUGINS } = {} as {
    call?: Partial<codex.CodexCall>;
    mcp?: string;
    folders?: Record<string, Folder>;
    plugins?: string;
  },
) {
  const home = codexHomeWith(t, folders, plugins);
  const harness = codex.createCodex({ codexHome: home });
  const listings = await codex.list(codexCli({ plugins, mcp }), home);
  return { home, launch: harness.launchArgs(callFor(agent, call), harness.resolveTools(agent, CONTEXT), listings) };
}

// The value after `flag` in argv, or undefined when argv does not carry the flag.
export const flagValue = (argv: string[], flag: string) =>
  argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;

// Every `-c` override argv passes, in order.
export const overrides = (argv: string[]) =>
  argv.flatMap((argument, index) => (argv[index - 1] === '-c' ? [argument] : []));
