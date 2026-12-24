import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as procedures from '../../lib/procedures.ts';
import * as exampleSource from '../support/example-source.ts';

// A list condition's `unnamedIn` (#802 Q1 A), typed against the response schema as its `where` is: the list whose items
// name the counted ones, and the field that holds their ids.

const list = (fields: Record<string, unknown>) => ({
  type: 'array',
  items: procedures.object(fields as Parameters<typeof procedures.object>[0]),
});
const INTEGER = { type: 'integer' };
const QUESTION = { text: procedures.STRING, about: procedures.STRING_LIST };

// The example's schemas, its review response also holding `items` and the `questions` that name them.
function schemasWith(item: Record<string, unknown> = { id: procedures.STRING }, question: object = QUESTION) {
  const files = exampleSource.schemas();
  const { properties, required } = files['review.schema.json']!;
  Object.assign(properties!, { items: list(item), questions: list({ ...question }) });
  required!.push('items', 'questions');
  return files;
}

const NAMED = { list: 'questions', field: 'about' };
const conditionWith = (unnamedIn: unknown) => ({ none: 'items', where: {}, unnamedIn });
// The rules the example breaks once its review's first Check is a response Check with `keys`, under the Check's own id.
function firedBy(keys: Record<string, unknown>, files = schemasWith()) {
  const source = exampleSource.config();
  const declared = { id: 'review-pass', do: 'check', kind: 'response', ...keys };
  exampleSource.putAt(source.procedures.review.actions, ['1'], declared);
  return exampleSource.firedRules(exampleSource.check(source, files).errors);
}
const CHECK_AT = 'procedures.review.actions[1]';

test('unnamedIn over a list whose field holds ids, for counted items with a string id, is valid', () => {
  assert.deepEqual(firedBy(conditionWith(NAMED)), []);
});

const MALFORMED: [string, unknown, string][] = [
  ['that is a string', 'questions', 'not-an-object'],
  ['that is a list', ['questions', 'about'], 'not-an-object'],
  ['with a key it does not take', { ...NAMED, where: {} }, 'unknown-key'],
  ['with no list', { field: 'about' }, 'required-key-missing'],
  ['with a list that is a number', { ...NAMED, list: 3 }, 'malformed-reference'],
  ['with a list the response lacks', { ...NAMED, list: 'missing' }, 'undefined-reference'],
  ['with a list that is a string', { ...NAMED, list: 'summary' }, 'not-a-list-of-objects'],
  ['with no field', { list: 'questions' }, 'required-key-missing'],
  ['with a field that is a number', { ...NAMED, field: 7 }, 'invalid-name'],
  ['with a field the items lack', { ...NAMED, field: 'names' }, 'unknown-item-field'],
  ['with a field that is one string', { ...NAMED, field: 'text' }, 'not-a-list-of-strings'],
];
for (const [what, unnamedIn, code] of MALFORMED) {
  test(`an unnamedIn ${what} is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy(conditionWith(unnamedIn)), [{ at: CHECK_AT, code }]);
  });
}

test('a problem in an unnamedIn names it, since the condition has a list of its own', () => {
  const source = exampleSource.config();
  const gate = { id: 'review-pass', do: 'check', kind: 'response', ...conditionWith({ ...NAMED, list: 'missing' }) };
  exampleSource.putAt(source.procedures.review.actions, ['1'], gate);
  const [problem] = exampleSource.check(source, schemasWith()).errors;
  assert.ok(problem!.message.includes('unnamedIn'), problem!.message);
});

const UNTYPED: [string, ReturnType<typeof schemasWith>, string][] = [
  ['counted items with no id', schemasWith({ text: procedures.STRING }), 'unknown-item-field'],
  ['counted items whose id is an integer', schemasWith({ id: INTEGER }), 'not-a-string'],
  [
    'a field that is a list of integers',
    schemasWith(undefined, { about: { type: 'array', items: INTEGER } }),
    'not-a-list-of-strings',
  ],
];
for (const [what, files, code] of UNTYPED) {
  test(`an unnamedIn over ${what} is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy(conditionWith(NAMED), files), [{ at: CHECK_AT, code }]);
  });
}

// Each form a list condition takes, and one inside allOf, reads the same `unnamedIn`.
const LISTED = { where: {}, unnamedIn: { ...NAMED, list: 'missing' } };
const FORMS: [string, Record<string, unknown>][] = [
  ['a none', { none: 'items', ...LISTED }],
  ['an any', { any: 'items', ...LISTED }],
  ['an all', { all: 'items', ...LISTED }],
  ['a count', { count: 'items', '<': 2, ...LISTED }],
  ["an allOf's second", { allOf: [conditionWith(NAMED), { none: 'items', ...LISTED }] }],
];
for (const [form, keys] of FORMS) {
  test(`${form} condition whose unnamedIn names a list the response lacks is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy(keys), [{ at: CHECK_AT, code: 'undefined-reference' }]);
  });
}
