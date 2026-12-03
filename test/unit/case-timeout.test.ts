import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as caseTimeout from '../support/case-timeout.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// node:test's functions and hooks, each of which takes an options object with a timeout.
const TEST_FUNCTIONS = new Set(['test', 'it', 'describe', 'suite', 'before', 'after', 'beforeEach', 'afterEach']);
// node:test's option keys: an object of these alone, declared on its own, is a case's options (a file's CASE).
const OPTION_KEYS = new Set(['timeout', 'skip', 'todo', 'only', 'concurrency', 'signal', 'plan']);

// A property's key as the object holds it, in any form a test can write: `timeout`, `'timeout'`, `['timeout']`.
const keyOf = (property: ts.ObjectLiteralElementLike) => {
  if (ts.isSpreadAssignment(property)) return undefined;
  const name = ts.isComputedPropertyName(property.name) ? property.name.expression : property.name;
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : name.getText();
};

// test(...), t.test(...), test.skip(...): a call whose callee, or the root it is reached from, is node:test's.
const isTestCall = (call: ts.CallExpression) => {
  let callee = call.expression;
  while (ts.isPropertyAccessExpression(callee)) {
    if (TEST_FUNCTIONS.has(callee.name.text)) return true;
    callee = callee.expression;
  }
  return ts.isIdentifier(callee) && TEST_FUNCTIONS.has(callee.text);
};

// Where a case's options go: a node:test call's argument, whatever its keys, or options alone declared or assigned
// for a case to take.
const isCaseOptions = (object: ts.ObjectLiteralExpression) => {
  let parent = object.parent;
  while (
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isConditionalExpression(parent)
  )
    parent = parent.parent;
  if (ts.isCallExpression(parent)) return isTestCall(parent);
  if (!object.properties.every((property) => OPTION_KEYS.has(keyOf(property) ?? 'timeout'))) return false;
  return (
    ts.isVariableDeclaration(parent) ||
    (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
};

// The shared timeout, named exactly: `CASE_TIMEOUT_MS` or `<module>.CASE_TIMEOUT_MS`, nothing computed from it.
const isSharedTimeout = (value: ts.Expression) =>
  (ts.isIdentifier(value) && value.text === 'CASE_TIMEOUT_MS') ||
  (ts.isPropertyAccessExpression(value) && value.name.text === 'CASE_TIMEOUT_MS');

// Each case timeout in `text` that is not the shared one, as `<path>:<line>: <value>`.
const literalCaseTimeouts = (path: string, text: string) => {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && isCaseOptions(node))
      for (const property of node.properties) {
        if (ts.isSpreadAssignment(property) || keyOf(property) !== 'timeout') continue;
        // `{ timeout }` takes a variable named timeout, never the shared constant by its name.
        const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
        if (value !== undefined && isSharedTimeout(value)) continue;
        const line = source.getLineAndCharacterOfPosition(property.getStart()).line + 1;
        found.push(`${path}:${line}: ${value?.getText() ?? property.getText()}`);
      }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

test('the case timeout scan flags a timeout other than the shared one, in any form a test can write', () => {
  const samples = [
    "test('a', { timeout: 120_000 }, () => {});",
    "await t.test('a', { timeout: 10_000 }, () => {});",
    'const CASE = { timeout: 300_000 };',
    'export const TABLE = { ...CASE, skip: false, timeout: 60_000 } as const;',
    "describe('a', { timeout: 2 * 60_000 }, () => {});",
    'before(() => {}, { timeout: LIMIT });',
    "it('a', {\n  timeout: 5,\n}, () => {});",
    "const timeout = 120_000; test('a', { timeout }, () => {});",
    "test('a', { 'timeout': 1 }, () => {});",
    "test('a', { ['timeout']: 2 }, () => {});",
    "test('a', { timeout: 0.01 * caseTimeout.CASE_TIMEOUT_MS }, () => {});",
    "await t.test('a', { timeout: 50, todo: 'times out on purpose' }, () => {});",
    "test.skip('a', { timeout: 3 }, () => {});",
    'CASE = { timeout: 4 };',
    "it('a', slow ? { timeout: 6 } : CASE, () => {});",
    "test('a', { timeout: 7, label: 'x' }, () => {});",
    "test('a', { ...{ timeout: 8 } }, () => {});",
    "test['skip']('a', { timeout: 9 }, () => {});",
    "const options = { timeout: 10, label: 'x' };",
    'const CASES = { slow: { timeout: 11 } };',
    'options.timeout = 12;',
    "options['timeout'] = 13;",
    "test('a', Object.assign({}, CASE, { timeout: 14 }), () => {});",
    'const make = () => ({ timeout: 15 });',
    'const none = { transient: 0, timeout: 0 };',
  ];
  assert.deepEqual(literalCaseTimeouts('sample.ts', samples.join('\n')), [
    'sample.ts:1: 120_000',
    'sample.ts:2: 10_000',
    'sample.ts:3: 300_000',
    'sample.ts:4: 60_000',
    'sample.ts:5: 2 * 60_000',
    'sample.ts:6: LIMIT',
    'sample.ts:8: 5',
    'sample.ts:10: timeout',
    'sample.ts:11: 1',
    'sample.ts:12: 2',
    'sample.ts:13: 0.01 * caseTimeout.CASE_TIMEOUT_MS',
    'sample.ts:14: 50',
    'sample.ts:15: 3',
    'sample.ts:16: 4',
    'sample.ts:17: 6',
    'sample.ts:18: 7',
    'sample.ts:19: 8',
    'sample.ts:20: 9',
    'sample.ts:21: 10',
    'sample.ts:22: 11',
    'sample.ts:23: 12',
    'sample.ts:24: 13',
    'sample.ts:25: 14',
    'sample.ts:26: 15',
    'sample.ts:27: 0',
  ]);
});

test("the case timeout scan passes the shared timeout, a child's limit, assertion data and listed retry data", () => {
  const samples = [
    'const CASE = { timeout: caseTimeout.CASE_TIMEOUT_MS };',
    "test('a', { ...CASE, skip: 'x' }, () => {});",
    "test('a', { timeout: caseTimeout.CASE_TIMEOUT_MS }, () => {});",
    "test('a', { timeout: CASE_TIMEOUT_MS }, () => {});",
    'options.timeout = CASE_TIMEOUT_MS;',
    "await t.test('a', { signal: cancel.signal, todo: 'cancelled on purpose' }, () => {});",
    "spawnSync(command, args, { encoding: 'utf8', timeout: 30_000 });",
    'spawnSync(command, args, { timeout: 30_000 });',
    'assert.deepEqual(row, { timeout: 60_000 });',
  ];
  assert.deepEqual(literalCaseTimeouts('sample.ts', samples.join('\n')), []);
  assert.deepEqual(literalCaseTimeouts('test/unit/outcome.test.ts', 'const none = { transient: 0, timeout: 0 };'), []);
});

const testFiles = readdirSync(`${root}test`, { recursive: true, encoding: 'utf8' })
  .map((file) => `test/${file.split('\\').join('/')}`)
  .filter((path) => path.endsWith('.ts'));

// Q2 A (#600): every timed case takes the one case timeout, so the next case written cannot bring back a fixed one.
test('no case under test/ sets a case timeout other than the shared one', () => {
  assert.ok(
    testFiles.includes('test/contract/sqlite/locks.test.ts') && testFiles.includes('test/support/case-timeout.ts'),
    'the test files are read',
  );
  assert.deepEqual(
    testFiles.flatMap((path) => literalCaseTimeouts(path, readFileSync(root + path, 'utf8'))),
    [],
    'take caseTimeout.CASE_TIMEOUT_MS from test/support/case-timeout.ts',
  );
});

// Q1 A and Q4 A (#600): the load the suite must survive, stated once, beside the one case timeout, 15 minutes.
test('docs/testing.md states the load the suite must survive once, and the case timeout it sizes', () => {
  const testing = readFileSync(`${root}docs/testing.md`, 'utf8');
  assert.equal(
    testing.match(/normal-priority work on up to three quarters of the cores/g)?.length,
    1,
    'the load is stated once',
  );
  assert.deepEqual(
    [...testing.matchAll(/(\d+)-minute case timeout/g)].map((match) => Number(match[1]) * 60_000),
    [caseTimeout.CASE_TIMEOUT_MS],
    'docs/testing.md names the case timeout test/support/case-timeout.ts holds',
  );
  assert.doesNotMatch(testing, /A wait bounded by its case's\s+timeout absorbs that/);
  assert.equal(caseTimeout.CASE_TIMEOUT_MS, 15 * 60_000, 'the shared case timeout is 15 minutes');
});
