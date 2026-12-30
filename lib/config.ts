import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as jsonc from 'jsonc-parser';
import * as jsonValue from './json-value.ts';
import type * as model from './model.ts';
import type * as runContext from './run-context.ts';
import * as procedures from './procedures.ts';
import * as referencePaths from './reference-paths.ts';
import * as report from './validate/report.ts';

// Each Harness's settings for the example's Agents, which gg init --harness writes.
export const EXAMPLES_DIRECTORY = fileURLToPath(new URL('../examples/', import.meta.url));
// The Harnesses gg init --harness takes: one for each file in examples/.
export const exampleHarnesses = (): string[] =>
  readdirSync(EXAMPLES_DIRECTORY)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort();

// Each file a source's gg.json names, by that name: its text and the hash the Config Hash takes of it.
export type SourceFiles = Record<string, { bytes: string; hash: string }>;
// One source's gg.json as read.
export type Source = Record<string, unknown>;
// The two sources gg reads, the repository's .agents/gg/ and the user's GG_HOME, where each gg.json is, and the files
// each names, read beside it, so no key of gg's own shadows one the person wrote (#438). Nothing merges between them
// (ADR 0022).
export interface Configuration {
  repository: Source;
  user: Source;
  repositoryFile: string;
  userFile: string;
  files: { repository: SourceFiles; user: SourceFiles };
}
// The settings a Run reads, from the repository contract and the user's machine settings, once both are checked.
export interface Settings {
  labelPrefix: string;
  baseBranch: string;
  worktreeRoot: string;
  maxParallel: number;
  commands: Record<string, string>;
  testPaths: string[];
  approvers?: string[];
  // Whether every Approver's comments on a Ticket reach its Agents, not only those by the login gg runs under.
  approverComments?: boolean;
}

export const repositoryDirectory = (repoRoot: string): string => join(repoRoot, '.agents', 'gg');
// One variable moves a person's whole setup, as the agent CLIs' own home variables do (Q19).
export const userDirectory = (environment: NodeJS.ProcessEnv = process.env, home = homedir()): string =>
  environment.GG_HOME || join(home, '.agents', 'gg');
export const configFile = (directory: string): string => join(directory, 'gg.json');

// The one hash gg takes of bytes or text: file hashes, the Config Hash, body hashes and digests.
export const sha256 = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// JSON.parse keeps the last of two equal keys, so a gg.json is scanned for them once it parses (ADR 0013).
function duplicateKey(text: string): string | null {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g) ?? [];
  const open: (Set<string> | null)[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === '{') open.push(new Set());
    else if (token === '[') open.push(null);
    else if (token === '}' || token === ']') open.pop();
    else if (tokens[index + 1] === ':') {
      const key = String(JSON.parse(token));
      // Text that parses as JSON has a key followed by a colon only inside an object.
      const keys = open.at(-1) as Set<string>;
      if (keys.has(key)) return key;
      keys.add(key);
    }
  }
  return null;
}

// The first error in `text` as `line:column: invalid JSON, <what was expected>`, or null if jsonc-parser finds none.
// V8's own message names no position for an early end or a trailing comma, and quotes the gg.json's text, line breaks
// and all. jsonc-parser only locates the error: it never throws, and it sets a prototype from a "__proto__" key, so
// JSON.parse alone decides what a gg.json holds.
function jsonError(text: string): string | null {
  let found: string | null = null;
  // jsonc-parser gives an error's code, offset and length, then its line and column.
  const onError = (code: jsonc.ParseErrorCode, ...[, , line, column]: number[]) => {
    const expected = jsonc
      .printParseErrorCode(code)
      .replace(/[A-Z]/g, (letter, index) => `${index ? ' ' : ''}${letter.toLowerCase()}`);
    found ??= `${line + 1}:${column + 1}: invalid JSON, ${expected}`;
  };
  jsonc.visit(text, { onError }, { disallowComments: true, allowTrailingComma: false, allowEmptyContent: false });
  return found;
}

// Syntax errors and duplicate keys are load errors, since nothing can be read past them (D7).
function readConfigFile(file: string): Record<string, unknown> {
  const text = readFileSync(file, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    const where = jsonError(text);
    throw new Error(where ? `${file}:${where}` : `${file}: ${(err as Error).message}`);
  }
  const key = duplicateKey(text);
  if (key !== null) throw new Error(`${file}: key "${key}" appears twice in one object`);
  if (!referencePaths.isRecord(json)) throw new Error(`${file}: a gg.json must be a JSON object`);
  return json;
}

const values = (value: unknown): unknown[] => (referencePaths.isRecord(value) ? Object.values(value) : []);
const field = (value: unknown, key: string): unknown => (referencePaths.isRecord(value) ? value[key] : undefined);

// The file names a gg.json declares, each once: an Agent's or inline Vertex's Persona, and each Procedure's files.
const declaredFiles = (json: Record<string, unknown>): string[] => [
  ...new Set([
    ...values(json.agents).flatMap((agent) => procedures.filesAt('agent', agent)),
    ...values(json.flows).flatMap((flow) =>
      values(field(field(flow, 'ticket'), 'vertices')).flatMap((vertex) => procedures.filesAt('agent', vertex)),
    ),
    ...values(json.procedures).flatMap(procedures.procedureFiles),
  ]),
];

// A source's gg.json and each file it names, read beside it; a source with no gg.json is empty, and its required
// settings are Problems, not a load error.
function readSource(file: string): { json: Source; files: SourceFiles } {
  if (!existsSync(file)) return { json: {}, files: {} };
  const json = readConfigFile(file);
  // Built from entries, so a file such as __proto__ loads like any other (#174).
  const files = declaredFiles(json).map((name) => {
    let bytes;
    try {
      bytes = readFileSync(resolve(dirname(file), name), 'utf8');
    } catch (err) {
      const { code, message } = err as NodeJS.ErrnoException;
      throw new Error(`${file} names file ${JSON.stringify(name)}, which cannot be read (${code ?? message})`);
    }
    return [name, { bytes, hash: sha256(bytes) }];
  });
  return { json, files: Object.fromEntries(files) };
}

// The repository's .agents/gg/ and the user's directory, each whole: nothing merges (ADR 0022).
export function loadSources(repoRoot: string, directory = userDirectory()): Configuration {
  const repositoryFile = configFile(repositoryDirectory(repoRoot));
  const userFile = configFile(directory);
  const repository = readSource(repositoryFile);
  const user = readSource(userFile);
  return {
    repository: repository.json,
    user: user.json,
    repositoryFile,
    userFile,
    files: { repository: repository.files, user: user.files },
  };
}

// A file a source named, by that name (loadSources's `files`).
export function namedFile(files: unknown, name: unknown): string {
  if (!referencePaths.isRecord(files) || !Object.hasOwn(files, name as string))
    throw new Error(`no source names file ${JSON.stringify(name)}`);
  return (files as SourceFiles)[name as string]!.bytes;
}
// The files a source named, each by bytes and hash, as namedFile finds it.
export const namedFiles = (files: unknown, names: string[]): SourceFiles =>
  Object.fromEntries(
    names.map((name) => [name, { bytes: namedFile(files, name), hash: (files as SourceFiles)[name]!.hash }]),
  );

// Sorted keys at every depth, so the hash ignores key order.
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortedKeys(object[key])]),
  );
}

// A Map has no keys to sort and would hash as {} in silence, so the hash takes only what a save takes: the model's
// toJson gives the JSON to hash (#174).
export function hashOf(value: unknown): string {
  return sha256(JSON.stringify(sortedKeys(jsonValue.checked(value, 'the value to hash'))));
}

// What a Pinned Configuration holds.
export interface PinnedConfiguration {
  flow: model.ResolvedFlowJson;
  files: SourceFiles;
  harnesses: Record<string, jsonValue.JsonValue>;
  launchProfile?: Record<string, PinnedLaunchProfile> | null;
  commands: Settings['commands'];
  testPaths: string[];
  approvers?: string[];
}

// What the Config Hash pins of each Harness a Flow's Agents use: its launch profile's name and version, null when it
// declares none, and its confinement (request 3.2, 3.7; #428 Q2 A).
export interface PinnedLaunchProfile {
  name: string | null;
  version: number | null;
  confinement: string | null;
}

// A Resolved Flow's Pinned Configuration: the files it uses, the repository contract's settings, and the launch profile
// of only the Harnesses its Agents and the fallbacks they reach use, so another Harness's profile never moves its hash
// (#428 Q2 A, #611). Preflight has refused an Agent whose Harness is not registered.
export function pinnedConfiguration({
  flow,
  files,
  settings,
  harnesses,
}: {
  flow: model.ResolvedFlowJson;
  files: SourceFiles;
  settings: Settings;
  harnesses: Record<string, unknown>;
}): PinnedConfiguration {
  const used = Object.values(flow.ticket.vertices).flatMap(({ agent, fallbacks = {} }) =>
    agent ? [agent, ...Object.values(fallbacks)].map(({ harness }) => harness) : [],
  );
  const launchProfile = Object.fromEntries(
    used.map((harnessName): [string, PinnedLaunchProfile] => [
      harnessName,
      launchEntry(harnesses[harnessName] as runContext.Harness),
    ]),
  );
  const { commands, testPaths, approvers } = settings;
  return { flow, files, harnesses: {}, launchProfile, commands, testPaths, approvers };
}

// A saved Pinned Configuration's launch profile entry for one Harness, read from its parsed JSON unchecked: the launch
// hold compares it whole, and the cut-off call's Event names it only when isLaunchEntry accepts it (#504 D5 A).
export function pinnedEntry(pinned: unknown, harness: string): unknown {
  if (typeof pinned !== 'object' || pinned === null || !('launchProfile' in pinned)) return undefined;
  const { launchProfile } = pinned;
  if (typeof launchProfile !== 'object' || launchProfile === null) return undefined;
  return Object.entries(launchProfile).find(([name]) => name === harness)?.[1];
}

const textOrNull = (value: unknown) => value === null || typeof value === 'string';
// An entry as launchEntry builds it; gg saves no other, so another is a State Database edited by hand.
export function isLaunchEntry(entry: unknown): entry is PinnedLaunchProfile {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'name' in entry &&
    'version' in entry &&
    'confinement' in entry &&
    // launchEntry gives a profile's name and version together, or neither (#504 m1)
    ((entry.name === null && entry.version === null) ||
      (typeof entry.name === 'string' && typeof entry.version === 'number')) &&
    textOrNull(entry.confinement)
  );
}

// One Harness's entry in the Pinned Configuration's launch profile: what the Config Hash pins of how it launches.
export function launchEntry(harness: runContext.Harness): PinnedLaunchProfile {
  const { name = null, version = null } = harness.launchProfile ?? {};
  // A Harness with no Capabilities (a stub module) pins a null confinement, as one with no profile pins a null name,
  // so a resume whose snapshot names one, which preflight does not check, meets no TypeError here or in the Action
  // Event's profile (#428 D5, D6, #481).
  return { name, version, confinement: harness.capabilities?.confinement ?? null };
}

// What an Execution runs under: a Pinned Configuration, its Resolved Flow in memory and its Config Hash, one value so
// what runs is what was hashed (#369). gg run's pin is its only builder; a test gives a hash of its own.
export interface Pinned {
  configuration: PinnedConfiguration;
  flow: model.ResolvedFlow;
  hash: string;
}

// The Pinned Configuration's hash: the Resolved Flow and every file it uses by name, never by path (no install path
// enters it).
export function configHash({
  flow,
  files,
  harnesses,
  launchProfile = null,
  commands,
  testPaths,
  approvers,
}: PinnedConfiguration): string {
  return hashOf({ flow, files, harnesses, launchProfile, commands, testPaths, approvers });
}
