import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as approval from '../../lib/approval.ts';
import type * as effectErrors from '../../lib/effect-errors.ts';
import * as eventRead from '../../lib/event-read.ts';
import * as events from '../../lib/events.ts';
import * as outcome from '../../lib/outcome.ts';
import * as record from '../../lib/record.ts';
import * as terminal from '../../lib/terminal.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import * as endLines from '../support/end-lines.ts';
import * as support from '../support/execution-context.ts';
import * as surfaceWords from '../support/surface-words.ts';

const push = { vertex: 'green', visit: 1, action: 'push', recovery: 0 };
const runStop = { row: 'run-stop', rule: { table: 'fixed', row: 'run-stop' }, failureClass: 'auth' };

// Each identifying value is named once, under its Glossary term: the Effect, the Action, then the Vertex or Terminal.
test("a remote Action's run stop names its Effect, Action and Vertex once each, by their terms (#499)", () => {
  assert.equal(
    terminal.stopText({ vertex: 'green', action: 'push', recovery: 0 }, 'run-stop', { ...runStop, source: 'push' }),
    'A remote Action (Effect: push, Action: push, Vertex: green) failed with class auth, which stops the whole run.',
  );
});

test("a remote Action's run stop in a recovery pass names the pass after the Action id (#499)", () => {
  assert.equal(
    terminal.stopText({ vertex: 'green', action: 'push', recovery: 1 }, 'run-stop', { ...runStop, source: 'push' }),
    'A remote Action (Effect: push, Action: push (recovery 1), Vertex: green) failed with class auth, which stops ' +
      'the whole run.',
  );
});

test("a run stop of a Terminal's reporting Action names the Terminal in place of a Vertex (#499)", () => {
  assert.equal(
    terminal.stopText({ vertex: 'needs-human', action: 'end-comment', recovery: 0 }, 'run-stop', {
      ...runStop,
      source: 'comment',
    }),
    'A remote Action (Effect: comment, Action: end-comment, Terminal: needs-human) failed with class auth, which ' +
      'stops the whole run.',
  );
});

test("a remote Action's run stop at a cursor that names no Action leaves the Action out (#499)", () => {
  assert.equal(
    terminal.stopText({ vertex: 'green', action: null, recovery: 0 }, 'run-stop', { ...runStop, source: 'push' }),
    'A remote Action (Effect: push, Vertex: green) failed with class auth, which stops the whole run.',
  );
});

test("another Ticket's run stop and a Harness's keep their sentences", () => {
  assert.equal(
    terminal.stopText({ ...push, action: 'review' }, 'needs-human', {
      row: 'run-stopped',
      rule: { table: 'fixed', row: 'run-stopped' },
      failureClass: 'auth',
      source: 'push',
      runStopTicket: 21,
    }),
    'The push of Ticket #21 failed with class auth, which stops the whole run, so this Execution stopped ' +
      'before review.',
  );
  assert.equal(
    terminal.stopText({ ...push, action: 'red' }, 'run-stop', runStop),
    'The harness call at red failed with class auth, which stops the whole run.',
    "a Harness's run stop still names the harness call",
  );
});

const green = { vertex: 'green', action: 'implement', recovery: 1 };
const fixedStop = (row: string, more: Partial<terminal.StopResolution> = {}) => ({
  row,
  rule: { table: 'fixed', row },
  ...more,
});
// The sentence of each stop of the Transition Table's fixed rows, and of the Action Cap's, as a stopped Ticket's
// comment gives it (#430 D2 A); integrity-violation has one with the surfaces it broke and one without.
const FIXED_STOPS: [terminal.StopResolution, string][] = [
  [
    fixedStop('integrity-violation', { surfaces: ['index', 'head'] }),
    "The agent's Attempt at implement (recovery 1) broke an Integrity Assertion on the staged changes (the index) " +
      "and the branch's commit (HEAD), so the worktree was restored to its baseline head.",
  ],
  [
    fixedStop('integrity-violation'),
    'Test Immutability failed at implement (recovery 1): a committed test was changed.',
  ],
  [
    fixedStop('parse-exhausted'),
    'The agent gave no valid Structured Response at implement (recovery 1), even after the return-the-result nudge.',
  ],
  [
    fixedStop('handoff-exhausted'),
    'The agent at implement (recovery 1) kept handing its work off past its context budget until its hand-off ' +
      'budget ran out.',
  ],
  [
    fixedStop('timeout-exhausted'),
    'The harness call at implement (recovery 1) timed out or was killed, and so did its retry.',
  ],
  [
    fixedStop('transient-exhausted', { failureClass: 'server' }),
    'The harness call at implement (recovery 1) kept failing with class server until its retry budget ran out.',
  ],
  [
    fixedStop('run-stop', { failureClass: 'auth' }),
    'The harness call at implement (recovery 1) failed with class auth, which stops the whole run.',
  ],
  [
    fixedStop('unknown-failure', { failureClass: 'unknown' }),
    'The harness call at implement (recovery 1) failed with class unknown, which is never retried.',
  ],
  [
    fixedStop('action-cap', { actionCap: 40 }),
    'The Execution reached its Action Cap of 40 Attempts, so implement (recovery 1) at green did not run.',
  ],
];

// An unconfirmed cleanup leaves the Ticket Pending on a cleanup hold, which ends no Execution, so it has no sentence.
const PENDING_ROWS = ['cleanup-unconfirmed'];

test('each fixed row of the Transition Table stops an Action with its own sentence', () => {
  const stopRows = outcome.FIXED_ROWS.filter(({ direction }) => direction === 'stop').map(({ name }) => name);
  const listed = new Set([...PENDING_ROWS, ...FIXED_STOPS.map(([resolution]) => resolution.row)]);
  assert.deepEqual(
    stopRows.filter((row) => !listed.has(row)),
    [],
    'every stop row of the fixed table has its sentence here',
  );
  for (const [resolution, sentence] of FIXED_STOPS)
    assert.equal(terminal.stopText(green, 'needs-human', resolution), sentence, resolution.row ?? '');
});

test('an Integrity Violation names each surface it broke in words, never by its code name (#670)', () => {
  const surfaces = Object.entries(surfaceWords.SURFACE_WORDS);
  assert.deepEqual(
    surfaces.map(([surface]) => [
      surface,
      terminal.stopText(green, 'needs-human', fixedStop('integrity-violation', { surfaces: [surface] })),
    ]),
    surfaces.map(([surface, words]) => [
      surface,
      `The agent's Attempt at implement (recovery 1) broke an Integrity Assertion on ${words}, so the worktree was ` +
        'restored to its baseline head.',
    ]),
  );
});

// The error a remote comment at the green Vertex's push Action ends with, once the fake gh has failed it as queued.
function remoteError(context: support.ExecutionContext) {
  context.record.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  return support.rejection(support.remoteComment(context));
}
const ticketEnds = (commonDir: string, execution: string) =>
  eventRead.executionEvents(commonDir, execution).filter((event) => event.type === 'ticket_end');

test('a hold posts its reason with its advice, labels needs-human and lands held with ticket_end', async (t) => {
  const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
  fakeGh.labels.add(support.IN_PROGRESS_LABEL);
  const result = await terminal.hold(context, {
    name: 'dirty-state',
    terminalReasonText: 'The worktree has changes no Action made.',
    advice: 'Commit or discard them.',
  });
  assert.deepEqual(result, { outcome: 'needs-human', held: true });
  assert.equal(executionRecord.state, 'held');
  assert.deepEqual(executionRecord.terminalReason, {
    decidedBy: { hold: 'dirty-state' },
    outcome: null,
    rule: null,
    text: 'The worktree has changes no Action made.',
  });
  assert.equal(fakeGh.comments.length, 1);
  assert.ok(
    fakeGh.comments[0].body.includes(
      '**Terminal Reason:** The worktree has changes no Action made.\n\nCommit or discard them.',
    ),
    fakeGh.comments[0].body,
  );
  assert.deepEqual([...fakeGh.labels], [support.NEEDS_HUMAN_LABEL]);
  assert.deepEqual(
    ticketEnds(commonDir, executionRecord.execution).map((event) => event.outcome),
    ['needs-human'],
  );
});

test("an abandonment posts nothing, removes in-progress, and lands abandoned under the human's label", async (t) => {
  const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
  fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
  fakeGh.labels.add(support.IN_PROGRESS_LABEL);
  const result = await terminal.abandon(context, { terminalReasonText: 'A human took it.', inProgress: true });
  assert.deepEqual(result, { outcome: 'abandoned' });
  assert.equal(executionRecord.state, 'abandoned');
  assert.deepEqual(executionRecord.terminalReason?.decidedBy, { label: support.NEEDS_HUMAN_LABEL });
  assert.deepEqual(fakeGh.comments, []);
  assert.deepEqual([...fakeGh.labels], [support.NEEDS_HUMAN_LABEL]);
  assert.deepEqual(
    ticketEnds(commonDir, executionRecord.execution).map((event) => event.outcome),
    ['abandoned'],
  );
});

test('an unexpected fault names the Action it stopped at and posts its error', async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, recovery: 1, attempt: 1 };
  const result = await terminal.fault(context, new Error('git exploded'));
  assert.deepEqual(result, { outcome: 'needs-human', fault: true });
  assert.equal(executionRecord.state, 'fault');
  assert.deepEqual(executionRecord.terminalReason, {
    decidedBy: { vertex: 'green', visit: 1, action: 'push', recovery: 1 },
    outcome: null,
    rule: null,
    text:
      'An unexpected fault stopped the Execution at push (recovery 1); the error is in this comment and on ' +
      'ticket_end.',
  });
  // A fault that cut off no Terminal posts its error once, fenced, and no detail (#567).
  assert.equal(fakeGh.comments[0].body.split('```\ngit exploded\n```').length - 1, 1, fakeGh.comments[0].body);
});

// The Terminal Reason of a fault from `failed`, a remote comment at the green Vertex's push Action whose failures the
// case queued, found with the cursor moved to `place` (#499).
async function faultTextAt(
  { context, executionRecord }: Awaited<ReturnType<typeof support.executionContext>>,
  place: Partial<record.Cursor>,
) {
  const err = await remoteError(context);
  executionRecord.cursor = { ...executionRecord.cursor, ...place };
  await terminal.fault(context, err);
  return executionRecord.terminalReason?.text;
}
// A remote comment whose two retries GitHub fails as it failed its first launch, with HTTP 502.
async function retriesSpentAt(t: TestContext, place: Partial<record.Cursor>) {
  const fixture = await support.executionContext(t);
  fixture.fakeGh.fail({ matches: support.commentPost, status: 502 });
  fixture.fakeGh.fail({ matches: support.commentPost, status: 502 });
  fixture.fakeGh.fail({ matches: support.commentPost, status: 502 });
  return faultTextAt(fixture, place);
}
// A remote comment GitHub refuses for good, with HTTP 403.
async function refusedAt(t: TestContext, place: Partial<record.Cursor>) {
  const fixture = await support.executionContext(t);
  fixture.fakeGh.fail({ matches: support.commentPost, status: 403 });
  return faultTextAt(fixture, place);
}

test('a fault whose transient retries ran out says so with its HTTP status, then names where (#499)', async (t) => {
  assert.equal(
    await retriesSpentAt(t, {}),
    'A transient GitHub failure (HTTP 502) persisted after 2 retries (Action: push, Vertex: green); the error is in ' +
      'this comment and on ticket_end.',
  );
});

test('a fault whose retries ran out in a recovery pass names the pass after the Action id (#499)', async (t) => {
  assert.equal(
    await retriesSpentAt(t, { recovery: 1 }),
    'A transient GitHub failure (HTTP 502) persisted after 2 retries (Action: push (recovery 1), Vertex: green); ' +
      'the error is in this comment and on ticket_end.',
  );
});

test("a fault whose retries ran out at a Terminal's reporting Action names the Terminal (#499)", async (t) => {
  assert.equal(
    await retriesSpentAt(t, { vertex: 'needs-human', action: 'end-comment' }),
    'A transient GitHub failure (HTTP 502) persisted after 2 retries (Action: end-comment, Terminal: needs-human); ' +
      'the error is in this comment and on ticket_end.',
  );
});

test('a fault whose retries ran out at a cursor that names no Action names its Vertex alone (#499)', async (t) => {
  assert.equal(
    await retriesSpentAt(t, { action: null }),
    'A transient GitHub failure (HTTP 502) persisted after 2 retries (Vertex: green); the error is in this comment ' +
      'and on ticket_end.',
  );
});

test('a fault whose retries ran out at a Terminal, at no Action, names the Terminal alone (#499)', async (t) => {
  assert.equal(
    await retriesSpentAt(t, { vertex: 'ready-for-qa', action: null }),
    'A transient GitHub failure (HTTP 502) persisted after 2 retries (Terminal: ready-for-qa); the error is in this ' +
      'comment and on ticket_end.',
  );
});

test('a fault from a final remote failure names its Effect, Action and Vertex once each (#499)', async (t) => {
  assert.equal(
    await refusedAt(t, {}),
    'A remote Action (Effect: comment, Action: push, Vertex: green) failed with class permission (HTTP 403), which ' +
      'faults only this Ticket; the error is in this comment and on ticket_end.',
  );
});

test('a fault from a final remote failure in a recovery pass names the pass after the Action id (#499)', async (t) => {
  assert.equal(
    await refusedAt(t, { recovery: 1 }),
    'A remote Action (Effect: comment, Action: push (recovery 1), Vertex: green) failed with class permission ' +
      '(HTTP 403), which faults only this Ticket; the error is in this comment and on ticket_end.',
  );
});

test("a fault from a final remote failure of a Terminal's reporting Action names the Terminal (#499)", async (t) => {
  assert.equal(
    await refusedAt(t, { vertex: 'needs-human', action: 'end-comment' }),
    'A remote Action (Effect: comment, Action: end-comment, Terminal: needs-human) failed with class permission ' +
      '(HTTP 403), which faults only this Ticket; the error is in this comment and on ticket_end.',
  );
});

test('a fault from a final remote failure at a cursor that names no Action leaves the Action out (#499)', async (t) => {
  assert.equal(
    await refusedAt(t, { action: null }),
    'A remote Action (Effect: comment, Vertex: green) failed with class permission (HTTP 403), which faults only ' +
      'this Ticket; the error is in this comment and on ticket_end.',
  );
});

test('a final remote failure at a Terminal, at no Action, names its Effect and Terminal (#499)', async (t) => {
  assert.equal(
    await refusedAt(t, { vertex: 'ready-for-qa', action: null }),
    'A remote Action (Effect: comment, Terminal: ready-for-qa) failed with class permission (HTTP 403), which ' +
      'faults only this Ticket; the error is in this comment and on ticket_end.',
  );
});

// Each Terminal that saves a stop detail, by the lib function that writes it: the Terminal begun, as its writer begins
// it, with a detail naming a local directory.
const DETAILED_STOPS: [string, (context: support.ExecutionContext, detail: string) => Promise<unknown>][] = [
  [
    'terminal.ts:hold',
    (context, detail) => terminal.hold(context, { name: 'dirty-worktree', terminalReasonText: 'Dirty.', detail }),
  ],
  [
    'terminal.ts:runStopAt',
    (context, detail) => {
      context.record.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
      return terminal.endEarly(context, {
        next: 'run-stop',
        failureClass: 'auth',
        source: 'push',
        detail,
        reason: 'A.',
      });
    },
  ],
  ...(['a failed Check', 'a hand-off note'] as const).map(
    (kind): [string, (context: support.ExecutionContext, detail: string) => Promise<unknown>] => [
      `visit-runner.ts:stopOf (${kind})`,
      (context, detail) => {
        context.record.cursor = record.terminalCursor('needs-human');
        context.record.terminalReason = {
          decidedBy: { ...push },
          outcome: kind === 'a failed Check' ? 'failed' : 'harness-handoff',
          rule: null,
          text: `It stopped with ${kind}.`,
        };
        const outcomeName = context.record.terminalReason.outcome!;
        return terminal.terminal(context, 'needs-human', { outcome: outcomeName, actionRef: { ...push }, detail });
      },
    ],
  ),
];

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a fault that interrupts a saved Terminal stop posts its detail, fenced and redacted, in the fault comment', async (t) => {
  for (const [site, begin] of DETAILED_STOPS) {
    const { context, fakeGh } = await support.executionContext(t);
    // The Terminal's own comment fails once its stop is saved, and the fault's posts.
    fakeGh.fail({ matches: support.commentPost, status: 403 });
    const err = await support.rejection(begin(context, `${site} detail at ${homedir()}`));
    await terminal.fault(context, err);
    const body = fakeGh.comments.at(-1)?.body ?? '';
    assert.match(body, /\*\*Interrupted:\*\* the needs-human Terminal/, `${site}: ${body}`);
    assert.ok(body.includes(`\`\`\`\n${site} detail at [local]\n\`\`\``), `${site}: ${body}`);
    assert.ok(!body.includes(homedir()), `${site}: the detail is redacted`);
  }
});

// Which end is kept is known from the interrupted Terminal Reason's rule: a reply keeps its start, not its last lines.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a fault that interrupts a Decision's end cuts its reply to its first and last lines within 3,000 characters (#774)", async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  const reply = Array.from({ length: 20 }, (_, index) => `${String(index).padStart(3, '0')} ${'x'.repeat(995)}`);
  const detail = ['Reply from the-owner:', ...reply].join('\n');
  executionRecord.cursor = record.terminalCursor('needs-human');
  executionRecord.terminalReason = {
    decidedBy: { vertex: 'approve', visit: 1, action: 'ask', recovery: 0 },
    outcome: 'rejected',
    rule: { table: 'fixed', row: 'decision' },
    text: 'The Decision at approve was rejected.',
  };
  executionRecord.terminalStop = terminalReport.declaredStop({ outcome: 'rejected', detail });
  await terminal.fault(context, new Error('git exploded'));
  const body = fakeGh.comments[0]!.body;
  assert.ok(
    body.includes(
      '**Interrupted:** the needs-human Terminal, whose Terminal Reason was: The Decision at approve was rejected.',
    ),
    body.slice(0, 400),
  );
  // The label line and one line are 1,022 characters, and a second would pass the half a cut text's start has.
  const kept = `\n\`\`\`\nReply from the-owner:\n000 ${'x'.repeat(995)}\n[... 18 lines, `;
  assert.ok(body.includes(kept), `${body.slice(0, 400)} ... ${body.slice(-1200)}`);
});

test("another Execution's run stop is a needs-human resolution naming its class, Ticket and source", async (t) => {
  const { context } = await support.executionContext(t);
  assert.equal(terminal.runStopped(context), null);
  context.runState.stop = { failureClass: 'auth', ticket: 21, source: 'push' };
  assert.deepEqual(terminal.runStopped(context), {
    outcome: 'needs-human',
    direction: 'stop',
    row: 'run-stopped',
    rule: { table: 'fixed', row: 'run-stopped' },
    failureClass: 'auth',
    runStopTicket: 21,
    source: 'push',
  });
});

test('a Terminal Reason names the deciding Action, its Outcome and its rule', () => {
  const decidingRef = { ...push, procedure: 'implement' };
  assert.deepEqual(terminal.terminalReason(decidingRef, 'failed', { rule: { table: 'failed', row: 1 } }, 'Why.'), {
    decidedBy: { vertex: 'green', visit: 1, action: 'push', recovery: 0 },
    outcome: 'failed',
    rule: { table: 'failed', row: 1 },
    text: 'Why.',
  });
});

test('a Terminal Reason names an Action by its id, and its recovery pass when it has one', () => {
  assert.equal(terminal.actionText({ action: 'green', recovery: 0 }), 'green');
  assert.equal(terminal.actionText({ action: 'green', recovery: 2 }), 'green (recovery 2)');
});

test('a run stop found during a backoff ends the Execution at needs-human, naming the Action it stopped', async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  context.runState.stop = { failureClass: 'auth', ticket: 21, source: 'push' };
  const result = await terminal.endEarly(context, { next: 'run-stopped', retrying: true, reason: 'Stopped.' });
  assert.deepEqual(result, { outcome: 'needs-human' });
  assert.deepEqual(executionRecord.terminalReason, {
    decidedBy: { vertex: 'green', visit: 1, action: 'push', recovery: 0 },
    outcome: 'needs-human',
    rule: { table: 'fixed', row: 'run-stopped' },
    text:
      'The push of Ticket #21 failed with class auth, which stops the whole run, so this Execution stopped while ' +
      'waiting to retry push; its retry is kept as saved.',
  });
});

test("a remote Action's run stop is decided as a run-stop Terminal with its class and detail", async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  await terminal.endEarly(context, {
    next: 'run-stop',
    failureClass: 'auth',
    source: 'push',
    detail: 'HTTP 401',
    reason: 'The push failed with class auth.',
  });
  assert.equal(
    executionRecord.terminalReason?.text,
    'A remote Action (Effect: push, Action: push, Vertex: green) failed with class auth, which stops the whole run.',
  );
  assert.equal(executionRecord.terminalStop?.outcome, 'run-stop');
  assert.equal(executionRecord.terminalStop?.failureClass, 'auth');
  assert.equal(executionRecord.terminalStop?.detail, 'HTTP 401');
});

test('a hold or an abandonment is decided as its own Terminal', async (t) => {
  const held = await support.executionContext(t);
  assert.deepEqual(await terminal.endEarly(held.context, { next: 'hold', name: 'conflict', reason: 'It conflicts.' }), {
    outcome: 'needs-human',
    held: true,
  });
  assert.deepEqual(held.executionRecord.terminalReason?.decidedBy, { hold: 'conflict' });
  const abandoned = await support.executionContext(t);
  assert.deepEqual(
    await terminal.endEarly(abandoned.context, {
      next: 'abandon',
      cursor: abandoned.executionRecord.cursor,
      reason: 'A human took it.',
      inProgress: false,
    }),
    { outcome: 'abandoned' },
  );
});

test("a decision found by a Terminal's own retry is taken by the Terminal", async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: 'needs-human', rule: null, text: 'Stopped.' };
  fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  const result = await terminal.terminal(context, 'needs-human', { outcome: 'needs-human' });
  assert.deepEqual(result, { outcome: 'abandoned' }, "the human's label found before the retry abandons it");
  assert.deepEqual(fakeGh.comments, []);
  assert.deepEqual(executionRecord.terminalReason.decidedBy, { label: support.NEEDS_HUMAN_LABEL });
});

// Each hold and abandonment an Action can end its Execution with (effectErrors.Ending), as endEarly decides it.
const HOLD_AND_ABANDON: { kind: string; ending: (cursor: record.Cursor) => effectErrors.Ending; key: object }[] = [
  {
    kind: 'a hold',
    ending: () => ({ next: 'hold', name: 'conflict', reason: 'It conflicts.' }),
    key: { hold: 'conflict' },
  },
  {
    kind: 'an abandonment',
    ending: (cursor) => ({ next: 'abandon', cursor, reason: 'A human took it.', inProgress: false }),
    key: { label: support.NEEDS_HUMAN_LABEL },
  },
];
const GREEN_VISIT = { vertex: 'green', visit: 1, action: null, recovery: 0, attempt: 1 };

for (const { kind, ending, key } of HOLD_AND_ABANDON) {
  test(`${kind} inside a Visit names it, and the Action and Recovery Number the cursor is at (#341)`, async (t) => {
    const atAction = await support.executionContext(t);
    atAction.executionRecord.visits.set('green', 1);
    atAction.executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, recovery: 1, attempt: 1 };
    await terminal.endEarly(atAction.context, ending(atAction.executionRecord.cursor));
    assert.deepEqual(atAction.executionRecord.terminalReason?.decidedBy, {
      ...key,
      vertex: 'green',
      visit: 1,
      action: 'push',
      recovery: 1,
    });
    const atNoAction = await support.executionContext(t);
    atNoAction.executionRecord.visits.set('green', 1);
    atNoAction.executionRecord.cursor = { ...GREEN_VISIT };
    await terminal.endEarly(atNoAction.context, ending(atNoAction.executionRecord.cursor));
    assert.deepEqual(atNoAction.executionRecord.terminalReason?.decidedBy, {
      ...key,
      vertex: 'green',
      visit: 1,
      action: null,
      recovery: 0,
    });
  });

  test(`${kind} outside every Visit names none (#341)`, async (t) => {
    const cases: [string, (executionRecord: record.ExecutionRecord) => void][] = [
      ['a fresh Execution', () => {}],
      [
        "the next Vertex's cursor, saved before its entry",
        (executionRecord) => {
          executionRecord.visits.set('red', 1);
          executionRecord.cursor = { ...GREEN_VISIT };
        },
      ],
      [
        'a Terminal cursor',
        (executionRecord) => {
          executionRecord.visits.set('green', 1);
          executionRecord.cursor = record.terminalCursor('needs-human');
        },
      ],
      [
        "an earlier hold's reason, on the next Vertex's cursor before its entry",
        (executionRecord) => {
          // The hold's Visit was entered and its stop names no Action, so only the cursor, at no Terminal, refuses it.
          executionRecord.visits.set('review', 2);
          executionRecord.cursor = { ...GREEN_VISIT };
          executionRecord.terminalStop = terminalReport.declaredStop({ outcome: 'needs-human', held: true });
          executionRecord.terminalReason = {
            decidedBy: { hold: 'earlier', vertex: 'review', visit: 2, action: 'comment', recovery: 0 },
            outcome: null,
            rule: null,
            text: 'Held earlier.',
          };
        },
      ],
    ];
    for (const [name, place] of cases) {
      const { context, executionRecord } = await support.executionContext(t);
      place(executionRecord);
      await terminal.endEarly(context, ending(executionRecord.cursor));
      assert.deepEqual(executionRecord.terminalReason?.decidedBy, key, name);
    }
  });
}

test("an abandonment found by a hold's own report keeps the Visit the hold named (#341)", async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.visits.set('green', 1);
  executionRecord.cursor = { ...GREEN_VISIT };
  // The hold's comment fails, and its retry finds the human's label.
  fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  const result = await terminal.hold(context, { name: 'dirty-worktree', terminalReasonText: 'It is dirty.' });
  assert.deepEqual(result, { outcome: 'abandoned' });
  assert.deepEqual(executionRecord.terminalReason?.decidedBy, {
    label: support.NEEDS_HUMAN_LABEL,
    vertex: 'green',
    visit: 1,
    action: null,
    recovery: 0,
  });
});

// The stop a Visit that took its Edge saves: an Action's that stopped it, or none when the Visit completed.
const EDGE_STOPS: [string, terminalReport.StopDeclaration | undefined][] = [
  ['an Action that stopped its Visit', { outcome: 'failed', actionRef: { ...support.PUSH_ACTION_IDENTITY } }],
  ['a Visit that completed', undefined],
];

test("an abandonment found by an end's own report names no Visit, as its Visit took its Edge (#341)", async (t) => {
  for (const [name, stop] of EDGE_STOPS) {
    const { context, executionRecord, fakeGh } = await support.executionContext(t);
    executionRecord.visits.set('green', 1);
    executionRecord.cursor = record.terminalCursor('needs-human');
    executionRecord.terminalReason = {
      decidedBy: { vertex: 'green', visit: 1, action: 'push', recovery: 0 },
      outcome: 'failed',
      rule: null,
      text: 'It failed.',
    };
    fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
    fakeGh.fail({ matches: support.commentPost, status: 502 });
    assert.deepEqual(await terminal.terminal(context, 'needs-human', stop), { outcome: 'abandoned' }, name);
    assert.deepEqual(executionRecord.terminalReason.decidedBy, { label: support.NEEDS_HUMAN_LABEL }, name);
  }
});

// A run stop, this Execution's own or another's found in a backoff, cuts its Visit off without taking an Edge (D5B).
const RUN_STOPS: [string, effectErrors.Ending][] = [
  ['a run stop', { next: 'run-stop', failureClass: 'auth', source: 'push', detail: 'HTTP 401', reason: 'Auth.' }],
  ['a run stop found in a backoff', { next: 'run-stopped', retrying: true, reason: 'Stopped.' }],
];

test("an abandonment found by a run stop's own report keeps the Visit the run stop cut off (#341)", async (t) => {
  for (const [name, ending] of RUN_STOPS) {
    const { context, executionRecord, fakeGh } = await support.executionContext(t);
    executionRecord.visits.set('green', 1);
    executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
    context.runState.stop = { failureClass: 'auth', ticket: 21, source: 'push' };
    fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
    fakeGh.fail({ matches: support.commentPost, status: 502 });
    assert.deepEqual(await terminal.endEarly(context, ending), { outcome: 'abandoned' }, name);
    assert.deepEqual(
      executionRecord.terminalReason?.decidedBy,
      { label: support.NEEDS_HUMAN_LABEL, vertex: 'green', visit: 1, action: 'push', recovery: 0 },
      name,
    );
  }
});

test("an abandonment found by a fault's own report keeps the Visit the fault cut off (#341)", async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.visits.set('green', 1);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  // The fault's comment fails, and its retry finds the human's label.
  fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  assert.deepEqual(await terminal.fault(context, new Error('harness exploded')), { outcome: 'abandoned' });
  assert.deepEqual(executionRecord.terminalReason?.decidedBy, {
    label: support.NEEDS_HUMAN_LABEL,
    vertex: 'green',
    visit: 1,
    action: 'push',
    recovery: 0,
  });
});

test("an abandonment found by a fault's own report outside every Visit names none (#341)", async (t) => {
  const cases: [string, (executionRecord: record.ExecutionRecord) => void][] = [
    [
      "a fault in an end's report",
      (executionRecord) => {
        executionRecord.visits.set('publish', 1);
        executionRecord.cursor = record.terminalCursor('ready-for-qa');
      },
    ],
    [
      "a fault at the next Vertex's cursor, before its entry",
      (executionRecord) => {
        executionRecord.visits.set('red', 1);
        executionRecord.cursor = { ...GREEN_VISIT };
      },
    ],
  ];
  for (const [name, place] of cases) {
    const { context, executionRecord, fakeGh } = await support.executionContext(t);
    place(executionRecord);
    fakeGh.labels.add(support.NEEDS_HUMAN_LABEL);
    fakeGh.fail({ matches: support.commentPost, status: 502 });
    assert.deepEqual(await terminal.fault(context, new Error('exploded')), { outcome: 'abandoned' }, name);
    assert.deepEqual(executionRecord.terminalReason?.decidedBy, { label: support.NEEDS_HUMAN_LABEL }, name);
  }
});

// Where a decidedBy is built: lib/terminal.ts decides one, and the row reader rebuilds one that was saved.
const BUILDS_DECIDED_BY = new Set(['terminal.ts', 'record-read.ts']);

// A write of decidedBy: as a key, by assignment or as a shorthand property; not its type or a read.
const DECIDED_BY_WRITE = /\bdecidedBy\s*(:(?!\s*DecidedBy\b)|=(?!=)|[,}])/;

// Every hold and abandonment reason is built in this module, where it reads the Visit the cursor is in (#341).
test('no lib module but lib/terminal.ts decides a Terminal Reason decidedBy (#341)', () => {
  const writes = ["decidedBy: { hold: 'x' }", "reason.decidedBy = { hold: 'x' }", "{ decidedBy, text: '' }"];
  const reads = ['decidedBy: DecidedBy;', "decidedBy?.hold === 'x'", 'reason.decidedBy === other'];
  assert.deepEqual(
    [...writes, ...reads].map((text) => DECIDED_BY_WRITE.test(text)),
    [true, true, true, false, false, false],
  );
  const writers = readdirSync('lib', { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !BUILDS_DECIDED_BY.has(path) && DECIDED_BY_WRITE.test(readFileSync(join('lib', path), 'utf8')));
  assert.deepEqual(writers, []);
});

// Every way an Action can end its Execution early (effectErrors.Ending), keyed by kind so a new kind fails the type
// check here, with the end line it prints: none of its own before its Terminal lands, and the Pending line for a
// Pending Ticket, which lands no Terminal (#670).
const EARLY_ENDINGS: Record<effectErrors.Ending['next'], (cursor: record.Cursor) => effectErrors.Ending> = {
  hold: () => ({ next: 'hold', name: 'conflict', reason: 'It conflicts.', advice: 'Resolve it.' }),
  abandon: (cursor) => ({ next: 'abandon', cursor, reason: 'A human took it.', inProgress: false }),
  'run-stopped': () => ({ next: 'run-stopped', retrying: true, reason: 'Stopped.' }),
  'run-stop': () => ({
    next: 'run-stop',
    failureClass: 'auth',
    source: 'push',
    detail: 'HTTP 401',
    reason: 'The push failed with class auth.',
  }),
  pending: () => ({ next: 'pending', reason: 'It waits for its Decision.' }),
};

test('an Execution ended early prints its end once, as the Terminal it lands at, with its reason (#670)', async (t) => {
  for (const [kind, ending] of Object.entries(EARLY_ENDINGS)) {
    const { context, executionRecord, logs } = await support.executionContext(t);
    executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
    if (kind === 'run-stopped') context.runState.stop = { failureClass: 'auth', ticket: 21, source: 'push' };
    const result = await terminal.endEarly(context, ending(executionRecord.cursor));
    const advice = kind === 'hold' ? ' Resolve it.' : '';
    const ended = [`#${support.TICKET} ${result.outcome}: ${executionRecord.terminalReason?.text}${advice}`];
    // A Pending Ticket lands no Terminal: it keeps its pending line and prints no end.
    if (kind === 'pending')
      assert.deepEqual(logs, [`#${support.TICKET} pending: It waits for its Decision.`], `${kind}: its pending line`);
    assert.deepEqual(
      endLines.endLines(logs, support.TICKET),
      kind === 'pending' ? [] : ended,
      `${kind}: ${JSON.stringify(logs)}`,
    );
  }
});

test('a run stop that finds a Ticket waiting on its request prints its pending line, not an end (#670)', async (t) => {
  const { context, executionRecord, logs } = await support.executionContext(t);
  executionRecord.approvalRequest = approval.request({
    execution: executionRecord.execution,
    vertex: 'green',
    visit: 1,
    head: 'head',
    body: 'body',
    configHash: 'hash',
  });
  context.runState.stop = { failureClass: 'auth', ticket: 21, source: 'push' };
  const result = await terminal.endEarly(context, { next: 'run-stopped', retrying: false, reason: 'Stopped.' });
  assert.equal(result.outcome, 'pending');
  assert.deepEqual(logs, [`#${support.TICKET} pending: Stopped.`]);
});
