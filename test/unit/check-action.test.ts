import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as checkAction from '../../lib/check-action.ts';
import * as checks from '../../lib/checks.ts';
import * as procedures from '../../lib/procedures.ts';
import * as record from '../../lib/record.ts';
import type * as visit from '../../lib/visit.ts';
import type * as visitScope from '../../lib/visit-scope.ts';
import * as support from '../support/execution-context.ts';

// Which lists a `repeat` Check compares with (#334): those that earlier Visits of its Vertex left in its Execution.

const FIELDS = ['class'];
const LISTED = [{ class: 'params', issue: 'add takes no b' }];
// Two items, of which only one has the class LISTED has, and the Findings Hash differs.
const SOME_AGAIN = [
  { class: 'params', issue: 'sum takes no b' },
  { class: 'tests', issue: 'no test of zero' },
];
// The same classes, so the same Findings Hash and no new item.
const ALL_AGAIN = [{ class: 'params', issue: 'sum takes no b' }];
type Items = typeof LISTED;

const HERE = { vertex: 'reviewer', visit: 3 };
// A review of `findings` and its repeat Check, as a Visit leaves them in the record.
const reviewOf = (visited: { vertex: string; visit: number }, findings: Items): visit.ActionOutput[] => [
  { ...visited, action: 'review', value: { response: { claim: 'changes', findings } } },
  { ...visited, action: 'again', value: { findingsHash: checks.findingsHash(findings, FIELDS) } },
];

// Each place LISTED may already be: what the Execution holds, what another Execution of the repository does, and the
// state of a Check that LISTED makes fail when it counts.
interface Place {
  what: string;
  earlier: visit.ActionOutput[];
  elsewhere?: visit.ActionOutput[];
  state: visit.CheckSignal['state'];
}
const PLACES: Place[] = [
  { what: 'the Visit before', earlier: reviewOf({ vertex: 'reviewer', visit: 2 }, LISTED), state: 'failed' },
  {
    what: 'a Visit before the last',
    earlier: [...reviewOf({ vertex: 'reviewer', visit: 1 }, LISTED), ...reviewOf({ vertex: 'reviewer', visit: 2 }, [])],
    state: 'failed',
  },
  { what: 'nowhere', earlier: [], state: 'passed' },
  {
    what: 'nowhere, the Visit before having given no response',
    earlier: [{ vertex: 'reviewer', visit: 2, action: 'review', value: {} }],
    state: 'passed',
  },
  {
    what: "another Vertex's Visit",
    earlier: reviewOf({ vertex: 'reviewer-2', visit: 2 }, LISTED),
    state: 'passed',
  },
  { what: 'an earlier pass of this Visit', earlier: reviewOf(HERE, LISTED), state: 'passed' },
  {
    what: "another Execution's Visit",
    earlier: [],
    elsewhere: reviewOf({ vertex: 'reviewer', visit: 2 }, LISTED),
    state: 'passed',
  },
];

interface Repeating {
  keys: Record<string, string>;
  findings: Items;
}
// The state of a `repeat` Check with `keys` over `findings` at reviewer's third Visit.
async function stateOf(t: TestContext, { keys, findings }: Repeating, { earlier, elsewhere }: Omit<Place, 'state'>) {
  const { context, executionRecord, commonDir } = await support.executionContext(t);
  if (elsewhere) {
    const other = record.createExecutionRecord({
      ...executionRecord,
      commonDir,
      ticket: 16,
      flow: { name: 'default', entry: 'green' },
    });
    other.outputs.push(...elsewhere);
    record.save(other);
  }
  executionRecord.configurationSnapshot = { inputs: {} } as unknown as visit.ConfigurationSnapshot;
  // A later pass's response takes the place of an earlier one's.
  executionRecord.outputs.push(
    ...earlier.filter(({ visit: number, action }) => number !== HERE.visit || action !== 'review'),
    reviewOf(HERE, findings)[0]!,
  );
  const state = {
    recovery: 0,
    call: null,
    response: { claim: 'changes', findings },
    runs: new Map(),
    checks: new Map(),
    checkFollows: true,
  } as unknown as visitScope.RunningVisit;
  await checkAction.check(context, {
    actionIdentity: { ...HERE, procedure: 'review', action: 'again', recovery: 0 },
    action: { id: 'again', do: 'check', kind: 'repeat', list: 'response.findings', fields: FIELDS, ...keys },
    state,
  });
  return state.checks.get('again')!.state;
}

// Every value of `match`, the key left out among them, with a list each fails on when LISTED counts.
const MATCHES: Record<procedures.RepeatMatch | 'none', Repeating> = {
  none: { keys: {}, findings: ALL_AGAIN },
  list: { keys: { match: 'list' }, findings: ALL_AGAIN },
  any: { keys: { match: 'any' }, findings: SOME_AGAIN },
  all: { keys: { match: 'all' }, findings: [...ALL_AGAIN, ...ALL_AGAIN] },
};
test('the cases below take every value of match', () => {
  assert.deepEqual(Object.keys(MATCHES).sort(), ['none', ...procedures.REPEAT_MATCHES].sort());
});
for (const [match, repeating] of Object.entries(MATCHES)) {
  test(`a repeat Check of match ${match} compares only with earlier Visits of its Vertex`, async (t) => {
    const states: Record<string, string> = {};
    for (const place of PLACES) states[place.what] = await stateOf(t, repeating, place);
    assert.deepEqual(states, Object.fromEntries(PLACES.map(({ what, state }) => [what, state])));
  });
}

// `list` may name the response by its agent Action's id, which the scope of each Visit has too.
test("a repeat Check matches single items of a list it reads by the agent Action's id", async (t) => {
  const keys = { match: 'any', list: 'review.response.findings' };
  assert.equal(await stateOf(t, { keys, findings: SOME_AGAIN }, PLACES[0]!), 'failed');
  assert.equal(await stateOf(t, { keys, findings: SOME_AGAIN }, PLACES[2]!), 'passed');
});
