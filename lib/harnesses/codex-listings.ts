// What Codex lists of gg's Codex home, for lib/harnesses/codex.ts alone: its installed plugins and its configured MCP
// servers with the keys that hold a token, each listing a command of its own, read whole or failed by name.
import type * as exec from '../exec.ts';
import * as referencePaths from '../reference-paths.ts';
import * as cliDoctor from './cli-doctor.ts';

// An installed plugin as `codex plugin list --json` lists it.
export interface InstalledPlugin {
  pluginId: string;
  name: string;
  marketplaceName: string;
  version: string;
}

// A configured MCP server as gg reads its listing (#517): its name, each key of its definition that holds a token or
// forwards one from gg's environment, named down to the variable or header and never with its value, and why its
// listing is not of the shape Codex 0.171.0 prints, which could hide a token, or null when it is.
export interface ConfiguredServer {
  name: string;
  tokens: string[];
  unexpected: string | null;
}

// The plugin listing's command, what it printed on stderr, and whether it ran again alone, which an error naming a
// plugin it left out gives (#602 Q1 A).
export interface PluginListing {
  command: string;
  stderr: string;
  again: boolean;
}

// The installed plugins, and the plugin listing's own report.
interface Installed {
  plugins: InstalledPlugin[];
  pluginListing: PluginListing;
}

// What Codex lists of its home: the installed plugins with their listing's report, and the configured MCP servers.
export interface Listings extends Installed {
  mcp: ConfiguredServer[];
}

const PLUGIN_LIST = ['plugin', 'list', '--json'];

// What stands for the plugin listing of an Agent that lists no plugin, which never runs.
const NOT_LISTED: Installed = {
  plugins: [],
  pluginListing: { command: ['codex', ...PLUGIN_LIST].join(' '), stderr: '', again: false },
};

export type Runner = Pick<exec.Exec, 'launch' | 'childInJob'>;

// What a listing printed, parsed; a failure or no JSON is an error naming the command, never an empty list, which
// would leave every plugin and server on (ported, feature-flow 89e1d67 lib/toolkit.mjs:79-96).
async function listed(runner: Runner, home: string, args: string[], signal?: AbortSignal) {
  const command = ['codex', ...args].join(' ');
  // The plugin listing reads OpenAI's catalog and once took 87 s, past the cheap limit (#481 F16).
  const ran = await cliDoctor.said(runner, {
    command: 'codex',
    args,
    env: { CODEX_HOME: home },
    wallMs: cliDoctor.PROBE_WALL_MS,
    signal,
  });
  const reason = cliDoctor.reasonOf(ran);
  if (reason !== null) throw new Error(`${command} failed: ${reason}`);
  try {
    return { command, data: JSON.parse(ran.lines.join('\n')), stderr: ran.stderr };
  } catch {
    throw new Error(`${command} printed no JSON`);
  }
}

const filled = (value: unknown, keys: string[]) =>
  referencePaths.isRecord(value) && keys.every((key) => typeof value[key] === 'string' && value[key] !== '');

const PLUGIN_KEYS = ['pluginId', 'name', 'marketplaceName', 'version'];

// The keys of each transport Codex 0.171.0 prints that can hold a token (codex-rs/cli/src/mcp_cmd.rs, #517 Q3 A): a
// table of literals or of forwarded variables by header, a list of forwarded variables, or one forwarded variable.
const TOKEN_KEYS: Record<string, Record<string, 'table' | 'list' | 'name'>> = {
  stdio: { env: 'table', env_vars: 'list' },
  streamable_http: { bearer_token_env_var: 'name', http_headers: 'table', env_http_headers: 'table' },
};

// The tokens one key holds, each named by the key and its entry, or null when its value is of no shape Codex prints;
// Codex prints an unset table or name as null.
function tokensAt(key: string, kind: 'table' | 'list' | 'name', value: unknown): string[] | null {
  if (kind !== 'list' && value === null) return [];
  if (kind === 'table')
    return referencePaths.isRecord(value) ? Object.keys(value).map((entry) => `${key}.${entry}`) : null;
  if (kind === 'name') return typeof value === 'string' ? [key] : null;
  if (!Array.isArray(value)) return null;
  // A forwarded variable is its name, or a table naming it and where it is read from.
  const names = value.map((entry: unknown) => (referencePaths.isRecord(entry) ? entry.name : entry));
  return names.every((entry) => typeof entry === 'string') ? names.map((entry) => `${key}.${entry}`) : null;
}

// A server's tokens, read from its transport, every value left out of what it gives (#517 Q4 A).
function configuredServer(name: string, transport: unknown): ConfiguredServer {
  const keys =
    referencePaths.isRecord(transport) &&
    typeof transport.type === 'string' &&
    Object.hasOwn(TOKEN_KEYS, transport.type)
      ? TOKEN_KEYS[transport.type]
      : undefined;
  if (!referencePaths.isRecord(transport) || keys === undefined)
    return { name, tokens: [], unexpected: 'its transport is of a type Codex 0.171.0 does not print' };
  const tokens: string[] = [];
  const unexpected: string[] = [];
  for (const [key, kind] of Object.entries(keys)) {
    const held = key in transport ? tokensAt(key, kind, transport[key]) : null;
    if (held === null) unexpected.push(key);
    else tokens.push(...held);
  }
  return {
    name,
    tokens,
    unexpected: unexpected.length
      ? `its transport has no ${unexpected.join(', ')} of the shape Codex 0.171.0 prints`
      : null,
  };
}

// The configured MCP servers, listed afresh. The listing leaves out a plugin's servers, which Q3 C refuses and whose
// launch entry failed Codex's configuration load in feature-flow (#481 D9 B).
async function configured(runner: Runner, home: string, signal?: AbortSignal): Promise<ConfiguredServer[]> {
  const servers = await listed(runner, home, ['mcp', 'list', '--json', '-c', 'features.plugins=false'], signal);
  if (!Array.isArray(servers.data) || !servers.data.every((entry) => filled(entry, ['name'])))
    throw new Error(`${servers.command} printed an unexpected listing: expected servers, each named`);
  return (servers.data as { name: string; transport?: unknown }[]).map((server) =>
    configuredServer(server.name, server.transport),
  );
}

// The installed plugins and MCP servers, listed afresh, both at once, whatever an Agent lists.
export async function list(runner: Runner, home: string, signal?: AbortSignal): Promise<Listings> {
  const [plugins, mcp] = await Promise.all([
    installed(runner, home, { again: false, signal }),
    configured(runner, home, signal),
  ]);
  return { ...plugins, mcp };
}

// The listings for each Agent by the plugins it lists (`asked`), each taken once and saved: the servers for every
// Agent, and the plugins only for one that lists a plugin, since their listing reads OpenAI's catalog (#664). The two
// are saved apart, so an Agent that lists no plugin leaves nothing a later one reads as a plugin not installed.
export function lister(runner: Runner, home: string, signal?: AbortSignal): (asked: string[]) => Promise<Listings> {
  let plugins: Promise<Installed> | undefined;
  let servers: Promise<ConfiguredServer[]> | undefined;
  return async (asked) => {
    const [held, mcp] = await Promise.all([
      asked.length ? (plugins ??= installed(runner, home, { again: false, signal })) : NOT_LISTED,
      (servers ??= configured(runner, home, signal)),
    ]);
    // A listing beside the server listing once left out a plugin the next one held, so it runs once more, alone, when
    // it lacks one the Agent lists (#602 Q3 B).
    const whole = asked.every((plugin) => held.plugins.some(isAsked(plugin)));
    return { ...(whole ? held : await installed(runner, home, { again: true, signal })), mcp };
  };
}

// Whether an installed plugin is the one an Agent asks for: a qualified name its id exactly, a bare one each id it
// starts (ported, feature-flow 89e1d67 lib/toolkit.mjs:123-136).
export const isAsked =
  (asked: string) =>
  ({ pluginId }: InstalledPlugin): boolean =>
    asked.includes('@') ? pluginId === asked : pluginId.split('@')[0] === asked;

// What the plugin listing held and printed on stderr, which an error naming a plugin it left out gives, so the next one
// is diagnosed from the error (#602 Q1 A).
export function described({ plugins, pluginListing: { command, stderr, again } }: Listings): string {
  const ids = plugins.map(({ pluginId }) => pluginId).join(', ') || 'no plugin';
  const printed = stderr.trim() === '' ? 'nothing on stderr' : `on stderr: ${stderr.trim()}`;
  return `${command}${again ? ', run again alone,' : ''} listed ${ids}, and printed ${printed}`;
}

// The installed plugins, listed afresh, and the listing's report.
async function installed(
  runner: Runner,
  home: string,
  { again, signal }: { again: boolean; signal?: AbortSignal },
): Promise<Installed> {
  const plugins = await listed(runner, home, PLUGIN_LIST, signal);
  const entries = referencePaths.isRecord(plugins.data) ? plugins.data.installed : undefined;
  if (!Array.isArray(entries) || !entries.every((entry) => filled(entry, PLUGIN_KEYS)))
    throw new Error(`${plugins.command} printed an unexpected listing: expected installed plugins, each named`);
  return {
    plugins: (entries as InstalledPlugin[]).map(({ pluginId, name: plugin, marketplaceName, version }) => ({
      pluginId,
      name: plugin,
      marketplaceName,
      version,
    })),
    pluginListing: { command: plugins.command, stderr: plugins.stderr, again },
  };
}
