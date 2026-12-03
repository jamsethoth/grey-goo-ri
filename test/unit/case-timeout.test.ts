import { before, describe, it, run, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as caseTimeout from '../support/case-timeout.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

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
  const defaultImport = 'data:text/javascript,import nodeTest from "node:test"';
  await assert.rejects(import(defaultImport), /default/);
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
