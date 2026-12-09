import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as shipped from '../../lib/harnesses/shipped.ts';
import * as interpreter from '../../lib/interpreter.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// Documents agents read for today's paths. An ADR or a docs/research record is dated: it names paths as they were.
const LIVING_DOCUMENTS = [
  'AGENTS.md',
  'GLOSSARY.md',
  'README.md',
  'docs/adr/0014-procedures-are-data.md',
  'docs/interfaces/harness.md',
  'docs/layout.md',
  'docs/library-survey.md',
  'docs/requests/node-harness-dag.md',
  'docs/testing.md',
];
// A path from the repository root, so not node_modules/eslint/bin/eslint.js or another project's src/lib/x.ts.
const CODE_PATH = /(?<![\w/.-])(?:lib|bin|scripts)\/[\w/.-]*\.(?:[cm]?js|ts)\b/g;
const codePathsIn = (text: string) => [...text.matchAll(CODE_PATH)].map((match) => match[0]);

test('a living document names only code files that exist', () => {
  assert.deepEqual(
    codePathsIn('See `lib/gone.mjs:12`, bin/gg.ts. Then node_modules/eslint/bin/eslint.js, src/lib/a.ts'),
    ['lib/gone.mjs', 'bin/gg.ts'],
  );
  const named = LIVING_DOCUMENTS.flatMap((document) =>
    codePathsIn(readFileSync(root + document, 'utf8')).map((path) => `${document}: ${path}`),
  );
  assert.ok(named.includes('AGENTS.md: lib/paths.ts'), 'the documents are read');
  assert.ok(named.includes('docs/layout.md: lib/paths.ts'), "the layout table's rows are read");
  assert.deepEqual(
    named.filter((line) => !existsSync(root + line.split(': ')[1])),
    [],
    'name the file as it is today',
  );
});

// An agent that adds a module adds its row, and gg discards the work of one that changes a Protected File (#669).
test('the layout table is in one document, which is not a Protected File', () => {
  const holdsRows = LIVING_DOCUMENTS.filter((document) =>
    /^\| `lib\/[^`]+` \|/m.test(readFileSync(root + document, 'utf8')),
  );
  assert.deepEqual(holdsRows, ['docs/layout.md']);
  const covering = interpreter
    .protectedFiles(shipped.HARNESSES)
    .filter((path) => holdsRows.some((document) => document.startsWith(path)));
  assert.deepEqual(covering, [], 'no Protected File covers it');
});

// The reviewers and QA hold a change to AGENTS.md's rules, so the rule on rows stays where they read it (#669).
test("AGENTS.md's Layout section links docs/layout.md and says every file under lib needs a row", () => {
  const agents = readFileSync(root + 'AGENTS.md', 'utf8');
  const section = (/^## Layout$([\s\S]*?)^## /m.exec(agents)?.[1] ?? '').replace(/\s+/g, ' ');
  // Only the start of a section still holding the table, so a failure is readable.
  assert.match(section.slice(0, 600), /\]\(docs\/layout\.md\)/);
  assert.match(section.slice(0, 600), /\bevery file under `lib\/` needs a row\b/i);
});

// #431 amended these documents to what gg builds; each phrase is wording it replaced, which must not come back.
const AMENDED_DOCUMENTS = ['GLOSSARY.md', 'docs/adr/0014-procedures-are-data.md', 'docs/requests/node-harness-dag.md'];
const SUPERSEDED_WORDING = [
  'back edge',
  'gg init` creates the labels',
  'every terminated attempt,',
  'at action end',
  'labels the flow references missing',
  'about 10 min',
  'default about 60',
];
// Lower case, each run of whitespace one space: a rewrapped or capitalised phrase is still found.
const supersededIn = (text: string) => {
  const words = text.replace(/\s+/g, ' ').toLowerCase();
  return SUPERSEDED_WORDING.filter((phrase) => words.includes(phrase));
};

test('a superseded phrase is found across a line break and in capitals', () => {
  const rewrapped = SUPERSEDED_WORDING.map((phrase) => phrase.replaceAll(' ', '\r\n  ').toUpperCase()).join('\n');
  assert.deepEqual(supersededIn(rewrapped), SUPERSEDED_WORDING);
});

for (const document of AMENDED_DOCUMENTS) {
  test(`${document} holds no wording #431 superseded`, () => {
    assert.deepEqual(supersededIn(readFileSync(root + document, 'utf8')), []);
  });
}

// T8's wiring, which #498 changed: a fix's test files come from each Finding's `testFile`, not from its `file`.
const T8_DOCUMENTS = [
  'docs/requests/node-harness-dag.md',
  'docs/research/user-defined-procedures-decisions.md',
  'docs/research/user-defined-procedures-example-flow.md',
];
// A line that wires a fix's test files with `pick`: it names testFiles or T8.
const t8PicksIn = (text: string) =>
  text.split('\n').filter((line) => /\bpick: /.test(line) && /\btestFiles\b|\bT8\b/.test(line));

test("each design document that wires T8 picks the Finding's testFile", () => {
  const picks = T8_DOCUMENTS.flatMap((document) =>
    t8PicksIn(readFileSync(root + document, 'utf8')).map((line) => `${document}: ${line.trim()}`),
  );
  assert.equal(picks.length, 4, `the four wiring lines are found: ${picks.join('\n')}`);
  assert.deepEqual(
    picks.filter((line) => !line.includes('pick: testFile')),
    [],
  );
});

// #659: gg adds nothing to a Windows command line to find a missing command, and the documents say what follows.
const CANNOT_TELL = /on Windows,? gg cannot tell a missing command from one that exits with 1\b/i;
const oneLine = (document: string) => readFileSync(root + document, 'utf8').replace(/\s+/g, ' ');

test("the request's section 3.4 says that on Windows gg cannot tell a missing command from an exit with 1", () => {
  const rule = /A failed Check that the claimed token requires starts a recovery.*?(?=An `await-approval` Action's)/;
  const recovery = rule.exec(oneLine('docs/requests/node-harness-dag.md'))?.[0] ?? '';
  assert.match(recovery, /exit other than 127/, 'the recovery rule of section 3.4 is found');
  assert.match(recovery, CANNOT_TELL);
  assert.doesNotMatch(recovery, /9009|parentheses/, 'gg adds no test of the error level to the line');
});

test('the decisions say that on Windows gg cannot tell a missing command from an exit with 1', () => {
  // Only whether the sentence is there, so a failure does not print the document.
  assert.ok(CANNOT_TELL.test(oneLine('docs/research/user-defined-procedures-decisions.md')), String(CANNOT_TELL));
});

test("the request's fix Procedure frees the test files the Findings' testFile fields name", () => {
  const request = readFileSync(root + 'docs/requests/node-harness-dag.md', 'utf8');
  const fix = /^- `fix`:[\s\S]*?(?=^- `)/m.exec(request)?.[0] ?? '';
  assert.match(fix, /`tests: named`/, 'the fix bullet is found');
  assert.match(fix, /`testFile`/);
});
