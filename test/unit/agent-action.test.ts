import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type * as events from '../../lib/events.ts';
import * as claude from '../../lib/harnesses/claude.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import * as outcome from '../../lib/outcome.ts';
import type * as referencePaths from '../../lib/reference-paths.ts';
import { attemptMarker, attemptsOf, loadTicket } from '../support/execution-reads.ts';
import * as addSuite from '../support/add-suite.ts';
import * as backoffRunStop from '../support/backoff-run-stop.ts';
import * as crashResume from '../support/crash-resume.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import { RIGHT_ADD, WRONG_ADD, greenFixture, stopReason } from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as remoteFailures from '../support/remote-failures.ts';

// Past its contextBudget an agent ends its Attempt handed off, with a note of what remains; the next Attempt of the
// same Action starts a fresh Session with that note, and the handed-off Session stays on the record (#430).

const GREEN = { vertex: 'green', visit: 1, action: 'green' };
const greenAt = (attempt: number, recovery = 0) => keys.responseKey({ ...GREEN, attempt, recovery });
const GREEN_RETRIES = keys.retryKey({ ...GREEN, recovery: 0 });
const GREEN_SESSION = keys.sessionKey(GREEN);
const NOTE = 'lib/add.mjs is written; run the suite and report what it says.';

// A budgeted Agent's answer carries the hand-off note, empty unless it hands off.
const handOff = (note: string): fakeHarness.ScriptedResponse => ({
  files: {},
  response: { ...golden.greenResponse, claim: 'handed-off', handoff: note },
});
const finishing = (add: string): fakeHarness.ScriptedResponse => ({
  files: { 'lib/add.mjs': add },
  response: { ...golden.greenResponse, handoff: '' },
});

// The golden Execution with green on an Agent of its own whose contextBudget is set; red keeps the implementer, which
// has none.
async function budgetedFixture(t: TestContext, responses: fakeHarness.ScriptedResponses) {
  const fixture = await greenFixture(t, { responses });
  golden.configure(fixture, (configured) => {
    const budgeted = { ...configured.agents.implementer!, contextBudget: 150000 };
    configured.agents.budgeted = budgeted;
    configured.flows.golden!.ticket.vertices.green!.use = 'budgeted';
  });
  return fixture;
}

// Deletes a call's transcript as the call returns, so no later call can resume its Session.
function loseTranscript(fixture: golden.GoldenFixture, lost: string) {
  const run = fixture.harness.run;
  fixture.harness.run = async (call, hooks) => {
    const called = await run(call, hooks);
    if (call.marker === lost) rmSync(called.result.transcriptPath!);
    return called;
  };
}

// green's agent Attempts, each with its Session.
const greenCalls = (fixture: golden.GoldenFixture) =>
  attemptsOf(fixture, 'green', 'green').filter((event): event is events.AgentActionEvent => 'sessionId' in event);
const rowsOf = (fixture: golden.GoldenFixture) =>
  attemptsOf(fixture, 'green', 'green').map((event) => [event.attempt, event.rule.row]);

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('an agent past its context budget hands off and the next Attempt starts a fresh Session with the note', async (t) => {
  const fixture = await budgetedFixture(t, { [greenAt(1)]: handOff(NOTE), [greenAt(2)]: finishing(RIGHT_ADD) });
  const result = await interpreter.runExecution(fixture.options);

  assert.deepEqual(rowsOf(fixture)[0], [1, 'handed-off'], 'the first Attempt hands off');
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.equal(fixture.harness.calls.length, 3, 'red, then green twice');
  const [, first, next] = fixture.harness.calls;
  assert.equal(next!.resume, null, 'the next Attempt starts a fresh Session');
  assert.ok(next!.brief!.startsWith('GREEN PHASE'), "it gets the Action's own Brief");
  assert.ok(next!.brief!.includes(NOTE), 'with the note');
  assert.ok(!first!.brief!.includes(NOTE));
  assert.deepEqual(fixture.executionRecord.retries[GREEN_RETRIES], { handoff: 1 }, 'the hand-off spends its budget');
});

test('the handed-off Session stays on the record', async (t) => {
  const fixture = await budgetedFixture(t, {
    [greenAt(1)]: handOff('the test file is read; write lib/add.mjs.'),
    [greenAt(2)]: handOff(NOTE),
    [greenAt(3)]: finishing(RIGHT_ADD),
  });
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(rowsOf(fixture).slice(0, 2), [
    [1, 'handed-off'],
    [2, 'handed-off'],
  ]);
  const attempts = greenCalls(fixture);
  assert.deepEqual(
    attempts.map((event) => [event.sessionId, event.sessionLineage]),
    [
      ['fake-session-2', null],
      ['fake-session-3', 'fake-session-2'],
      ['fake-session-4', 'fake-session-3'],
    ],
    'each Attempt after a hand-off runs a fresh Session, naming the one it took over from',
  );
  const saved = loadTicket(fixture).sessions[GREEN_SESSION]!;
  assert.deepEqual(
    saved.handedOff,
    attempts.slice(0, 2).map((event) => ({
      sessionId: event.sessionId,
      transcriptPath: event.transcriptPath,
      cumulativeUsage: event.usage.cumulative,
      attempt: event.attempt,
    })),
    'every handed-off Session, oldest first',
  );
  assert.equal(saved.sessionId, 'fake-session-4', 'a recovery pass resumes the fresh Session');
});

test('a hand-off counts against the Action Cap', async (t) => {
  const fixture = await budgetedFixture(t, { [greenAt(1)]: handOff(NOTE), [greenAt(2)]: finishing(RIGHT_ADD) });
  // red's three Actions and green's first Attempt are the four Attempts of a cap of 4.
  golden.configure(fixture, (configured) => {
    configured.flows.golden!.actionCap = 4;
  });
  const result = await interpreter.runExecution(fixture.options);

  assert.deepEqual(rowsOf(fixture), [[1, 'handed-off']], 'the Attempt after the hand-off never runs');
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(fixture.harness.calls.length, 2);
  const reason = stopReason(fixture, {
    vertex: 'green',
    action: 'green',
    outcome: 'needs-human',
    rule: { table: 'fixed', row: 'action-cap' },
  });
  assert.equal(reason.text, 'The Execution reached its Action Cap of 4 Attempts, so green at green did not run.');
});

test('a fourth hand-off of one Action spends its budget of 3 and ends at harness-handoff', async (t) => {
  const fixture = await budgetedFixture(
    t,
    Object.fromEntries([1, 2, 3, 4].map((attempt) => [greenAt(attempt), handOff(`note ${attempt}`)])),
  );
  const result = await interpreter.runExecution(fixture.options);

  assert.deepEqual(rowsOf(fixture), [
    [1, 'handed-off'],
    [2, 'handed-off'],
    [3, 'handed-off'],
    [4, 'handoff-exhausted'],
  ]);
  assert.equal(result.outcome, 'needs-human', 'unrouted, it ends at needs-human');
  stopReason(fixture, {
    vertex: 'green',
    action: 'green',
    outcome: 'harness-handoff',
    rule: { table: 'fixed', row: 'handoff-exhausted' },
  });
  assert.deepEqual(fixture.executionRecord.retries[GREEN_RETRIES], { handoff: 3 });
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a Ticket that ends through harness-handoff posts its last hand-off note, fenced and redacted, in the Terminal Reason's comment", async (t) => {
  const last = `note 4: the plan is at ${homedir()}`;
  const fixture = await budgetedFixture(t, {
    ...Object.fromEntries([1, 2, 3].map((attempt) => [greenAt(attempt), handOff(`note ${attempt}`)])),
    [greenAt(4)]: handOff(last),
  });
  const result = await interpreter.runExecution(fixture.options);

  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  const reason = stopReason(fixture, {
    vertex: 'green',
    action: 'green',
    outcome: 'harness-handoff',
    rule: { table: 'fixed', row: 'handoff-exhausted' },
  });
  const body = fixture.gh.comments.find((posted) => posted.body.includes(reason.text))!.body;
  assert.ok(body.includes('```\nnote 4: the plan is at [local]\n```'), body);
  assert.ok(!body.includes('note 3'), 'only the last note');
});

// The window #567 closes: the harness-handoff stop is saved, then its comment fails and the Ticket ends at a fault.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a Ticket whose harness-handoff stop is saved and whose comment then faults posts the last hand-off note, fenced and redacted, in the fault comment', async (t) => {
  const last = `note 4: the plan is at ${homedir()}`;
  const fixture = await budgetedFixture(t, {
    ...Object.fromEntries([1, 2, 3].map((attempt) => [greenAt(attempt), handOff(`note ${attempt}`)])),
    [greenAt(4)]: handOff(last),
  });
  const real = fixture.options.deps.gh.comment;
  let calls = 0;
  fixture.options.deps.gh = {
    ...fixture.options.deps.gh,
    comment: async (...args) => {
      if (calls++ === 0) throw new Error('gh comment down');
      return real(...args);
    },
  };
  const result = await interpreter.runExecution(fixture.options);

  assert.equal(result.fault, true, JSON.stringify(result));
  const [body, ...rest] = fixture.gh.comments.map((posted) => posted.body);
  assert.equal(rest.length, 0, 'only the fault comment is posted');
  assert.match(body, /\*\*Interrupted:\*\* the needs-human Terminal, whose Terminal Reason was: .*hand-off budget/);
  assert.ok(body.includes('```\nnote 4: the plan is at [local]\n```'), body);
  assert.ok(!body.includes(homedir()), 'the note is redacted');
});

// Every call is checked, whichever kind of Attempt made it: the first, a retry and a recovery pass of the budgeted
// green, and red's, whose Agent has no contextBudget.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('every call of an Agent with a contextBudget is sent the hand-off Claim, and no other Agent call is', async (t) => {
  const fixture = await budgetedFixture(t, {
    [greenAt(1)]: { files: {}, response: null },
    [greenAt(2)]: finishing(WRONG_ADD),
    [greenAt(1, 1)]: finishing(RIGHT_ADD),
  });
  await interpreter.runExecution(fixture.options);

  const calls = fixture.harness.calls.map((call) => ({ ...marker.partsOf(call.marker), call }));
  for (const { vertex, attempt, recovery, call } of calls) {
    const schema = call.schema as referencePaths.SchemaNode;
    const site = `${vertex} attempt ${attempt} recovery ${recovery}`;
    const budgeted = vertex === 'green';
    assert.equal(schema.properties?.claim?.enum?.includes('handed-off'), budgeted, `${site}: the handed-off token`);
    assert.equal(Object.hasOwn(schema.properties ?? {}, 'handoff'), budgeted, `${site}: the handoff note`);
  }
  assert.deepEqual(
    calls.map(({ vertex, attempt, recovery }) => `${vertex}/${recovery}/${attempt}`),
    ['red/0/1', 'green/0/1', 'green/0/2', 'green/1/1'],
    "red's call, then green's first Attempt, its parse retry and its recovery pass",
  );
});

// An Agent's resolutionPolicy is the budgets its Attempts spend, each it leaves out keeping its shipped value (#435).
const RED = { vertex: 'red', visit: 1, action: 'red' };
const TRANSIENT: fakeHarness.ScriptedResponse = {
  files: {},
  response: null,
  failure: { failureClass: 'transient', retryAfterMs: 0 },
};

test("an Agent's transient budget of 0 fails on the first transient failure", async (t) => {
  const fixture = await golden.fixture(t, { responses: { [keys.responseKey(RED)]: TRANSIENT } });
  golden.configure(fixture, (configured) => {
    Object.assign(configured.agents.implementer!, { resolutionPolicy: { transient: 0 } });
  });
  const result = await interpreter.runExecution(fixture.options);

  assert.deepEqual(
    attemptsOf(fixture, 'red', 'red').map((event) => [event.attempt, event.rule.row]),
    [[1, 'transient-exhausted']],
  );
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(fixture.harness.calls.length, 1, 'never retried');
});

// For each budget, a first Attempt that spends it and the rows it fires within the budget and past it.
const SPENDS: Record<string, { response: fakeHarness.ScriptedResponse; within: string; past: string }> = {
  transient: { response: TRANSIENT, within: 'transient-retry', past: 'transient-exhausted' },
  rateLimited: {
    response: { ...TRANSIENT, failure: { failureClass: 'rate-limited', retryAfterMs: 0 } },
    within: 'transient-retry',
    past: 'transient-exhausted',
  },
  timeout: {
    response: { ...finishing(RIGHT_ADD), result: { status: 'timed-out' } },
    within: 'timeout-retry',
    past: 'timeout-exhausted',
  },
  parse: { response: { files: {}, response: null }, within: 'parse-retry', past: 'parse-exhausted' },
  handoff: { response: handOff(NOTE), within: 'handed-off', past: 'handoff-exhausted' },
};

test('the budgets spent are every budget of the shipped Resolution Policy', () => {
  assert.deepEqual(Object.keys(SPENDS).sort(), Object.keys(outcome.DEFAULT_RESOLUTION_POLICY).sort());
});

// Each budget set to 0 ends the Action on its first spend; each left out, beside every other set to 0, still retries.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("each budget an Agent's resolutionPolicy sets is spent, and each it leaves out keeps its shipped value", async (t) => {
  const wrong: string[] = [];
  for (const [budget, { response, within, past }] of Object.entries(SPENDS))
    for (const sets of [true, false]) {
      const others = Object.keys(SPENDS).filter((other) => other !== budget);
      const policy = Object.fromEntries((sets ? [budget] : others).map((key) => [key, 0]));
      const fixture = await budgetedFixture(t, { [greenAt(1)]: response, [greenAt(2)]: finishing(RIGHT_ADD) });
      golden.configure(fixture, (configured) => {
        Object.assign(configured.agents.budgeted!, { resolutionPolicy: policy });
      });
      await interpreter.runExecution(fixture.options);
      const first = rowsOf(fixture)[0];
      const expected = JSON.stringify([1, sets ? past : within]);
      if (JSON.stringify(first) !== expected)
        wrong.push(`${budget} ${sets ? 'set to 0' : 'left out'}: ${JSON.stringify(first)}, expected ${expected}`);
    }
  assert.deepEqual(wrong, []);
});

// Q1 A: the new agent asks the handed-off Session through gg ask-session, which its Brief names with the Session and
// its permission rules allow only once there is a handed-off Session to ask; the Claude Harness resolves the rules.
test('the Attempt after a hand-off may ask the handed-off Session through gg ask-session', async (t) => {
  const fixture = await budgetedFixture(t, { [greenAt(1)]: handOff(NOTE), [greenAt(2)]: finishing(RIGHT_ADD) });
  const { resolveTools } = claude.createClaude({ configDirectory: join('no-claude-home') });
  fixture.harness.resolveTools = (agent, context) =>
    resolveTools(agent, context ?? { commands: {}, platform: process.platform });
  await interpreter.runExecution(fixture.options);

  const [, first, next] = fixture.harness.calls;
  const asks = (tools: unknown) =>
    (tools as claude.ClaudeTools).allow.filter((rule) => rule.endsWith('(gg ask-session:*)'));
  assert.deepEqual(asks(first!.tools), [], 'before a hand-off there is no Session to ask');
  assert.equal(asks(next!.tools).length, 1, JSON.stringify(next!.tools));
  assert.ok(next!.brief!.includes('gg ask-session fake-session-2'), 'the Brief names the command and the Session');
});

// A completed Attempt is never run again: a resumed Action passes a retry's saved result to its next Attempt. One that
// saved no evidence has no Resolution to pass, so the Execution faults naming it rather than calling the Agent again.
test('a completed retry that saved no Resolution faults on resume, naming it, and no Agent runs again', async (t) => {
  const fixture = await budgetedFixture(t, { [greenAt(1)]: handOff(NOTE), [greenAt(2)]: finishing(RIGHT_ADD) });
  const handedOff = attemptMarker(fixture, 'green', 1, 'green', 0, 1);
  await assert.rejects(
    interpreter.runExecution({ ...fixture.options, crashAt: { marker: handedOff, point: 'after-completion' } }),
    (err) => err instanceof interpreter.CrashError,
  );
  const resumed = loadTicket(fixture);
  resumed.writeAheadLog = resumed.writeAheadLog.filter(
    (entry) => entry.actionMarker !== handedOff || entry.step !== 'evidence',
  );
  assert.equal(fixture.harness.calls.length, 2, 'red, then the handed-off green');

  const result = await interpreter.runExecution({ ...fixture.options, record: resumed });

  assert.equal(result.fault, true, JSON.stringify(result));
  const ticketEnd = fixture.readEvents().find((event) => event.type === 'ticket_end');
  assert.match(String(ticketEnd?.error), /the completed call green saved no Resolution/);
  assert.equal(fixture.harness.calls.length, 2, 'green is not called again');
});

// The Brief of a recovery pass's Attempt (#822 Q1 C, Q2 A): one with a Session to resume gets the recovery Brief alone;
// a fresh Session knows nothing of the pass before, so it gets the Vertex's own Brief first. Each case reads the
// pieces of green's Briefs in order, its first pass having failed the Green Check.
const RECOVERY_BRIEF = ["The orchestrator ran your work's Checks", 'The command Check test'];
const VERTEX_BRIEF = ['GREEN PHASE', 'Add `add(a, b)`.'];
const BOTH_BRIEFS = [...VERTEX_BRIEF, ...RECOVERY_BRIEF];
const NUDGE = 'not a valid Structured Response';
const PIECES = [...BOTH_BRIEFS, NUDGE, NOTE];
const piecesOf = (brief: string) =>
  PIECES.flatMap((piece) => [...brief.matchAll(new RegExp(RegExp.escape(piece), 'g'))])
    .sort((one, other) => one.index - other.index)
    .map(([piece]) => piece);
// green's calls of a pass, the recovery pass by default: the Session each resumed and what its Brief holds.
const recoveryCalls = (fixture: golden.GoldenFixture, recovery = 1) =>
  fixture.harness.calls
    .filter((call) => call.marker.includes(`:green:1:green:${recovery}:`))
    .map((call) => ({ resume: call.resume, brief: piecesOf(call.brief!) }));

const FAILS_THE_CHECK = { [greenAt(1)]: finishing(WRONG_ADD) };
const RESUMED = { resume: 'fake-session-2', brief: RECOVERY_BRIEF };
const FRESH = { resume: null, brief: BOTH_BRIEFS };

test('a recovery pass that resumes its Session gets the recovery Brief alone', async (t) => {
  const fixture = await budgetedFixture(t, { ...FAILS_THE_CHECK, [greenAt(1, 1)]: finishing(RIGHT_ADD) });
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(recoveryCalls(fixture), [RESUMED]);
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("after a crash in a recovery pass, the retry's fresh Session gets the Vertex's Brief, then the recovery Brief", async (t) => {
  const fixture = await budgetedFixture(t, {
    ...FAILS_THE_CHECK,
    [greenAt(1, 1)]: finishing(RIGHT_ADD),
    [greenAt(2, 1)]: finishing(RIGHT_ADD),
  });
  const run = fixture.harness.run;
  fixture.harness.run = async (call, hooks) => {
    const result = await run(call, hooks);
    if (call.phase !== 'recover' || call.attempt !== 1) return result;
    throw new interpreter.CrashError(`gg was killed during ${String(call.marker)}`);
  };
  await assert.rejects(interpreter.runExecution(fixture.options), (err) => err instanceof interpreter.CrashError);
  await interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });

  assert.deepEqual(recoveryCalls(fixture), [RESUMED, FRESH]);
});

test("a recovery pass whose transcript is missing gets the Vertex's Brief, then the recovery Brief", async (t) => {
  const fixture = await budgetedFixture(t, { ...FAILS_THE_CHECK, [greenAt(1, 1)]: finishing(RIGHT_ADD) });
  loseTranscript(fixture, attemptMarker(fixture, 'green', 1, 'green', 0, 1));
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(recoveryCalls(fixture), [FRESH]);
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("the Attempt after a hand-off in a recovery pass gets the Vertex's Brief, the recovery Brief, then the note", async (t) => {
  const fixture = await budgetedFixture(t, {
    ...FAILS_THE_CHECK,
    [greenAt(1, 1)]: handOff(NOTE),
    [greenAt(2, 1)]: finishing(RIGHT_ADD),
  });
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(recoveryCalls(fixture), [RESUMED, { resume: null, brief: [...BOTH_BRIEFS, NOTE] }]);
});

// A Fallback's Agent never resumes another Agent's Session (#611 Q5 A).
const QUOTA: fakeHarness.ScriptedResponse = {
  files: {},
  response: null,
  failure: { failureClass: 'quota', retryAfterMs: 0 },
};
async function fallbackCalls(t: TestContext, responses: fakeHarness.ScriptedResponses) {
  const fixture = await budgetedFixture(t, responses);
  const backup = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: { 'failure.class': 'quota' } }], [backup]);
  await interpreter.runExecution(fixture.options);
  return recoveryCalls(fixture);
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a recovery pass on another Agent than the pass before's gets the Vertex's Brief, then the recovery Brief", async (t) => {
  const calls = await fallbackCalls(t, {
    [greenAt(1)]: QUOTA,
    [greenAt(2)]: finishing(WRONG_ADD),
    [greenAt(1, 1)]: finishing(RIGHT_ADD),
  });
  assert.deepEqual(calls, [FRESH]);
});

test("a Fallback taken in a recovery pass gets the Vertex's Brief, then the recovery Brief", async (t) => {
  const calls = await fallbackCalls(t, {
    ...FAILS_THE_CHECK,
    [greenAt(1, 1)]: QUOTA,
    [greenAt(2, 1)]: finishing(RIGHT_ADD),
  });
  assert.deepEqual(calls, [RESUMED, FRESH]);
});

// What the Attempt before a retry left of its Session. Only the first can be resumed: a Session with no transcript on
// disk cannot, nor can one whose transcript path the Harness did not report, though the file is there (#828 Q1 A).
const SESSIONS: Record<string, Record<string, null>> = {
  'transcript there': {},
  'transcript deleted': {},
  'transcript path not reported': { transcriptPath: null },
  'no Session id': { sessionId: null },
};
const RETRIES = [0, 1].flatMap((recovery) =>
  Object.keys(SPENDS).flatMap((budget) =>
    Object.keys(SESSIONS).flatMap((session) =>
      [false, true].map((restarted) => ({ recovery, budget, session, restarted })),
    ),
  ),
);
type Retry = (typeof RETRIES)[number];

// The case reads what the retry was sent, so the retry's own answer ends the Ticket there.
const ENDS_THE_TICKET: fakeHarness.ScriptedResponse = {
  files: {},
  response: null,
  failure: { failureClass: 'unknown', retryAfterMs: null },
};

// The retry after a first Attempt that spent the budget and left its Session so, in one Run or with gg stopped between
// the two.
async function retryOf(t: TestContext, { recovery, budget, session, restarted }: Retry) {
  const spends = SPENDS[budget]!.response;
  const fixture = await budgetedFixture(t, {
    ...(recovery ? FAILS_THE_CHECK : {}),
    [greenAt(1, recovery)]: { ...spends, result: { ...spends.result, ...SESSIONS[session] } },
    [greenAt(2, recovery)]: ENDS_THE_TICKET,
  });
  const first = attemptMarker(fixture, 'green', 1, 'green', recovery, 1);
  if (session === 'transcript deleted') loseTranscript(fixture, first);
  if (restarted) {
    const crashAt = { marker: first, point: 'after-completion' as const };
    await assert.rejects(
      interpreter.runExecution({ ...fixture.options, crashAt }),
      (err) => err instanceof interpreter.CrashError,
    );
    await interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });
  } else await interpreter.runExecution(fixture.options);
  return recoveryCalls(fixture, recovery)[1];
}

// A fresh Session knows nothing of the ticket, so it gets its pass's Briefs whole, and a hand-off's note after them; a
// resumed one gets gg's nudge after a malformed answer, else its pass's own Brief.
function expectedRetry({ recovery, budget, session }: Retry) {
  const briefs = recovery ? BOTH_BRIEFS : VERTEX_BRIEF;
  if (budget === 'handoff') return { resume: null, brief: [...briefs, NOTE] };
  if (session !== 'transcript there') return { resume: null, brief: briefs };
  if (budget === 'parse') return { resume: 'fake-session-2', brief: [NUDGE] };
  return { resume: 'fake-session-2', brief: recovery ? RECOVERY_BRIEF : VERTEX_BRIEF };
}

// The rule over every kind of retry, in a first pass and a recovery pass, in one Run and after a restart (#822, #828).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("every retry resumes its Session while the transcript is there, and else starts a fresh one with its pass's Briefs", async (t) => {
  const wrong: string[] = [];
  for (const retry of RETRIES) {
    const [seen, expected] = [await retryOf(t, retry), expectedRetry(retry)].map((call) => JSON.stringify(call));
    const { recovery, budget, session, restarted } = retry;
    const site = [recovery ? 'recovery pass' : 'first pass', budget, session, restarted ? 'restarted' : 'one Run'];
    if (seen !== expected) wrong.push(`${site.join(', ')}: ${seen}, expected ${expected}`);
  }
  assert.deepEqual(wrong, []);
});

// Each fresh start is logged once, for the call that makes it: a restart after a completed call says nothing of the
// Session that call resumed (#828).
test('a retry whose transcript is gone logs its fresh Session once, naming the Attempt', async (t) => {
  const wrong: string[] = [];
  for (const recovery of [0, 1]) {
    const fixture = await budgetedFixture(t, {
      ...(recovery ? FAILS_THE_CHECK : {}),
      [greenAt(1, recovery)]: SPENDS.transient!.response,
      [greenAt(2, recovery)]: ENDS_THE_TICKET,
    });
    const first = attemptMarker(fixture, 'green', 1, 'green', recovery, 1);
    const crashAt = { marker: first, point: 'after-completion' as const };
    await assert.rejects(
      interpreter.runExecution({ ...fixture.options, crashAt }),
      (err) => err instanceof interpreter.CrashError,
    );
    const loaded = loadTicket(fixture);
    rmSync(loaded.sessions['green/1/green']!.transcriptPath!);
    await interpreter.runExecution({ ...fixture.options, record: loaded });
    const logged = fixture.logs.filter((line) => line.includes('transcript is missing'));
    if (logged.length !== 1 || !logged[0]!.endsWith('so Attempt 2 starts a fresh Session'))
      wrong.push(`recovery ${recovery}: ${JSON.stringify(logged)}`);
  }
  assert.deepEqual(wrong, []);
});

// The ways gg reaches a retry after the first Attempt's call: what happened before the Run that meets it.
const BEFORE_THE_RETRY: Record<string, (fixture: golden.GoldenFixture, recovery: number) => Promise<unknown>> = {
  'one Run': async () => {},
  restarted: (fixture, recovery) =>
    crashResume.crashed(fixture, ['green', 1, 'green', recovery, 1], 'after-completion'),
  'after a cleanup hold': (fixture) => interpreter.runExecution(fixture.options),
};
const REFUSED_RETRIES = [0, 1].flatMap((recovery) =>
  ['action-cap', 'run-stopped'].flatMap((refusal) =>
    Object.keys(BEFORE_THE_RETRY).map((route) => ({ recovery, refusal, route })),
  ),
);
type RefusedRetry = (typeof REFUSED_RETRIES)[number];

const linesOf = (fixture: golden.GoldenFixture, about: RegExp) => fixture.logs.filter((line) => about.test(line));

// What a Ticket shows once gg refused the retry whose Session lost its transcript. The run stop comes in the wait
// before the retry: gg refuses one already set before it reads the Attempt.
async function refusedRetry(t: TestContext, { recovery, refusal, route }: RefusedRetry) {
  const held = { cleanup: { ...addSuite.CONFIRMED, confirmed: false, reason: 'termination refused' } };
  const fixture = await budgetedFixture(t, {
    ...(recovery ? FAILS_THE_CHECK : {}),
    [greenAt(1, recovery)]: {
      ...TRANSIENT,
      failure: { failureClass: 'transient', retryAfterMs: 1000 },
      ...(route === 'after a cleanup hold' && held),
    },
    [greenAt(2, recovery)]: ENDS_THE_TICKET,
  });
  loseTranscript(fixture, attemptMarker(fixture, 'green', 1, 'green', recovery, 1));
  if (refusal === 'action-cap')
    golden.configure(fixture, (configured) => {
      configured.flows.golden!.actionCap = recovery ? 6 : 4;
    });
  await BEFORE_THE_RETRY[route]!(fixture, recovery);
  const executionRecord = route === 'one Run' ? fixture.options.record : loadTicket(fixture);
  const { outcome: ended } =
    refusal === 'run-stopped'
      ? (await backoffRunStop.runStoppedInBackoff(fixture, { executionRecord })).result
      : await interpreter.runExecution({ ...fixture.options, record: executionRecord });
  return {
    logged: linesOf(fixture, /transcript is missing/),
    calls: recoveryCalls(fixture, recovery).length,
    ended,
    row: loadTicket(fixture).terminalReason?.rule?.row,
  };
}

// The rule over both refusals, in both passes, on every way to the retry (#841).
test('a retry the Action Cap or a run stop refuses logs no fresh Session and ends for that reason', async (t) => {
  const wrong: string[] = [];
  for (const refused of REFUSED_RETRIES) {
    const { recovery, refusal, route } = refused;
    const seen = JSON.stringify(await refusedRetry(t, refused));
    const expected = JSON.stringify({ logged: [], calls: 1, ended: 'needs-human', row: refusal });
    const site = [recovery ? 'recovery pass' : 'first pass', refusal, route].join(', ');
    if (seen !== expected) wrong.push(`${site}: ${seen}, expected ${expected}`);
  }
  assert.deepEqual(wrong, []);
});

// The calls that start a fresh Session because green's Attempt 1 lost its transcript, by how Attempt 1 ended.
const FRESH_CALLS = {
  'a retry': TRANSIENT,
  "a recovery pass's first call": finishing(WRONG_ADD),
};

// gg stopped before such a call, whose Brief shows the diff, so that a restart fetches main for it.
async function beforeFreshCall(t: TestContext, first: fakeHarness.ScriptedResponse) {
  const fixture = await budgetedFixture(t, {
    [greenAt(1)]: first,
    [greenAt(2)]: ENDS_THE_TICKET,
    [greenAt(1, 1)]: ENDS_THE_TICKET,
  });
  golden.configure(fixture, (configured) => {
    const { bytes } = configured.files['templates/green.md']!;
    configured.files['templates/green.md'] = golden.sourceFile(`${bytes}\n{{diff}}\n`);
  });
  loseTranscript(fixture, attemptMarker(fixture, 'green', 1, 'green', 0, 1));
  await crashResume.crashed(fixture, ['green', 1, 'green', 0, 1], 'after-completion');
  return fixture;
}

// How a Ticket can end in the wait to fetch main again, each a restart that meets it, and the Outcome it returns.
const ENDS_IN_THE_FETCH = {
  'a run stop': {
    ended: 'needs-human',
    restart: async (fixture: golden.GoldenFixture) => {
      remoteFailures.failBaseFetch(fixture, 1);
      return (await backoffRunStop.runStoppedInBackoff(fixture, { executionRecord: loadTicket(fixture) })).result;
    },
  },
  'a needs-human label': {
    ended: 'abandoned',
    restart: (fixture: golden.GoldenFixture) => {
      remoteFailures.failBaseFetch(fixture, 1);
      fixture.clock.onSleep = () => fixture.gh.labels.add('gg:state:needs-human');
      return interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });
    },
  },
  'its fetch retries spent': {
    ended: 'needs-human',
    restart: (fixture: golden.GoldenFixture) => {
      remoteFailures.failBaseFetch(fixture, 3);
      return interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });
    },
  },
};

test('a Ticket that ends while gg fetches main for a Brief logs no fresh Session for a call never made', async (t) => {
  const wrong: string[] = [];
  for (const [kind, first] of Object.entries(FRESH_CALLS))
    for (const [ending, { ended, restart }] of Object.entries(ENDS_IN_THE_FETCH)) {
      const fixture = await beforeFreshCall(t, first);
      const result = await restart(fixture);
      const seen = JSON.stringify({
        logged: linesOf(fixture, /transcript is missing/),
        calls: fixture.harness.calls.filter((call) => call.marker.includes(':green:1:green:')).length,
        ended: result.outcome,
      });
      const expected = JSON.stringify({ logged: [], calls: 1, ended });
      if (seen !== expected) wrong.push(`${kind}, ${ending}: ${seen}, expected ${expected}`);
    }
  assert.deepEqual(wrong, []);
});

test('a call whose Brief took a second fetch of main logs its fresh Session once, after the fetch', async (t) => {
  const seen: Record<string, string[]> = {};
  for (const [kind, first] of Object.entries(FRESH_CALLS)) {
    const fixture = await beforeFreshCall(t, first);
    remoteFailures.failBaseFetch(fixture, 1);
    await interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });
    seen[kind] = linesOf(fixture, /transcript is missing|fetch of main/);
  }
  const fetch = '#15 fetch of main: transient failure, retry 1 of 2';
  assert.deepEqual(seen, {
    'a retry': [fetch, '#15 green/1/green/0: the green transcript is missing, so Attempt 2 starts a fresh Session'],
    "a recovery pass's first call": [
      fetch,
      '#15 green/1/green/1: the green transcript is missing, so recovery 1 starts a fresh Session',
    ],
  });
});

test('a fresh Session is logged before its call, so the log of a call cut off still names it', async (t) => {
  const seen: Record<string, number> = {};
  for (const [kind, first] of Object.entries(FRESH_CALLS)) {
    const fixture = await beforeFreshCall(t, first);
    const run = fixture.harness.run;
    fixture.harness.run = (call, hooks) => {
      seen[kind] = linesOf(fixture, /transcript is missing/).length;
      return run(call, hooks);
    };
    await interpreter.runExecution({ ...fixture.options, record: loadTicket(fixture) });
  }
  assert.deepEqual(seen, { 'a retry': 1, "a recovery pass's first call": 1 });
});
