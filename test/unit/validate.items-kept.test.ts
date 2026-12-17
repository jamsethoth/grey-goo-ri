import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as procedures from '../../lib/procedures.ts';
import * as exampleSource from '../support/example-source.ts';
import * as procedureActions from '../support/procedure-actions.ts';

// An items-kept Check's declaration (#722 Q1 A), typed against the response schema as a response Check's is: the lists
// it holds, the fields that are an item's words, and the list of what is settled.

const items = (fields: Record<string, unknown>) => ({
  type: 'array',
  items: procedures.object(fields as Parameters<typeof procedures.object>[0]),
});
const SEVERITY = { type: 'string', enum: ['major', 'minor'] };
const ITEM = { id: procedures.STRING, issue: procedures.STRING, severity: SEVERITY };
const SETTLED = { id: procedures.STRING, why: procedures.STRING };

// The example's schemas, its review response also holding the given `items` and `settled` lists.
function schemasWith(item: Record<string, unknown> = ITEM, settled: Record<string, unknown> = SETTLED) {
  const files = exampleSource.schemas();
  const { properties, required } = files['review.schema.json']!;
  Object.assign(properties!, { items: items(item), settled: items(settled) });
  required!.push('items', 'settled');
  return files;
}

const HELD = { list: 'items', fields: ['issue'], where: { severity: 'minor' } };
// The rules the example breaks once its review holds its items to a Check with `keys`, in place of its repeat Check.
function firedBy(keys: Record<string, unknown>, files = schemasWith()) {
  const source = exampleSource.config();
  const kept = { id: 'repeat', do: 'check', kind: 'items-kept', lists: [HELD], settled: 'settled', ...keys };
  const declared = Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined));
  procedureActions.replaceAction<{ id: string }>(source.procedures.review, 'repeat', declared as { id: string });
  return exampleSource.firedRules(exampleSource.check(source, files).errors);
}
const KEPT_AT = 'procedures.review.actions[2]';

test('an items-kept Check over lists of the response whose items have string ids is valid', () => {
  assert.deepEqual(firedBy({}), []);
});

const MALFORMED: [string, Record<string, unknown>, string][] = [
  ['no lists', { lists: undefined }, 'required-key-missing'],
  ['lists that are a number', { lists: 3 }, 'not-a-list'],
  ['empty lists', { lists: [] }, 'empty-list'],
  ['a held list that is not an object', { lists: ['items'] }, 'not-an-object'],
  ['a held list with a key it does not take', { lists: [{ ...HELD, also: true }] }, 'unknown-key'],
  ['a held list with no list', { lists: [{ fields: ['issue'] }] }, 'required-key-missing'],
  ['a held list with no fields', { lists: [{ list: 'items' }] }, 'required-key-missing'],
  ['fields that are a string', { lists: [{ ...HELD, fields: 'issue' }] }, 'not-a-list'],
  ['empty fields', { lists: [{ ...HELD, fields: [] }] }, 'empty-list'],
  ['a field that is a number', { lists: [{ ...HELD, fields: [7] }] }, 'invalid-name'],
  ['a field the items lack', { lists: [{ ...HELD, fields: ['words'] }] }, 'unknown-item-field'],
  ['a list the response lacks', { lists: [{ ...HELD, list: 'missing' }] }, 'undefined-reference'],
  ['a list that is a string', { lists: [{ ...HELD, list: 'summary' }] }, 'not-a-list-of-objects'],
  ['a where that is a string', { lists: [{ ...HELD, where: 'minor' }] }, 'not-an-object'],
  ['a where field the items lack', { lists: [{ ...HELD, where: { kind: 'minor' } }] }, 'unknown-item-field'],
  [
    'a where value its field never holds',
    { lists: [{ ...HELD, where: { severity: 'low' } }] },
    'condition-value-mismatch',
  ],
  ['a second held list that is wrong', { lists: [HELD, { ...HELD, list: 'missing' }] }, 'undefined-reference'],
  ['no settled', { settled: undefined }, 'required-key-missing'],
  ['a settled that is a number', { settled: 3 }, 'malformed-reference'],
  ['a settled the response lacks', { settled: 'missing' }, 'undefined-reference'],
  ['a settled that is a string', { settled: 'summary' }, 'not-a-list-of-objects'],
];
for (const [what, keys, code] of MALFORMED) {
  test(`an items-kept Check with ${what} is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy(keys), [{ at: KEPT_AT, code }]);
  });
}

const UNTYPED: [string, ReturnType<typeof schemasWith>, string][] = [
  ['held items with no id', schemasWith({ issue: procedures.STRING, severity: SEVERITY }), 'unknown-item-field'],
  ['held items whose id is an integer', schemasWith({ ...ITEM, id: { type: 'integer' } }), 'not-a-string'],
  ['settled items with no id', schemasWith(ITEM, { why: procedures.STRING }), 'unknown-item-field'],
  ['settled items whose id is an integer', schemasWith(ITEM, { ...SETTLED, id: { type: 'integer' } }), 'not-a-string'],
  ['settled items with no why', schemasWith(ITEM, { id: procedures.STRING }), 'unknown-item-field'],
  ['settled items whose why is a boolean', schemasWith(ITEM, { ...SETTLED, why: { type: 'boolean' } }), 'not-a-string'],
];
for (const [what, files, code] of UNTYPED) {
  test(`an items-kept Check over ${what} is an error at the Check`, () => {
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    assert.deepEqual(firedBy({}, files), [{ at: KEPT_AT, code }]);
  });
}

test('an items-kept Check in a Procedure with no agent Action is an error', () => {
  const source = exampleSource.config();
  const kept = { id: 'kept', do: 'check', kind: 'items-kept', lists: [HELD], settled: 'settled' };
  exampleSource.putAt(source.procedures['base-check'].actions, ['1'], kept);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(source).errors), [
    // eslint-disable-next-line id-denylist -- a Problem's key is at
    { at: 'procedures.base-check.actions[1]', code: 'needs-agent-action' },
  ]);
});
