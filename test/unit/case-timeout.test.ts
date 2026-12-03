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

const keyOf = (property: ts.ObjectLiteralElementLike) =>
  ts.isSpreadAssignment(property) ? undefined : property.name.getText();

const calleeName = (call: ts.CallExpression) => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
};

// Where a case's options go: a node:test call's argument, or a declaration of options alone that a case later takes.
const isCaseOptions = (object: ts.ObjectLiteralExpression) => {
  if (!object.properties.every((property) => OPTION_KEYS.has(keyOf(property) ?? 'timeout'))) return false;
  let parent = object.parent;
  while (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isParenthesizedExpression(parent))
    parent = parent.parent;
  if (ts.isCallExpression(parent)) return TEST_FUNCTIONS.has(calleeName(parent) ?? '');
  return ts.isVariableDeclaration(parent);
};

// Each case timeout in `text` that is not the shared one, as `<path>:<line>: <value>`. A todo case is expected not to
// pass, such as an inner case timed out on purpose, whose timeout is its subject rather than its bound.
const literalCaseTimeouts = (path: string, text: string) => {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && isCaseOptions(node)) {
      const keys = node.properties.map(keyOf);
      const timeout = node.properties.find(
        (property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property) && keyOf(property) === 'timeout',
      );
      const value = timeout?.initializer.getText() ?? '';
      if (timeout !== undefined && !keys.includes('todo') && !/\bCASE_TIMEOUT_MS$/.test(value)) {
        const line = source.getLineAndCharacterOfPosition(timeout.getStart()).line + 1;
        found.push(`${path}:${line}: ${value}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

test("the case timeout scan flags a timeout other than the shared one in a case's options, wherever declared", () => {
  const samples = [
    "test('a', { timeout: 120_000 }, () => {});",
    "await t.test('a', { timeout: 10_000 }, () => {});",
    'const CASE = { timeout: 300_000 };',
    'export const TABLE = { ...CASE, skip: false, timeout: 60_000 } as const;',
    "describe('a', { timeout: 2 * 60_000 }, () => {});",
    'before(() => {}, { timeout: LIMIT });',
    "it('a', {\n  timeout: 5,\n}, () => {});",
  ];
  assert.deepEqual(literalCaseTimeouts('sample.ts', samples.join('\n')), [
    'sample.ts:1: 120_000',
    'sample.ts:2: 10_000',
    'sample.ts:3: 300_000',
    'sample.ts:4: 60_000',
    'sample.ts:5: 2 * 60_000',
    'sample.ts:6: LIMIT',
    'sample.ts:8: 5',
  ]);
});

test("the case timeout scan passes the shared timeout, a todo case's own, and a timeout that is not a case's", () => {
  const samples = [
    'const CASE = { timeout: caseTimeout.CASE_TIMEOUT_MS };',
    "test('a', { ...CASE, skip: 'x' }, () => {});",
    "test('a', { timeout: caseTimeout.CASE_TIMEOUT_MS }, () => {});",
    "await t.test('a', { timeout: 50, todo: 'times out on purpose' }, () => {});",
    "spawnSync(command, args, { encoding: 'utf8', timeout: 30_000 });",
    'spawnSync(command, args, { timeout: 30_000 });',
    'assert.deepEqual(row, { timeout: 60_000 });',
    'const none = { transient: 0, timeout: 0 };',
    'const policy = { retries: { ...none, timeout: 1 } };',
  ];
  assert.deepEqual(literalCaseTimeouts('sample.ts', samples.join('\n')), []);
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
