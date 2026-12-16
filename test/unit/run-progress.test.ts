// The lines a Run prints as a Visit starts and as each Action ends, and the Execution's running cost they carry (#720).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as events from '../../lib/events.ts';
import * as contract from '../../lib/harnesses/contract.ts';
import * as labels from '../../lib/labels.ts';
import * as marker from '../../lib/marker.ts';
import * as runProgress from '../../lib/run-progress.ts';
import * as writeAhead from '../../lib/write-ahead.ts';

const OK = { outcome: 'ok', direction: 'advance', rule: { table: 'fixed', row: 'ok' } } as const;
const IN_REVIEW = { vertex: 'reviewer', visit: 2, recovery: 0 };

// A Usage of the counts a case names, every other one null, as a Harness leaves what it does not report.
const usageOf = (counts: Partial<events.Usage>): events.Usage => ({ ...contract.usageOf(() => null), ...counts });

// What one agent call, made by `run`, leaves in the write-ahead log: its completion's evidence holds its own Usage.
function callBy(run: string, counts: Partial<events.Usage>): writeAhead.WriteAheadEntry[] {
  const actionMarker = marker.formatMarker({ execution: '15.abc123', ...IN_REVIEW, action: 'review', run, attempt: 1 });
  const resolution = { ...OK, row: null, check: null, retryAfterMs: null, retryKind: null, failureClass: null };
  const evidence = { ...resolution, usageDelta: usageOf(counts) };
  return [
    writeAhead.entryOf('intent', actionMarker, 'call'),
    writeAhead.entryOf('evidence', actionMarker, 'call', { evidence }),
    writeAhead.entryOf('complete', actionMarker, 'call'),
  ];
}

const recordOf = (...calls: writeAhead.WriteAheadEntry[][]) => ({ ticket: 15, writeAheadLog: calls.flat() });

// The Action Event gg writes for a deterministic Action: a Check or an Effect.
const ended = (fields: events.EventInput<'action'>) =>
  events.actionEvent({
    flow: 'default',
    configHash: 'x',
    launchProfile: null,
    confinement: null,
    ticket: 15,
    owner: { kind: 'ticket', number: 15 },
    run: 'r2',
    execution: '15.abc123',
    procedure: 'review',
    attempt: 1,
    signals: {},
    ...IN_REVIEW,
    ...OK,
    ...fields,
  });

// The Action Event gg writes for an Agent's call, which spent `delta`.
const agentEnded = (delta: Partial<events.Usage>, fields: events.EventInput<'action'>) =>
  ended({
    agent: true,
    action: 'review',
    agentCliVersion: null,
    effort: null,
    effectiveEffort: null,
    repositoryDigest: null,
    personaHash: 'x',
    fallback: null,
    tools: null,
    sessionInit: null,
    sessionId: null,
    sessionLineage: null,
    transcriptPath: null,
    usage: { cumulative: usageOf(delta), delta: usageOf(delta) },
    exitCode: 0,
    exitSignal: null,
    finalEventSubtype: null,
    permissionDenials: null,
    commandsRun: null,
    ...fields,
  });

test("a Visit's start names the Ticket, the Vertex, the Visit and what the Execution has spent", () => {
  assert.equal(
    runProgress.visitLine(recordOf(callBy('r1', { costUsd: 1.5 })), { vertex: 'green', visit: 3, resumed: false }),
    '#15 green visit 3 started; spent $1.50',
  );
});

test('a Visit a later Run re-enters says it resumed', () => {
  assert.equal(
    runProgress.visitLine(recordOf(), { vertex: 'owner-questions', visit: 1, resumed: true }),
    '#15 owner-questions visit 1 resumed; spent $0.00',
  );
});

test("the running cost adds each call's own cost, over every Run of the Execution, and no Effect's evidence", () => {
  const commitMarker = marker.formatMarker({
    execution: '15.abc123',
    ...IN_REVIEW,
    action: 'commit',
    run: 'r1',
    attempt: 1,
  });
  const commit = [writeAhead.entryOf('evidence', commitMarker, 'commit', { evidence: { sha: 'abc' } })];
  const executionRecord = recordOf(callBy('r1', { costUsd: 4.08 }), commit, callBy('r2', { costUsd: 2.76 }));

  assert.equal(
    runProgress.visitLine(executionRecord, { vertex: 'green', visit: 1, resumed: false }),
    '#15 green visit 1 started; spent $6.84',
  );
});

test('the running cost says how many calls reported none', () => {
  const executionRecord = recordOf(
    callBy('r1', { costUsd: 2.51 }),
    callBy('r1', { costUsd: null }),
    callBy('r2', { costUsd: null }),
  );

  assert.equal(
    runProgress.visitLine(executionRecord, { vertex: 'green', visit: 1, resumed: false }),
    '#15 green visit 1 started; spent $2.51 + 2 without a cost',
  );
});

test('a call that reported a cost of zero is not one without a cost', () => {
  const free = { costUsd: 0 };

  assert.equal(
    runProgress.actionLine(
      recordOf(callBy('r1', free)),
      agentEnded(free, { durationMs: 1000, harness: 'claude', model: 'haiku', effectiveModel: null }),
    ),
    '#15 reviewer visit 2: review ok, 1s, $0.00, claude haiku; spent $0.00',
  );
});

test("a deterministic Action's end names its Vertex, Visit, Action, outcome and time, and no cost", () => {
  assert.equal(
    runProgress.actionLine(
      recordOf(callBy('r1', { costUsd: 1.5 })),
      ended({ vertex: 'baseline', visit: 1, action: 'test', outcome: 'failed', durationMs: 4000 }),
    ),
    '#15 baseline visit 1: test failed, 4s',
  );
});

test("an Agent's Action's end adds its own cost, its Harness and the model it ran on, and the running cost", () => {
  const delta = { costUsd: 0.4 };

  assert.equal(
    runProgress.actionLine(
      recordOf(callBy('r1', { costUsd: 1.5 }), callBy('r2', delta)),
      agentEnded(delta, {
        outcome: 'changes-requested',
        durationMs: 9000,
        harness: 'claude',
        model: 'opus',
        effectiveModel: 'claude-opus-5-5',
      }),
    ),
    '#15 reviewer visit 2: review changes-requested, 9s, $0.40, claude claude-opus-5-5; spent $1.90',
  );
});

test("a call whose Harness reports no cost says so, with the call's input, cached and output tokens", () => {
  const delta = { costUsd: null, inputTokens: 80302, cacheReadTokens: 578226, outputTokens: 6171 };

  assert.equal(
    runProgress.actionLine(
      recordOf(callBy('r1', { costUsd: 2.51 }), callBy('r2', delta)),
      agentEnded(delta, { durationMs: 1000, harness: 'codex', model: 'gpt-6.1-sol', effectiveModel: 'gpt-6.1-sol' }),
    ),
    '#15 reviewer visit 2: review ok, 1s, no cost reported (80302 in, 578226 cached, 6171 out), codex gpt-6.1-sol; ' +
      'spent $2.51 + 1 without a cost',
  );
});

test("a cut-off call's counts are unknown, never zero, and with no model known its Harness stands alone", () => {
  assert.equal(
    runProgress.actionLine(
      recordOf(callBy('r1', {})),
      agentEnded({}, { outcome: 'interrupted', durationMs: 0, harness: 'claude', model: null, effectiveModel: null }),
    ),
    '#15 reviewer visit 2: review interrupted, 0s, no cost reported (unknown in, unknown cached, unknown out), ' +
      'claude; spent $0.00 + 1 without a cost',
  );
});

test('an Action that took a minute or more gives its minutes and seconds, rounded to the second first', () => {
  const lineAfter = (durationMs: number) => runProgress.actionLine(recordOf(), ended({ action: 'test', durationMs }));

  assert.deepEqual(
    [lineAfter(59_400), lineAfter(59_600), lineAfter(583_000), lineAfter(3_845_000)],
    [
      '#15 reviewer visit 2: test ok, 59s',
      '#15 reviewer visit 2: test ok, 1m 0s',
      '#15 reviewer visit 2: test ok, 9m 43s',
      '#15 reviewer visit 2: test ok, 64m 5s',
    ],
  );
});

test('an Action at any end state, as an admission hold or a Terminal report has, gives no line', () => {
  assert.deepEqual(
    labels.END_STATES.map((vertex) => [
      vertex,
      runProgress.actionLine(recordOf(), ended({ vertex, action: 'comment', durationMs: 1000 })),
    ]),
    [
      ['ready-for-qa', null],
      ['needs-human', null],
      ['needs-replan', null],
    ],
  );
});
