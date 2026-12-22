import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as procedures from '../../lib/procedures.ts';
import * as exampleSource from '../support/example-source.ts';
import * as procedureActions from '../support/procedure-actions.ts';

// A `repeat` Check's `match` and `where` (#334), typed against the list it compares.
/* eslint-disable id-denylist -- a Problem's key is at */

const REPEAT_AT = 'procedures.review.actions[2]';

// The rules the example breaks once its review's repeat Check also declares `keys`.
function firedBy(keys: Record<string, unknown>) {
  const source = exampleSource.config();
  const repeat = procedureActions.actionById(source.procedures.review, 'repeat');
  for (const [key, value] of Object.entries(keys)) exampleSource.putAt(repeat, [key], value);
  return exampleSource.firedRules(exampleSource.check(source).errors);
}

for (const match of procedures.REPEAT_MATCHES) {
  test(`a repeat Check's match may be ${match}, with or without a where`, () => {
    assert.deepEqual(firedBy({ match }), []);
    assert.deepEqual(firedBy({ match, where: { severity: ['blocker', 'major'] } }), []);
  });
}

// One Problem each, at the Check.
const REFUSED: [string, Record<string, unknown>, string][] = [
  ['a match that is another word', { match: 'some' }, 'invalid-repeat-match'],
  ['a match in capitals', { match: 'ANY' }, 'invalid-repeat-match'],
  ['an empty match', { match: '' }, 'invalid-repeat-match'],
  ['a match that is true', { match: true }, 'invalid-repeat-match'],
  ['a match that is a number', { match: 1 }, 'invalid-repeat-match'],
  ['a match that is a list', { match: ['any'] }, 'invalid-repeat-match'],
  ['a match that is an object', { match: { any: true } }, 'invalid-repeat-match'],
  ['a match that names an object key', { match: 'constructor' }, 'invalid-repeat-match'],
  ['a where that is a string', { where: 'major' }, 'not-an-object'],
  ['a where that is a list', { where: ['major'] }, 'not-an-object'],
  ['a where field the items lack', { where: { kind: 'major' } }, 'unknown-item-field'],
  ['a where value its field never holds', { where: { severity: 'critical' } }, 'condition-value-mismatch'],
  ['one such where value among good ones', { where: { severity: ['major', 'critical'] } }, 'condition-value-mismatch'],
  ['a where field that is free text', { where: { issue: 'a typo' } }, 'invalid-condition-field'],
];
for (const [what, keys, code] of REFUSED) {
  test(`a repeat Check with ${what} is an error at the Check`, () => {
    assert.deepEqual(firedBy(keys), [{ at: REPEAT_AT, code }]);
  });
}

test("a repeat Check's bad match and bad where are both reported", () => {
  const fired = firedBy({ match: 'some', where: { kind: 'major' } }).map(({ code }) => code);
  assert.deepEqual(fired.sort(), ['invalid-repeat-match', 'unknown-item-field']);
});

// The rules broken once a Vertex after the review compares the review's Findings, which it reads as an input.
function firedByInputs(match: procedures.RepeatMatch) {
  const source = exampleSource.config();
  const { vertices } = source.flows.default.ticket;
  exampleSource.putAt(source.procedures, ['compare'], {
    actions: [{ id: 'again', do: 'check', kind: 'repeat', list: 'inputs.findings', fields: ['issue'], match }],
  });
  exampleSource.putAt(vertices, ['compare'], {
    procedure: 'compare',
    inputs: { findings: { from: 'reviewer.review.response.findings' } },
    route: { ok: 'publish' },
  });
  exampleSource.putAt(vertices.reviewer.route, ['ok'], 'compare');
  return exampleSource.firedRules(exampleSource.check(source).errors);
}

// The Execution Record keeps no earlier Visit's inputs, only the hash this Check recorded of them, and gg does not work
// them out again from the saved outputs: a Check that matched their single items would never fail.
test('a repeat Check compares a list of its inputs whole, and an error refuses to match its single items', () => {
  assert.deepEqual(firedByInputs('list'), []);
  assert.deepEqual(firedByInputs('any'), [{ at: 'procedures.compare.actions[0]', code: 'invalid-repeat-match' }]);
  assert.deepEqual(firedByInputs('all'), [{ at: 'procedures.compare.actions[0]', code: 'invalid-repeat-match' }]);
});

test('a where over a list of inputs is checked against the items its Vertex reads', () => {
  const firedByWhere = (where: Record<string, string>) => {
    const source = exampleSource.config();
    const { vertices } = source.flows.default.ticket;
    const again = { id: 'again', do: 'check', kind: 'repeat', list: 'inputs.findings', fields: ['issue'], where };
    exampleSource.putAt(source.procedures, ['compare'], { actions: [again] });
    exampleSource.putAt(vertices, ['compare'], {
      procedure: 'compare',
      inputs: { findings: { from: 'reviewer.review.response.findings' } },
      route: { ok: 'publish' },
    });
    exampleSource.putAt(vertices.reviewer.route, ['ok'], 'compare');
    return exampleSource.firedRules(exampleSource.check(source).errors);
  };
  const compared = 'procedures.compare.actions[0]';
  assert.deepEqual(firedByWhere({ severity: 'major' }), []);
  assert.deepEqual(firedByWhere({ kind: 'major' }), [{ at: compared, code: 'unknown-item-field' }]);
  assert.deepEqual(firedByWhere({ severity: 'critical' }), [{ at: compared, code: 'condition-value-mismatch' }]);
});
