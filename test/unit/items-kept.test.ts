import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as itemsKept from '../../lib/items-kept.ts';

// The `items-kept` Check's rule (#722 Q1 A): each item an earlier response listed is in the next one under its id, in
// its words, or settled there with why, and a new item's number follows the last one used.

// A review's lists: findings, of which a later review accounts for the minors, and questions.
const HELD: itemsKept.ItemsKept = {
  lists: [
    { list: 'findings', fields: ['issue', 'options'], where: { severity: 'minor' } },
    { list: 'forOwner', fields: ['text', 'options'] },
  ],
  settled: 'settled',
};
const FIX = [{ id: 'fix', text: 'Rename it.' }];
const finding = (id: string, issue: string, changes: object = {}) => ({
  id,
  severity: 'minor',
  file: 'lib/add.mjs',
  issue,
  options: FIX,
  ...changes,
});
const asked = (id: string, text: string) => ({ id, text, options: FIX });
const settled = (id: string, why = 'The code it names changed.') => ({ id, why });
const response = (lists: { findings?: object[]; forOwner?: object[]; settled?: object[] }) => ({
  findings: [],
  forOwner: [],
  settled: [],
  ...lists,
});

test('a response that keeps each earlier item and numbers a new one after the last has no miss', () => {
  const earlier = response({ findings: [finding('R1', 'vague name')], forOwner: [asked('R2', 'Which bound?')] });
  const next = response({
    findings: [finding('R1', 'vague name'), finding('R3', 'no test')],
    forOwner: [asked('R2', 'Which bound?')],
  });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), []);
});

test('an earlier item left out is a miss that gives its words back', () => {
  const earlier = response({ findings: [finding('R1', 'vague name')] });
  assert.deepEqual(itemsKept.misses(HELD, response({}), [earlier]), [
    'R1 is missing. Return it as it was, or in settled with why: ' +
      '{"id":"R1","issue":"vague name","options":[{"id":"fix","text":"Rename it."}]}',
  ]);
});

test('an item in other words under its id is a miss that gives its words back', () => {
  const earlier = response({ forOwner: [asked('R1', 'Who will complete it?')] });
  const next = response({ forOwner: [asked('R1', 'Who completes it?')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), [
    'R1 is not as it was. Return it unchanged: ' +
      '{"id":"R1","text":"Who will complete it?","options":[{"id":"fix","text":"Rename it."}]}',
  ]);
});

test('an item whose options changed is a miss, since the owner may answer by an option', () => {
  const earlier = response({ findings: [finding('R1', 'vague name')] });
  const next = response({ findings: [finding('R1', 'vague name', { options: [{ id: 'fix', text: 'Drop it.' }] })] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), [
    'R1 is not as it was. Return it unchanged: ' +
      '{"id":"R1","issue":"vague name","options":[{"id":"fix","text":"Rename it."}]}',
  ]);
});

test("#694's renumbering, the first item dropped and the rest moved up, is a miss at each earlier id", () => {
  const earlier = response({ forOwner: [asked('R1', 'one'), asked('R2', 'two'), asked('R3', 'three')] });
  const next = response({ forOwner: [asked('R1', 'two'), asked('R2', 'three')] });
  const options = '"options":[{"id":"fix","text":"Rename it."}]';
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), [
    `R1 is not as it was. Return it unchanged: {"id":"R1","text":"one",${options}}`,
    `R2 is not as it was. Return it unchanged: {"id":"R2","text":"two",${options}}`,
    `R3 is missing. Return it as it was, or in settled with why: {"id":"R3","text":"three",${options}}`,
  ]);
});

test('an item that came back under a new id is a miss that names both ids', () => {
  const earlier = response({ findings: [finding('R1', 'vague name')] });
  const next = response({ findings: [finding('R2', 'vague name')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), ['R1 came back as R2. Return it as R1.']);
});

test('a new item whose id does not end in a number after the last one used is a miss', () => {
  const earlier = response({ findings: [finding('R1', 'vague name'), finding('R4', 'no test')] });
  const next = response({
    findings: [finding('R1', 'vague name'), finding('R4', 'no test'), finding('R3', 'dead code')],
    forOwner: [asked('Q', 'Which bound?')],
  });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), [
    'R3 is new, so its id must end in a number after 4.',
    'Q is new, so its id must end in a number after 4.',
  ]);
});

test('an earlier item settled with why is kept, and one settled with a blank why is a miss', () => {
  const earlier = response({ findings: [finding('R1', 'vague name'), finding('R2', 'no test')] });
  const next = response({ settled: [settled('R1'), settled('R2', ' ')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), ['R2 is settled with no why.']);
});

test('an item settled two Visits ago still counts for the last number used, and is still accounted for', () => {
  const first = response({ findings: [finding('R1', 'vague name'), finding('R2', 'no test')] });
  const second = response({ findings: [finding('R1', 'vague name')], settled: [settled('R2')] });
  const next = response({ findings: [finding('R1', 'vague name'), finding('R2', 'dead code')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [first, second]), [
    'R2 is not as it was. Return it unchanged: ' +
      '{"id":"R2","issue":"no test","options":[{"id":"fix","text":"Rename it."}]}',
  ]);
});

test('an item the last response dropped is still missing from the next', () => {
  const first = response({ forOwner: [asked('R1', 'Which bound?')] });
  assert.deepEqual(itemsKept.misses(HELD, response({}), [first, response({})]), [
    'R1 is missing. Return it as it was, or in settled with why: ' +
      '{"id":"R1","text":"Which bound?","options":[{"id":"fix","text":"Rename it."}]}',
  ]);
});

test('an item outside its where may be left out, but its id is never given to another item', () => {
  const earlier = response({ findings: [finding('R1', 'wrong sum', { severity: 'major', options: [] })] });
  const next = response({ findings: [finding('R1', 'vague name')] });
  assert.deepEqual(
    [itemsKept.misses(HELD, response({}), [earlier]), itemsKept.misses(HELD, next, [earlier])],
    [
      [],
      [
        'R1 was another item: {"id":"R1","issue":"wrong sum","options":[]}. ' +
          'Return that one unchanged, or give the new one an id that ends in a number after 1.',
      ],
    ],
  );
});

test('an item listed twice, open and settled, is a miss', () => {
  const earlier = response({ findings: [finding('R1', 'vague name')] });
  const next = response({ findings: [finding('R1', 'vague name')], settled: [settled('R1')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), ['R1 is listed 2 times. List it once.']);
});

// Each Visit would miss with "listed 2 times" if the item counted once for each held list that names its list.
test('a list two held lists name lists each item once, and holds the items either where takes', () => {
  const lists = ['minor', 'question'].map((severity) => ({ list: 'findings', fields: ['issue'], where: { severity } }));
  const held = { ...HELD, lists };
  const earlier = response({
    findings: [finding('R1', 'vague name'), finding('R2', 'why?', { severity: 'question' })],
  });
  assert.deepEqual(
    [itemsKept.misses(held, earlier, [earlier]), itemsKept.misses(held, response({}), [earlier])],
    [
      [],
      [
        'R1 is missing. Return it as it was, or in settled with why: {"id":"R1","issue":"vague name"}',
        'R2 is missing. Return it as it was, or in settled with why: {"id":"R2","issue":"why?"}',
      ],
    ],
  );
});

test('an item whose file, line numbers, spacing or key order changed is the same item', () => {
  const earlier = response({ findings: [finding('R1', 'vague name at line 94')] });
  const moved = finding('R1', 'vague  name at line 97', {
    file: 'lib/sum.mjs',
    options: [{ text: 'Rename it.', id: 'fix' }],
  });
  assert.deepEqual(itemsKept.misses(HELD, response({ findings: [moved] }), [earlier]), []);
});

// #722 Q3 A: an answer not carried out comes back as a major finding under the item's own id.
test('a question that comes back as a finding with its id, words and options is kept', () => {
  const earlier = response({ forOwner: [asked('R1', 'Delete the empty test?')] });
  const next = response({ findings: [finding('R1', 'Delete the empty test?', { severity: 'major' })] });
  assert.deepEqual(itemsKept.misses(HELD, next, [earlier]), []);
});

test('an item a rejected response gave a second id is asked for under its first id alone', () => {
  const first = response({ forOwner: [asked('R1', 'Which bound?')] });
  const rejected = response({ forOwner: [asked('R5', 'Which bound?')] });
  const misses = (...ids: string[]) =>
    itemsKept.misses(HELD, response({ forOwner: ids.map((id) => asked(id, 'Which bound?')) }), [first, rejected]);
  assert.deepEqual(
    [misses('R1', 'R5'), misses('R5'), misses('R1')],
    [
      ['R5 repeats R1. Leave R5 out or, if it is another item, say how in its words.'],
      ['R1 came back as R5. Return it as R1.'],
      [],
    ],
  );
});

test('a new item in the words of an earlier one is a miss, though the earlier one is open or settled', () => {
  const earlier = response({ findings: [finding('R1', 'no test')] });
  const open = response({ findings: [finding('R1', 'no test'), finding('R2', 'no test')] });
  const closed = response({ findings: [finding('R2', 'no test')], settled: [settled('R1')] });
  const repeats = ['R2 repeats R1. Leave R2 out or, if it is another item, say how in its words.'];
  assert.deepEqual(
    [open, closed].map((next) => itemsKept.misses(HELD, next, [earlier])),
    [repeats, repeats],
  );
});

test('two items one response first lists in the same words are two items', () => {
  const twice = response({ findings: [finding('R1', 'no test'), finding('R2', 'no test', { file: 'lib/sum.mjs' })] });
  assert.deepEqual(itemsKept.misses(HELD, twice, [twice]), []);
});

// The second id may be lower than the last number used, which a new item's may not.
test('a second id only a rejected response gave may be settled', () => {
  const first = response({ forOwner: [asked('R7', 'Which bound?')] });
  const rejected = response({ forOwner: [asked('R5', 'Which bound?')] });
  const next = response({ forOwner: [asked('R7', 'Which bound?')], settled: [settled('R5', 'It is R7.')] });
  assert.deepEqual(itemsKept.misses(HELD, next, [first, rejected]), []);
});

// A review lists a major, which a later one need not account for, then calls it minor, which holds it.
test('a finding that comes back as a minor is held from then on', () => {
  const major = response({ findings: [finding('R1', 'no test', { severity: 'major' })] });
  const minor = response({ findings: [finding('R1', 'no test')] });
  const shown = JSON.stringify({ id: 'R1', issue: 'no test', options: FIX });
  assert.deepEqual(itemsKept.misses(HELD, response({}), [major, minor]), [
    `R1 is missing. Return it as it was, or in settled with why: ${shown}`,
  ]);
});

// Every id an answer's item can have against every content: R1 is open and R2 settled, and no item had the others. The
// last number an accepted response used is 9. A new item that a refused one gave, under a wrong id or a right one, is
// still new. Any id may be settled.
test('each id an item can have, in the words of an earlier item, in new words or settled, has its own result', () => {
  const [bound, unit, added] = ['Which bound?', 'Which unit?', 'Which file?'];
  const refused = response({ forOwner: [asked('R4', bound), asked('R5', bound), asked('R2', unit)] });
  const closing = ['R2', 'R4', 'R6', 'R9'].map((id) => settled(id));
  const earlier = [
    response({ forOwner: [asked('R1', bound), asked('R2', unit)] }),
    refused,
    response({ forOwner: [asked('R1', bound)], settled: closing }),
    response({ forOwner: [asked('R1', bound), asked('R5', added), asked('R10', 'Which limit?')] }),
  ];
  const answer = (id: string, text?: string) =>
    response({
      forOwner: [...(id === 'R1' ? [] : [asked('R1', bound)]), ...(text ? [asked(id, text)] : [])],
      settled: [...(id === 'R2' ? [] : [settled('R2')]), ...(text ? [] : [settled(id)])],
    });
  const results = (id: string) =>
    [bound, unit, added, undefined].map((text) => itemsKept.misses(HELD, answer(id, text), earlier));

  const changed = (id: string, text: string) => [
    `${id} is not as it was. Return it unchanged: ` +
      `{"id":"${id}","text":"${text}","options":[{"id":"fix","text":"Rename it."}]}`,
  ];
  const repeats = (id: string, original: string) =>
    `${id} repeats ${original}. Leave ${id} out or, if it is another item, say how in its words.`;
  const misnumbered = (id: string) => `${id} is new, so its id must end in a number after 9.`;
  const noItems = (id: string) => [
    [repeats(id, 'R1'), misnumbered(id)],
    [repeats(id, 'R2'), misnumbered(id)],
    [misnumbered(id)],
    [],
  ];
  const owed = {
    'R1, open': [[], changed('R1', bound), changed('R1', bound), []],
    'R2, settled': [changed('R2', unit), [], changed('R2', unit), []],
    'R4, refused, then settled': noItems('R4'),
    'R5, refused': noItems('R5'),
    'R6, only ever settled': noItems('R6'),
    'R9, only ever settled, the last number': noItems('R9'),
    'R3, never used, before the last number': noItems('R3'),
    'R10, refused, after the last number': [[repeats('R10', 'R1')], [repeats('R10', 'R2')], [], []],
  };
  assert.deepEqual(
    Object.fromEntries(Object.keys(owed).map((row) => [row, results(row.slice(0, row.indexOf(',')))])),
    owed,
  );
});
