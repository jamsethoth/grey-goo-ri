import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as checkAction from '../../lib/check-action.ts';
import * as checks from '../../lib/checks.ts';
import * as procedures from '../../lib/procedures.ts';
import * as record from '../../lib/record.ts';
import type * as visit from '../../lib/visit.ts';
import type * as visitScope from '../../lib/visit-scope.ts';
import type * as integrity from '../../lib/integrity.ts';
import type * as runContext from '../../lib/run-context.ts';
import * as addSuite from '../support/add-suite.ts';
import * as support from '../support/execution-context.ts';
import type { SuiteRun } from '../support/suite-runs.ts';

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

// What a failed Check hands on to the Vertex its failure routes to (#782 Q1 B): `<vertex>.<check>.output`, its
// command's output, or its reason when it has none.

const GATE = { vertex: 'gate', visit: 1 };
const IS_DONE = { id: 'gate', do: 'check', kind: 'response', field: 'done', is: true };
const SUITE = { id: 'gate', do: 'check', kind: 'command', command: 'test' };
const RED = { id: 'gate', do: 'check', kind: 'tests-fail', command: 'test', testNames: 'response.tests' };
const KEPT = {
  id: 'gate',
  do: 'check',
  kind: 'items-kept',
  lists: [{ list: 'items', fields: ['text'] }],
  settled: 'settled',
};
const CLASSED = {
  id: 'gate',
  do: 'check',
  kind: 'change-class',
  since: 'response.lastRead',
  classes: [{ name: 'docs', paths: ['docs/**'] }],
  otherwise: 'docs',
};
const AGAIN = { id: 'gate', do: 'check', kind: 'repeat', list: 'response.items', fields: ['text'] };

// One pass of a Check at GATE: the response it reads, the run its command reports, the test files changed since the
// Visit began, and whether its command changed the worktree.
interface Pass {
  action: { id: string; do: string; kind: string; [key: string]: unknown };
  response?: Record<string, unknown>;
  ran?: SuiteRun;
  changed?: string[];
  changesWorktree?: boolean;
}
// Runs `passes` in order as the recovery passes of one Visit, over what the Vertex's `earlier` Visit left, and gives
// after each the Check's state and its outputs.
async function passesOf(t: TestContext, passes: Pass[], earlier: visit.ActionOutput[] = []) {
  const { context, executionRecord, commonDir } = await support.executionContext(t);
  executionRecord.configurationSnapshot = {
    inputs: {},
    commands: { test: 'npm test' },
    testPaths: ['test/**'],
  } as unknown as visit.ConfigurationSnapshot;
  executionRecord.outputs.push(...earlier);
  const state = {
    recovery: 0,
    call: null,
    firstAttemptBaseline: { head: 'base', tests: {} } as unknown as integrity.IntegrityBaseline,
    runs: new Map(),
    checks: new Map(),
    checkFollows: true,
  } as unknown as visitScope.RunningVisit;
  const seen: { state: string; outputs: visit.ActionOutputValue | undefined }[] = [];
  let tree = 'a'.repeat(40);
  for (const [recovery, { action, response = {}, ran, changed = [], changesWorktree }] of passes.entries()) {
    context.git = {
      commonDir: async () => commonDir,
      fingerprint: async () => ({ head: 'base', index: tree, tree }),
      changedSince: async () => changed,
      untrackedPaths: async () => [],
      mergeBase: async () => 'base',
    } as unknown as runContext.RunGit;
    context.exec = {
      runShell: async () => {
        if (changesWorktree) tree = 'b'.repeat(40);
        return { timedOut: false, cleanup: addSuite.CONFIRMED, ...ran };
      },
    } as unknown as typeof context.exec;
    state.response = response as visit.VisitState['response'];
    await checkAction.check(context, {
      actionIdentity: { ...GATE, procedure: 'gate', action: 'gate', recovery },
      action: action as unknown as procedures.Action,
      state,
    });
    const value = executionRecord.outputs.find((output) => output.vertex === 'gate' && output.visit === 1)?.value;
    seen.push({ state: state.checks.get('gate')!.state, outputs: structuredClone(value) });
  }
  return seen;
}

// Each way a Check of each kind fails, with the output it hands on, none only for a repeat Check.
interface Failure extends Pass {
  what: string;
  earlier?: visit.ActionOutput[];
  output: string | undefined;
}
const earlierItems = (value: visit.ActionOutputValue): visit.ActionOutput[] => [
  { ...GATE, visit: 0, action: 'gate', value },
];
const FAILURES: Record<procedures.CheckKind, Failure[]> = {
  command: [
    { what: 'exits 1', action: SUITE, ran: { code: 1, output: '1 problem' }, output: '1 problem' },
    { what: 'exits 1 with no output', action: SUITE, ran: { code: 1, output: '' }, output: '' },
    {
      what: 'times out',
      action: SUITE,
      ran: { code: null, output: 'killed after 30 min', timedOut: true },
      output: 'killed after 30 min',
    },
    {
      what: 'changes the worktree with no output',
      action: SUITE,
      ran: { code: 0, output: '' },
      changesWorktree: true,
      output: 'The command Check gate changed the worktree, so its result does not count.',
    },
  ],
  'tests-fail': [
    {
      what: 'finds no test file changed',
      action: RED,
      output: "No file under testPaths changed since the Visit's baseline, so no test was written.",
    },
    {
      what: 'sees the new tests pass',
      action: RED,
      changed: ['test/add.test.mjs'],
      ran: { code: 0, output: addSuite.GREEN_OUTPUT },
      output: addSuite.GREEN_OUTPUT,
    },
    {
      what: 'exits 1 with no output',
      action: RED,
      response: { tests: ['adds two numbers'] },
      changed: ['test/add.test.mjs'],
      ran: { code: 1, output: '' },
      output: 'The test output does not mention any reported failing test (adds two numbers).',
    },
  ],
  response: [
    {
      what: 'finds the field false',
      action: IS_DONE,
      response: { done: false },
      output: 'done is false, expected true',
    },
  ],
  'items-kept': [
    {
      what: 'finds an item gone',
      action: KEPT,
      earlier: earlierItems({ response: { items: [{ id: 'R1', text: 'The name is vague.' }], settled: [] } }),
      response: { items: [], settled: [] },
      output: 'R1 is missing. Return it as it was, or in settled with why: {"id":"R1","text":"The name is vague."}',
    },
  ],
  'change-class': [
    {
      what: "finds its commit gone from the branch's history",
      action: CLASSED,
      response: { lastRead: 'gone' },
      output: "gone is no longer in the branch's history, so what changed since it cannot be told.",
    },
  ],
  repeat: [
    {
      what: 'finds the same items',
      action: AGAIN,
      earlier: earlierItems({ findingsHash: checks.findingsHash([{ text: 'The name is vague.' }], ['text']) }),
      response: { items: [{ text: 'The name is vague.' }] },
      output: undefined,
    },
  ],
};

test("a failed Check of any kind but repeat leaves its command's output, or its reason when it has none", async (t) => {
  const left: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  for (const [kind, failures] of Object.entries(FAILURES))
    for (const { what, earlier, output, ...pass } of failures) {
      const [after] = await passesOf(t, [pass], earlier);
      left[`${kind} ${what}`] = [after!.state, after!.outputs?.output];
      expected[`${kind} ${what}`] = ['failed', output];
    }
  assert.deepEqual(left, expected);
});

test("a Check's pass drops the output of the failure before it, as a failure drops a pass's evidence", async (t) => {
  const failed = { action: SUITE, ran: { code: 1, output: '1 problem' } };
  const passed = { action: SUITE, ran: { code: 0, output: 'no problem' } };
  assert.deepEqual(await passesOf(t, [failed, passed, failed]), [
    { state: 'failed', outputs: { output: '1 problem', cleanup: addSuite.CONFIRMED } },
    {
      state: 'passed',
      outputs: { evidence: { command: 'npm test', output: 'no problem' }, cleanup: addSuite.CONFIRMED },
    },
    { state: 'failed', outputs: { output: '1 problem', cleanup: addSuite.CONFIRMED } },
  ]);
});
