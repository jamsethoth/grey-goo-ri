// What a recorder of an Agent CLI does the same way as any other (#480, #534): the names it records chosen with the
// chain of calls that continue one another checked, the text a value fills into, the environment a nested CLI starts
// with, the redaction of what it commits, the stand-in API server some calls run against, the temporary directory its
// repositories live in, a call's saved lines and files, and the files a call changed in a worktree. How a call
// starts, and what its CLI's output means, stays each recorder's.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import * as realClis from '../lib/harnesses/real-clis.ts';

// A scenario or a command a recorder can name; a scenario that continues another needs it recorded before it.
export interface Named {
  name: string;
}

// The scenarios and commands `names` chose, in order (no name: every one), or the error and usage a recorder prints:
// a name it does not know, --help, or a scenario whose `continuesOf` is not chosen too.
export function chosenOf<Scenario extends Named, Command extends Named>(
  names: string[],
  recordable: {
    scenarios: Scenario[];
    commands: Command[];
    continuesOf: (scenario: Scenario) => string | undefined;
    usage: string;
  },
): { scenarios: Scenario[]; commands: Command[] } | { error: string } {
  const { scenarios, commands, continuesOf, usage } = recordable;
  const known = [...scenarios, ...commands].map(({ name }) => name);
  const unknown = names.filter((name) => name !== '--help' && !known.includes(name));
  if (unknown.length) return { error: `unknown name: ${unknown.join(', ')}\n${usage}` };
  if (names.includes('--help')) return { error: usage };
  const chose = <Recorded extends Named>(recorded: Recorded[]) =>
    recorded.filter(({ name }) => !names.length || names.includes(name));
  const chosen = { scenarios: chose(scenarios), commands: chose(commands) };
  const missing = chosen.scenarios.flatMap((scenario) => {
    const continued = continuesOf(scenario);
    return continued === undefined || chosen.scenarios.some(({ name }) => name === continued)
      ? []
      : [`${scenario.name} continues ${continued}`];
  });
  return missing.length ? { error: `${missing.join('; ')}\n${usage}` } : chosen;
}

// The test file each recorder's real-clis scenario runs as the test-file Declared Command (#743 Q2 A, ADR 0044): it
// starts each real CLI by name as a test file can, with no shell and through one, and prints how each ended, one
// `real-clis <name> <route>: <end> <first line said>` line each. Its text holds no {key}, so fill leaves it whole.
export const REAL_CLIS_PROBE = {
  file: 'real-clis.test.js',
  text: `const { spawnSync } = require('node:child_process');
const test = require('node:test');
test('real clis by name', () => {
  for (const name of ${JSON.stringify(realClis.NAMES)})
    for (const shell of [false, true]) {
      const options = { shell, encoding: 'utf8', timeout: 60000 };
      const ran = shell ? spawnSync(name + ' --version', options) : spawnSync(name, ['--version'], options);
      const ended = ran.error ? 'error ' + ran.error.code : 'exit ' + ran.status;
      const said = ((ran.stdout || '') + (ran.stderr || '')).trim().split(/\\r?\\n/)[0];
      console.log('real-clis ' + name + (shell ? ' shell' : ' no-shell') + ': ' + ended + ' ' + said);
    }
});
`,
};

// `text` with each {key} that `values` holds replaced by its value; an unknown key stays as written.
export const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

// The environment a nested CLI starts with: this process's, less every variable `inherited` matches (the session's
// own, which the CLI would read as its parent's), with `env` over it.
export function environmentOf(inherited: RegExp, env: Record<string, string>): Record<string, string> {
  const kept = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !inherited.test(entry[0]),
  );
  return { ...Object.fromEntries(kept), ...env };
}

// What a recorder replaces in the text it commits: each path, as written, with either slash, escaped in JSON once or
// more, as Git Bash writes it and as a directory name made of it, by its label; each of `patterns`, a recorder's own
// keys and tokens, and then email addresses, each before the name, so a name inside a key or an address cannot break
// its match, an address's part before `@` taking the whole name even when it holds a space; and the user's name
// wherever it appears, or nowhere when it is null or empty. `labels` are the recorder's own, written before redaction;
// one written with a count or other varying text is a pattern, so its fixed words are kept only where it matches.
export function redactorOf(redacted: {
  paths: [string, string][];
  username: string | null;
  patterns?: [RegExp, string][];
  labels?: (string | RegExp)[];
}): (text: string) => string {
  const username = redacted.username ?? '';
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A path's separators as any run of slashes or backslashes, since a tool result's JSON nested in a stream line
  // escapes it twice; its drive as Git Bash writes it; and the path as a directory name.
  const forms = (path: string) => {
    const separated = path
      .split(/[\\/]+/)
      .map(escape)
      .join('[\\\\/]+');
    const bash = separated.replace(/^([A-Za-z]):/, (_whole, drive: string) => `/${drive.toLowerCase()}`);
    return [separated, bash, escape(path.replace(/[^A-Za-z0-9]/g, '-'))];
  };
  // The name as an alternative before `@` only when the class cannot match it, since a name the class matches makes
  // each of its occurrences two ways to match, which backtracks exponentially over a long run without an `@`.
  const name = /[^\w.+-]/.test(username) ? `${escape(username)}|` : '';
  const nameRule: [RegExp, string][] = username ? [[new RegExp(escape(username), 'gi'), '<user>']] : [];
  const pairs: [RegExp, string][] = [
    ...redacted.paths.flatMap(([path, label]) =>
      forms(path).map((form): [RegExp, string] => [new RegExp(form, 'gi'), label]),
    ),
    ...(redacted.patterns ?? []),
    [new RegExp(`(?:${name}[\\w.+-])+@[\\w-]+(?:\\.[\\w-]+)+`, 'gi'), '<email>'],
    ...nameRule,
  ];
  // No pass rewrites a label an earlier pass wrote, so a username equal to a label's text (`user`, `home`) leaves it
  // whole. shortcut: a replacement is written as is, without `$1` groups; none of today's patterns uses one.
  const labels = [
    ...new Set([
      ...pairs.flatMap(([, replacement]) => replacement.match(/<[^<>]+>/g) ?? []),
      // matchAll throws on a pattern without the `g` flag.
      ...(redacted.labels ?? []).map((label) =>
        typeof label === 'string' || label.global ? label : new RegExp(label.source, `${label.flags}g`),
      ),
    ]),
  ];
  const inLabel = (text: string, start: number, end: number) =>
    labels.some((label) => {
      if (typeof label !== 'string')
        return [...text.matchAll(label)].some((found) => found.index <= start && end <= found.index + found[0].length);
      for (let found = text.indexOf(label); found !== -1; found = text.indexOf(label, found + 1))
        if (found <= start && end <= found + label.length) return true;
      return false;
    });
  return (text) =>
    pairs.reduce(
      (redactedText, [pattern, replacement]) =>
        redactedText.replace(pattern, (match: string, ...rest: unknown[]) => {
          const start = rest.find((arg) => typeof arg === 'number') as number;
          return inLabel(redactedText, start, start + match.length) ? match : replacement;
        }),
      text,
    );
}

// An answer of the stand-in API server.
export interface StandInAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

// A stand-in for a CLI's API on localhost: each request answered by `answer` from its path, or 404 when it gives null,
// and each kept as `<method> <path> <status>`.
export async function startStandIn(answer: (path: string) => StandInAnswer | null): Promise<{
  url: string;
  requests: string[];
  close: () => void;
}> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? '';
      const answered = answer(path);
      requests.push(`${request.method} ${path} ${answered?.status ?? 404}`);
      if (answered) response.writeHead(answered.status, answered.headers).end(answered.body);
      else response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => server.close() };
}

// A fresh temporary directory named from `prefix`, by its real path, which a recorder leaves for a person to read.
export const temporary = (prefix: string): string => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));

// Lines saved to `path`, each redacted, each ending in a newline.
export function writeLines(path: string, redact: (text: string) => string, lines: string[]): void {
  const text = lines.map(redact).join('\n');
  writeFileSync(path, text && `${text}\n`);
}

// A call's saved files in `output`: <name>.jsonl, its lines, and <name>.json, its meta, each redacted.
export function save(
  output: string,
  name: string,
  recorded: { redact: (text: string) => string; lines: string[]; meta: unknown },
): void {
  writeLines(join(output, `${name}.jsonl`), recorded.redact, recorded.lines);
  writeFileSync(
    join(output, `${name}.json`),
    `${recorded.redact(JSON.stringify(guardPathsMasked(recorded.meta), null, 2))}\n`,
  );
}

// The launch guard's PATH values (#743 D2 A), as a call's environment or its shell_environment_policy keys carry them:
// they hold the recording machine's PATH, so a recording saves, and a replay compares, a placeholder; a key's name is
// spelled PATH, since Windows' environment calls it Path.
const GUARD_NAME = /^(?:path|gg_real_clis_path)$/i;
const GUARD_KEY = /^shell_environment_policy\.set\.(path|gg_real_clis_path)=.*$/is;
export const guardPathMasked = (argument: string): string =>
  argument.replace(GUARD_KEY, (_whole, name: string) => `shell_environment_policy.set.${name.toUpperCase()}="<path>"`);
export function guardPathsMasked(value: unknown): unknown {
  if (typeof value === 'string') return guardPathMasked(value);
  if (Array.isArray(value)) return value.map(guardPathsMasked);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      GUARD_NAME.test(key) && typeof child === 'string' ? '<path>' : guardPathsMasked(child),
    ]),
  );
}

// Each file in a worktree by its path with forward slashes, git's own files left out.
export function filesOf(worktree: string): Map<string, string> {
  const paths = (readdirSync(worktree, { recursive: true }) as string[]).filter(
    (path) => !/^(?:\.git|node_modules)(?:[\\/]|$)/.test(path) && statSync(join(worktree, path)).isFile(),
  );
  return new Map(
    paths.map((path) => [
      relative(worktree, join(worktree, path)).split(sep).join('/'),
      readFileSync(join(worktree, path), 'utf8'),
    ]),
  );
}

// What a call changed: each file it added or changed, with its content, and each it deleted, as null.
export function changesOf(before: Map<string, string>, after: Map<string, string>): Record<string, string | null> {
  const changed = [...after].filter(([path, text]) => before.get(path) !== text);
  const deleted = [...before.keys()].filter((path) => !after.has(path)).map((path) => [path, null]);
  return Object.fromEntries([...changed, ...deleted]);
}
