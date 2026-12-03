import { test } from 'node:test';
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
