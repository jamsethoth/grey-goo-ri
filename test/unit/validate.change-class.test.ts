import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as exampleSource from '../support/example-source.ts';

// A change-class Check's declaration (#785): its classes, lightest first, each a name and the globs of its paths; the
// class a path that none takes is in; and, optionally, the reference path to the commit it measures from.

const DOCS = { name: 'docs', paths: ['docs/**'] };
const LOGIC = { name: 'logic', paths: [] };
// The rules the example breaks once its review runs a Check with `keys` in place of its repeat Check, and a rule
// matches on its class being `matched`.
function firedBy(keys: Record<string, unknown>, matched?: string) {
  const source = exampleSource.config();
  const classed = { id: 'repeat', do: 'check', kind: 'change-class', classes: [DOCS, LOGIC], otherwise: 'logic' };
  const declared = Object.fromEntries(
    Object.entries({ ...classed, ...keys }).filter(([, value]) => value !== undefined),
  );
  const { review } = source.procedures;
  exampleSource.putAt(review.actions, ['2'], declared);
  if (matched)
    exampleSource.putAt(
      source.procedures,
      ['review', 'passed'],
      [{ when: { 'repeat.evidence.class': matched }, outcome: 'changes' }, ...review.passed],
    );
  return exampleSource.firedRules(exampleSource.check(source).errors);
}
const CLASSED_AT = 'procedures.review.actions[2]';

test('a rule may match on a class the Check declares, and on no other', () => {
  assert.deepEqual(firedBy({ since: 'response.summary' }, 'docs'), []);
  assert.deepEqual(firedBy({}, 'dcos'), [
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    { at: 'procedures.review.passed', code: 'unreachable-row' },
  ]);
});

// What a refused value would decide is unknown, so nothing is reported from it.
test('neither a rule on the class nor otherwise is judged by classes that are refused', () => {
  const unnamed = [{ ...DOCS, name: 1 }];
  // eslint-disable-next-line id-denylist -- a Problem's key is at
  assert.deepEqual(firedBy({ classes: undefined }, 'docs'), [{ at: CLASSED_AT, code: 'required-key-missing' }]);
  // eslint-disable-next-line id-denylist -- a Problem's key is at
  assert.deepEqual(firedBy({ classes: unnamed }, 'docs'), [{ at: CLASSED_AT, code: 'invalid-name' }]);
});

test('a since on a Check that takes none is an unknown key, and nothing more', () => {
  const answered = { kind: 'response', field: 'summary', since: 'inputs.lastRead' };
  const errors = firedBy({ ...answered, classes: undefined, otherwise: undefined }).filter(
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    ({ at, code }) => at === CLASSED_AT && code !== 'invalid-condition-field',
  );
  // eslint-disable-next-line id-denylist -- a Problem's key is at
  assert.deepEqual(errors, [{ at: CLASSED_AT, code: 'unknown-key' }]);
});

const MALFORMED: [string, Record<string, unknown>, string][] = [
  ['no classes', { classes: undefined }, 'required-key-missing'],
  ['classes that are an object', { classes: { docs: ['docs/**'] } }, 'not-a-list'],
  ['empty classes', { classes: [] }, 'empty-list'],
  ['a class that is a string', { classes: ['docs', LOGIC] }, 'not-an-object'],
  ['a class with a key it does not take', { classes: [{ ...DOCS, light: true }, LOGIC] }, 'unknown-key'],
  ['a class with no name', { classes: [{ paths: ['docs/**'] }, LOGIC] }, 'required-key-missing'],
  ['a class whose name is a number', { classes: [{ ...DOCS, name: 1 }, LOGIC] }, 'invalid-name'],
  ['two classes of one name', { classes: [DOCS, LOGIC, DOCS] }, 'repeated-class-name'],
  ['a class with no paths', { classes: [{ name: 'docs' }, LOGIC] }, 'required-key-missing'],
  ['paths that are a string', { classes: [{ ...DOCS, paths: 'docs/**' }, LOGIC] }, 'not-a-list'],
  ['a glob that leaves the repository', { classes: [{ ...DOCS, paths: ['../docs/**'] }, LOGIC] }, 'invalid-glob'],
  ['a glob that is a number', { classes: [{ ...DOCS, paths: [1] }, LOGIC] }, 'invalid-glob'],
  ['no otherwise', { otherwise: undefined }, 'required-key-missing'],
  ['an otherwise that names no class', { otherwise: 'lgoic' }, 'undeclared-class'],
  ['a since its Vertex does not read', { since: 'inputs.lastRead' }, 'undefined-reference'],
  ['a since that reads a list', { since: 'response.findings' }, 'not-a-string'],
];
for (const [what, keys, code] of MALFORMED) {
  test(`a change-class Check with ${what} is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy(keys), [{ at: CLASSED_AT, code }]);
  });
}
