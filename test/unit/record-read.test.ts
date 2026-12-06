import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type * as recordJson from '../../lib/record-json.ts';
import * as recordRead from '../../lib/record-read.ts';
import * as recordReadVisit from '../../lib/record-read-visit.ts';
import type * as recordReadNode from '../../lib/record-read-node.ts';
import type * as commandCleanup from '../../lib/command-cleanup.ts';
import type * as events from '../../lib/events.ts';
import type * as integrity from '../../lib/integrity.ts';
import type * as visit from '../../lib/visit.ts';
import type * as writeAhead from '../../lib/write-ahead.ts';
import type * as sameType from '../support/same-type.ts';
import * as typeShape from '../support/type-shape.ts';

// The record types are the one declaration of a row (#402): tsc holds each reader to its type both ways, and the row's
// paths are read from the types.

type ValueOf<Reader> = Reader extends recordReadNode.Read<infer Value> ? Value : never;
const same = <First, Second>(holds: sameType.Same<First, Second>) => holds;

// Every reader the record modules export, held by tsc to the type it reads.
const READERS = {
  executionRecord: same<ValueOf<typeof recordRead.executionRecord>, recordJson.ExecutionRecordJson>(true),
  epicRecord: same<ValueOf<typeof recordRead.epicRecord>, recordJson.EpicRecordJson>(true),
  ruleIdentity: same<ValueOf<typeof recordReadVisit.ruleIdentity>, visit.RuleIdentity>(true),
  historyItem: same<ValueOf<typeof recordReadVisit.historyItem>, visit.HistoryItem>(true),
  worktreeSnapshot: same<ValueOf<typeof recordReadVisit.worktreeSnapshot>, integrity.WorktreeSnapshot>(true),
  untrackedFiles: same<ValueOf<typeof recordReadVisit.untrackedFiles>, integrity.UntrackedFiles>(true),
  integrityBaseline: same<ValueOf<typeof recordReadVisit.integrityBaseline>, integrity.IntegrityBaseline>(true),
  savedCleanup: same<ValueOf<typeof recordReadVisit.savedCleanup>, commandCleanup.SavedCleanup>(true),
  visitState: same<ValueOf<typeof recordReadVisit.visitState>, recordJson.VisitStateJson>(true),
  configurationSnapshot: same<ValueOf<typeof recordReadVisit.configurationSnapshot>, visit.ConfigurationSnapshot>(true),
  actionOutput: same<ValueOf<typeof recordReadVisit.actionOutput>, visit.ActionOutput>(true),
  usage: same<ValueOf<typeof recordReadVisit.usage>, events.Usage>(true),
  callEvidence: same<ValueOf<typeof recordReadVisit.callEvidence>, writeAhead.CallEvidence>(true),
  cutOffAgent: same<ValueOf<typeof recordReadVisit.cutOffAgent>, writeAhead.CutOffAgent>(true),
  takenEntry: same<ValueOf<typeof recordReadVisit.takenEntry>, writeAhead.TakenEntry>(true),
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Fixture {
  execution: { [key: string]: Json };
  variants: Record<string, Json[]>;
  epic: { [key: string]: Json };
}
const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/record-rows.json', import.meta.url), 'utf8')) as Fixture;

const shapes = new typeShape.TypeShapes();
const EXECUTION = shapes.shapeOf('lib/record-json.ts', 'ExecutionRecordJson');
const EPIC = shapes.shapeOf('lib/record-json.ts', 'EpicRecordJson');

// The Execution Record's rows a full fixture gives: the row itself, then one row per variant at its path.
function executionRows(): Json[] {
  const rows: Json[] = [FIXTURE.execution];
  for (const [path, values] of Object.entries(FIXTURE.variants))
    for (const value of values) {
      const row = structuredClone(FIXTURE.execution);
      const segments = path.split('.');
      let parent: Json = row;
      for (const segment of segments.slice(0, -1)) parent = (parent as Record<string, Json>)[segment];
      (parent as Record<string, Json>)[segments.at(-1)!] = value;
      rows.push(row);
    }
  return rows;
}

const sorted = (lines: Iterable<string>) => [...new Set(lines)].sort();

test('every declared path is one the full fixture holds', () => {
  const held = executionRows().flatMap((row) => typeShape.paths(EXECUTION, { held: row }));
  assert.deepEqual(sorted(held), sorted(typeShape.paths(EXECUTION)), 'the Execution Record');
  assert.deepEqual(
    sorted(typeShape.paths(EPIC, { held: FIXTURE.epic })),
    sorted(typeShape.paths(EPIC)),
    'the Epic Record',
  );
});

test('every union form in the declared paths is named by its type or its tag', () => {
  const forms = [...typeShape.paths(EXECUTION), ...typeShape.paths(EPIC)].flatMap((line) =>
    [...line.split(':')[0].matchAll(/<([^>]+)>/g)].map(([, name]) => name),
  );
  assert.ok(forms.length > 20, `${forms.length} forms`);
  assert.deepEqual(sorted(forms.filter((name) => !/^(\w+\.\w+|\w+=[\w-]+|[\w[\]]+\[\])$/.test(name))), []);
});

test('a path names the type that declares its key, and an open object names its other keys', () => {
  const lines = typeShape.paths(EXECUTION);
  for (const line of [
    'cursor.vertex: string (record.Cursor)',
    'configurationSnapshot.inputs.*.vertex: string | null (visit.VertexInput)',
    'configurationSnapshot.agent.*: JsonValue (model.Agent)',
    'outputs[].value.evidence.*: JsonValue',
  ])
    assert.ok(lines.includes(line), line);
});

test('every reader the record modules export has a check', () => {
  const exported = [recordRead, recordReadVisit].flatMap((module) =>
    Object.entries(module)
      .filter(([name, value]) => typeof value === 'function' && name !== 'RowFieldError')
      .map(([name]) => name),
  );
  assert.ok(exported.includes('executionRecord'), 'the readers are found');
  assert.deepEqual(Object.keys(READERS).sort(), exported.sort());
});

// A program of the repository with files' text replaced, for the type checker to judge.
function plantedProgram(rootFile: string, replaced: Record<string, string>) {
  const host = ts.createCompilerHost(typeShape.configured.options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    Object.hasOwn(replaced, fileName)
      ? ts.createSourceFile(fileName, replaced[fileName], languageVersion)
      : getSourceFile(fileName, languageVersion, ...rest);
  const program = ts.createProgram([rootFile], typeShape.configured.options, host);
  return { program, file: program.getSourceFile(rootFile)! };
}
const errorLines = (program: ts.Program, file: ts.SourceFile) =>
  program
    .getSemanticDiagnostics(file)
    .map((diagnostic) => file.getLineAndCharacterOfPosition(diagnostic.start!).line + 1);

// A reader's source with each `[from, to]` replaced, each `from` a text the source holds.
function changed(file: string, ...replacements: [string, string][]) {
  const path = `${typeShape.root}${file}`;
  let text = readFileSync(path, 'utf8');
  for (const [from, to] of replacements) {
    assert.ok(text.includes(from), `${file} holds ${from}`);
    text = text.replace(from, to);
  }
  return { [path]: text };
}

test('a declaration with a key its type lacks fails the type check', () => {
  const testFile = `${typeShape.root}test/unit/record-read.test.ts`;
  const { program, file } = plantedProgram(testFile, {
    // The Terminal Stop reads a key its type lacks, and the Epic Record leaves out one its type has.
    ...changed(
      'lib/record-read.ts',
      ["  held: flag(field('held')),", "  held: flag(field('held')),\n  more: 1,"],
      ["  planDecision: json(field('planDecision')),\n", ''],
    ),
  });
  const lineOf = (key: string) => file.text.split('\n').findIndex((line) => line.startsWith(`  ${key}: same<`)) + 1;
  assert.deepEqual(errorLines(program, file), [lineOf('executionRecord'), lineOf('epicRecord')]);
});

test('tsc tells a reader from its record type by a key, either way, at every object the type declares', () => {
  const objects = typeShape.objectPaths(EXECUTION);
  assert.ok(objects.length > 50, `${objects.length} objects`);
  const pathType = (segments: string[]) => `[${segments.map((segment) => `'${segment}'`).join(', ')}]`;
  const planted = `${typeShape.root}test/unit/planted-record-check.ts`;
  const lines = [
    "import type * as recordJson from '../../lib/record-json.ts';",
    "import type * as recordRead from '../../lib/record-read.ts';",
    "import type * as recordReadNode from '../../lib/record-read-node.ts';",
    "import type * as sameType from '../support/same-type.ts';",
    'type Read = typeof recordRead.executionRecord extends recordReadNode.Read<infer Value> ? Value : never;',
    'type Declared = recordJson.ExecutionRecordJson;',
    'export const unchanged: sameType.Same<Read, Declared> = true;',
    ...objects.flatMap((segments, i) => [
      `export const extra${i}: sameType.Same<sameType.KeyAddedAt<Read, ${pathType(segments)}>, Declared> = true;`,
      `export const missing${i}: sameType.Same<Read, sameType.KeyAddedAt<Declared, ${pathType(segments)}>> = true;`,
    ]),
  ];
  const { program, file } = plantedProgram(planted, { [planted]: lines.join('\n') });
  const failing = new Set(errorLines(program, file));
  const first = lines.indexOf('export const unchanged: sameType.Same<Read, Declared> = true;') + 1;
  assert.ok(!failing.has(first), 'the reader and its type are the same');
  const missed = objects.flatMap((segments, i) =>
    [first + 1 + 2 * i, first + 2 + 2 * i]
      .filter((line) => !failing.has(line))
      .map((line) => `${line % 2 === (first + 1) % 2 ? 'extra' : 'missing'} key at ${segments.join('.') || 'the row'}`),
  );
  assert.deepEqual(missed, []);
});

const USAGE = {
  inputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
  costUsd: 0.1,
  peakContextTokens: 1,
  turns: 1,
  toolCalls: 1,
  compactions: 0,
};
// The full fixture's row with one edit: `edit` is given the row's first session, first reset intent's payload and
// first-Attempt baseline.
function edited(edit: (parts: { session: Json; reset: Json; baseline: Json }) => void): Json {
  const row = structuredClone(FIXTURE.execution) as Record<string, Json> & {
    sessions: Record<string, Json>;
    writeAheadLog: { effect: Json; payload: Json }[];
    visitState: { firstAttemptBaseline: Json };
  };
  const reset = row.writeAheadLog.find(
    (entry) => entry.effect === 'reset' && JSON.stringify(entry.payload).includes('"untracked"'),
  );
  edit({
    session: Object.values(row.sessions)[0]!,
    reset: reset!.payload,
    baseline: row.visitState.firstAttemptBaseline,
  });
  return row;
}
const reads = (row: Json) => () => recordRead.executionRecord({ value: row, path: '' });

// The frozen version 1 holds what gg writes (#23, Clarify Q2 B, Q3 A, Q5 A): a closed Usage with an optional
// costBasis, a link with its kind, and none of the shapes a reset intent saved before #144.
test('a row of a shape version 1 leaves out is refused', () => {
  const refused: Record<string, (parts: { session: Json; reset: Json; baseline: Json }) => void> = {
    'a Usage key outside USAGE_FIELDS': ({ session }) =>
      Object.assign(session as object, { cumulativeUsage: { ...USAGE, bogus: 1 } }),
    'a Usage missing a USAGE_FIELDS key': ({ session }) =>
      Object.assign(session as object, { cumulativeUsage: { inputTokens: 1 } }),
    'a costBasis outside its closed set': ({ session }) =>
      Object.assign(session as object, { cumulativeUsage: { ...USAGE, costBasis: 'guessed' } }),
    'a link without its kind': ({ baseline }) =>
      Object.assign((baseline as { untracked: object }).untracked, { link: { link: '../elsewhere' } }),
    "a reset's within as a list of pathspecs": ({ reset }) =>
      Object.assign((reset as { untracked: object }).untracked, { within: [':(glob)**/*.js'] }),
    "a reset's pathspecs": ({ reset }) =>
      Object.assign((reset as { untracked: object }).untracked, { pathspecs: ['a'] }),
    "a reset's left without its index": ({ reset }) => delete (reset as { left: { index?: Json } }).left.index,
  };
  const accepted = Object.entries(refused).filter(([, edit]) => {
    try {
      reads(edited(edit))();
      return true;
    } catch (err) {
      if (!(err instanceof recordRead.RowFieldError)) throw err;
      return false;
    }
  });
  assert.deepEqual(
    accepted.map(([name]) => name),
    [],
  );
});

test('a closed Usage may name its costBasis, reported, priced or null', () => {
  for (const costBasis of ['reported', 'priced', null]) {
    const row = edited(({ session }) => Object.assign(session as object, { cumulativeUsage: { ...USAGE, costBasis } }));
    assert.doesNotThrow(reads(row), String(costBasis));
  }
});

test("a keyed type's names line names the type that declares it", () => {
  const lines = typeShape.paths(EXECUTION);
  for (const line of [
    'configurationSnapshot.files.*: object (config.SourceFiles)',
    'sessions.*.cumulativeUsage.costBasis?: "reported" | "priced" | null (events.Usage)',
  ])
    assert.ok(lines.includes(line), line);
});
