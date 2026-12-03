import { before, describe, it, run, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as caseTimeout from '../support/case-timeout.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// The scan fails closed: every `timeout` under test/ is a case's unless it is shown not to be, so a form the scan was
// not written against is flagged rather than passed.
// Calls whose options carry a timeout that is not a case's: a child process's limit, or data an assertion compares.
const NOT_CASE_CALLEE = /^(spawnSync|execFileSync|execSync|assert\.\w+)$/;
// Retry-policy data, whose `timeout` key is a retry class, not a limit, as `<path>: <the property's first line>`.
const NOT_CASE_SITES = new Set([
  'test/unit/outcome.test.ts: timeout: 0',
  'test/unit/outcome.test.ts: timeout: 1',
  'test/unit/agent-action.test.ts: timeout: {',
  "test/unit/validate.agents.test.ts: timeout: '1'",
]);

// A key as the object holds it, in any form a test can write: `timeout`, `'timeout'`, `['timeout']`.
const keyOf = (name: ts.PropertyName) => {
  const key = ts.isComputedPropertyName(name) ? name.expression : name;
  return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
};

// The key a property assignment writes: `x.timeout = v` or `x['timeout'] = v`.
const assignedKey = (target: ts.Expression) => {
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  if (ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression))
    return target.argumentExpression.text;
  return undefined;
};

// The shared timeout, named exactly: `CASE_TIMEOUT_MS` or `<module>.CASE_TIMEOUT_MS`, nothing computed from it.
const isSharedTimeout = (value: ts.Expression) =>
  (ts.isIdentifier(value) && value.text === 'CASE_TIMEOUT_MS') ||
  (ts.isPropertyAccessExpression(value) && value.name.text === 'CASE_TIMEOUT_MS');

// The node an object is handed to, past `as`, `satisfies` and parentheses.
const holderOf = (object: ts.Node) => {
  let parent = object.parent;
  while (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isParenthesizedExpression(parent))
    parent = parent.parent;
  return parent;
};

// Each timeout in `text` that is not the shared one and not shown to be another kind, as `<path>:<line>: <value>`.
const literalCaseTimeouts = (path: string, text: string) => {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const report = (site: ts.Node, value: ts.Expression | undefined) => {
    if (value !== undefined && isSharedTimeout(value)) return;
    if (NOT_CASE_SITES.has(`${path}: ${site.getText().split('\n')[0]}`)) return;
    const line = source.getLineAndCharacterOfPosition(site.getStart()).line + 1;
    found.push(`${path}:${line}: ${value?.getText() ?? site.getText()}`);
  };
  const visit = (node: ts.Node) => {
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && keyOf(node.name) === 'timeout') {
      const holder = holderOf(node.parent);
      if (!(ts.isCallExpression(holder) && NOT_CASE_CALLEE.test(holder.expression.getText())))
        // `{ timeout }` takes a variable named timeout, never the shared constant by its name.
        report(node, ts.isPropertyAssignment(node) ? node.initializer : undefined);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      assignedKey(node.left) === 'timeout'
    )
      report(node, node.right);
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

// The suite loads test/support/case-timeout-guard.ts, which stands in for node:test, so the check reads the timeout
// node:test receives, however a test wrote it (#600, D3 B).
test('the suite loads the case timeout guard', () => {
  assert.notEqual(
    import.meta.resolve('node:test'),
    'node:test',
    'run through node scripts/run-suite.ts, which loads the guard',
  );
});

const CASE = { timeout: caseTimeout.CASE_TIMEOUT_MS };
const KEY = 'timeout';
class SlowCase {
  timeout = 60_000;
}
class StaticCase {
  static timeout = 60_000;
}
// The 13 forms of a timeout other than the shared one that a text scan of how it is spelled let through (#600, D3).
const FORMS: Record<string, () => object> = {
  getter: () => ({
    ...CASE,
    get timeout() {
      return 60_000;
    },
  }),
  'class field': () => new SlowCase(),
  // eslint-disable-next-line @typescript-eslint/no-misused-spread -- a static field spread is the form under test
  'static field': () => ({ ...StaticCase }),
  '??=': () => {
    const options: { timeout?: number } = {};
    options.timeout ??= 60_000;
    return options;
  },
  '||=': () => {
    const options = { timeout: 0 };
    options.timeout ||= 60_000;
    return options;
  },
  '+=': () => {
    const options = { ...CASE };
    options.timeout += 1;
    return options;
  },
  "['timeout'] ??=": () => {
    const options: { timeout?: number } = {};
    options['timeout'] ??= 60_000;
    return options;
  },
  defineProperty: () => Object.defineProperty({}, 'timeout', { value: 60_000, enumerable: true }),
  'Reflect.set': () => {
    const options = {};
    Reflect.set(options, 'timeout', 60_000);
    return options;
  },
  fromEntries: () => Object.fromEntries([['timeout', 60_000]]),
  'variable key': () => ({ [KEY]: 60_000 }),
  'built key': () => ({ ['time' + 'out']: 60_000 }),
  'JSON text': () => JSON.parse('{"timeout": 60000}') as object,
};

test('the guard rejects a timeout other than the shared one in every form wherever node:test takes one', async (t) => {
  const body = () => {};
  for (const [name, form] of Object.entries(FORMS)) {
    const places = {
      test: () => test(name, form(), body),
      it: () => it(name, form(), body),
      describe: () => describe(name, form(), body),
      before: () => before(body, form()),
      't.test': () => t.test(name, form(), body),
      't.beforeEach': () => t.beforeEach(body, form()),
      run: () => run({ files: [], ...form() }),
    };
    for (const [place, declare] of Object.entries(places))
      assert.throws(declare, /CASE_TIMEOUT_MS/, `${name} via ${place}`);
  }
  // Any other route to node:test fails at load rather than passing unchecked.
  await assert.rejects(import('data:text/javascript,import nodeTest from "node:test"'), /default/);
  await t.test('the shared one passes', CASE, body);
  await t.test(
    'a getter of the shared one passes',
    {
      get timeout() {
        return caseTimeout.CASE_TIMEOUT_MS;
      },
    },
    body,
  );
});
