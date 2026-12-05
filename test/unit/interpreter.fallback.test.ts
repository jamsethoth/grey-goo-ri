import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type * as commandCleanup from '../../lib/command-cleanup.ts';
import * as sideEffect from '../../lib/effects/side-effect.ts';
import * as fallback from '../../lib/fallback.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import * as model from '../../lib/model.ts';
import type * as writeAhead from '../../lib/write-ahead.ts';
import { laterRun } from '../support/approval-flow.ts';
import * as crashResume from '../support/crash-resume.ts';
import { attemptsOf, branchMessages, loadTicket } from '../support/execution-reads.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import { firstVisitWith } from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as pinnedValue from '../support/pinned-value.ts';
import * as reviewFlow from '../support/review-flow.ts';

const GREEN_CALL = keys.responseKey({ vertex: 'green', visit: 1, action: 'green' });

// An Agent's fallback (#611 Q2 A, ADR 0037 point 8): each fallback below is taken on a transient failure, the Vertex's
// own Agent having failed so once; its Agents differ from their Vertex's own by model and Persona.
const TRANSIENT_FAILURE = { files: {}, response: null, failure: { failureClass: 'transient', retryAfterMs: 0 } };
const ON_TRANSIENT = { 'failure.class': 'transient' };
const BACKUP = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
const REVIEWER_BACKUP = {
  name: 'reviewer-backup',
  model: 'model-z',
  persona: { name: 'reviewer-backup.md', bytes: '# reviewer-backup\nJudge the diff too.\n' },
};
const takenFrom = (from: string) => ({ from, entry: 0, matched: ON_TRANSIENT });
// The review comment's template, naming the Agent that ran and the entry that picked it.
const NAMING_COMMENT =
  'Agent: {{agent.name}}{{#agent.fallback}}, fallback of {{from}} by entry {{entry}}{{/agent.fallback}}';

// The review Flow with green's implementer and the reviewer each failing their first Attempt transiently, each
// taken by its fallback, which then passes.
async function fallbackReviewRun(t: TestContext) {
  const attemptKey = (vertex: string, action: string, attempt: number) =>
    keys.responseKey({ vertex, visit: 1, action, attempt });
  const fixture = await reviewFlow.reviewFixture(
    t,
    {
      [attemptKey('green', 'green', 1)]: TRANSIENT_FAILURE,
      [attemptKey('green', 'green', 2)]: golden.firstVisitResponses[GREEN_CALL]!,
      [attemptKey('reviewer', 'review', 1)]: TRANSIENT_FAILURE,
      [attemptKey('reviewer', 'review', 2)]: reviewFlow.reviewed(reviewFlow.review('ok')),
    },
    {
      configure: (configured) => {
        const comment = configured.files['templates/review-comment.md']!.bytes;
        configured.files['templates/review-comment.md'] = golden.sourceFile(`${NAMING_COMMENT}\n${comment}`);
      },
    },
  );
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  fallbackFlow.withFallback(fixture, 'reviewer', [{ use: 'reviewer-backup', when: ON_TRANSIENT }], [REVIEWER_BACKUP]);
  const result = await interpreter.runExecution(fixture.options);
  return { ...fixture, result };
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("each call's evidence and agent Action Event name the Agent that ran it and the fallback entry that picked it", async (t) => {
  const fixture = await fallbackReviewRun(t);
  assert.equal(fixture.result.outcome, 'ready-for-qa');
  const evidence = loadTicket(fixture)
    .writeAheadLog.filter((entry) => entry.step === 'evidence' && entry.effect === 'call')
    .map((entry) => {
      const { vertex, attempt } = marker.partsOf(entry.actionMarker);
      const called = entry.evidence as writeAhead.CallEvidence;
      return [`${vertex}/${attempt}`, called.agent?.name, called.fallback];
    });
  assert.deepEqual(evidence, [
    ['red/1', 'implementer', null],
    ['green/1', 'implementer', null],
    ['green/2', 'backup', takenFrom('implementer')],
    ['reviewer/1', 'reviewer', null],
    ['reviewer/2', 'reviewer-backup', takenFrom('reviewer')],
  ]);
  const agentEvents = fixture
    .readEvents()
    .filter((event) => event.type === 'action' && event.agent)
    .map((event) => {
      const fields = event as unknown as Record<string, unknown>;
      return [`${String(fields.vertex)}/${String(fields.attempt)}`, fields.model, fields.fallback];
    });
  assert.deepEqual(agentEvents, [
    ['red/1', 'model-x', null],
    ['green/1', 'model-x', null],
    ['green/2', 'model-y', takenFrom('implementer')],
    ['reviewer/1', 'model-r', null],
    ['reviewer/2', 'model-z', takenFrom('reviewer')],
  ]);
});

test("the commit, the review comment and the PR's Provenance name the Agent that ran", async (t) => {
  const fixture = await fallbackReviewRun(t);
  const greenCommit = (await branchMessages(fixture))[1]!;
  assert.match(greenCommit, /^Gg-Vertex: green fake\/model-y\/high$/m);
  const [comment] = reviewFlow.prReviewComments(fixture);
  assert.match(comment!.body, /^Agent: reviewer-backup, fallback of reviewer by entry 0$/m);
  assert.match(comment!.body, /^_fake model-z \(high\), persona reviewer-backup\.md@/m);
  const body = fixture.gh.pr()!.body!;
  assert.match(body, /^\| green \| fake \| model-x \| /m, "the implementer's row");
  assert.match(body, /^\| green \| fake \| model-y \| /m, "the backup's row beside it");
  assert.match(body, /^\| reviewer \| fake \| model-z \| /m);
});

// Q3 A: each Agent's retries in an Action go under the Action's key, a fallback's with its name, so each spends its
// own budget; a caught failure gives the fallback its Attempt in place of the fixed row, spending nothing. Here the
// backup's own transient budget, 2, runs out while the implementer's is untouched.
test('a caught failure spends nothing, and a fallback spends its own retry budget to its limit', async (t) => {
  const greenAttempt = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith(
      Object.fromEntries([1, 2, 3, 4].map((attempt) => [greenAttempt(attempt), TRANSIENT_FAILURE])),
    ),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  const { outcome } = await interpreter.runExecution(fixture.options);
  assert.equal(outcome, 'needs-human');
  assert.deepEqual(
    attemptsOf(fixture, 'green', 'green').map((event) => [
      event.attempt,
      (event as unknown as { model: string }).model,
    ]),
    [
      [1, 'model-x'],
      [2, 'model-y'],
      [3, 'model-y'],
      [4, 'model-y'],
    ],
  );
  assert.equal(attemptsOf(fixture, 'green', 'green').at(-1)!.rule.row, 'transient-exhausted');
  const actionKey = keys.retryKey({ vertex: 'green', visit: 1, action: 'green', recovery: 0 });
  const { retries } = loadTicket(fixture);
  assert.equal(retries[actionKey]?.transient ?? 0, 0, "the caught failure spent none of the implementer's budget");
  assert.equal(retries[`${actionKey}/backup`]?.transient, 2, "the backup's own budget, spent");
});

// The DoD's golden traces (ADR 0037 points 3 and 7): each Attempt's Agent, as its agent Action Event gives it.
const QUOTA_FAILURE = { files: {}, response: null, failure: { failureClass: 'quota', retryAfterMs: 0 } };
const ON_QUOTA = { 'failure.class': 'quota' };
const greenAttemptKey = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
// An agent Action's Events as [visit, attempt, the running Agent's model, the entry that picked it].
const agentsAt = (fixture: golden.GoldenFixture, vertex: string, action: string) =>
  attemptsOf(fixture, vertex, action).map((event) => {
    const fields = event as unknown as Record<string, unknown>;
    return [fields.visit, fields.attempt, fields.model, fields.fallback];
  });

// Point 7: a caught quota failure gives the fallback the next Attempt in place of the run stop, and its Harness gives
// run.quota for the rest of the Run.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a quota failure an entry names goes to the fallback, the Run goes on, and its Harness is in run.quota', async (t) => {
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith({
      [greenAttemptKey(1)]: QUOTA_FAILURE,
      [greenAttemptKey(2)]: golden.firstVisitResponses[GREEN_CALL]!,
    }),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_QUOTA }], [BACKUP]);
  const runState = sideEffect.createRunState();
  const runFields = fallback.runFields();
  const { outcome } = await interpreter.runExecution({ ...fixture.options, runState, runFields });
  assert.equal(outcome, 'ready-for-qa');
  assert.equal(runState.stop, null, 'no run stop');
  assert.deepEqual(agentsAt(fixture, 'green', 'green'), [
    [1, 1, 'model-x', null],
    [1, 2, 'model-y', { from: 'implementer', entry: 0, matched: ON_QUOTA }],
  ]);
  assert.deepEqual([...runFields.quota], ['fake']);
});

// Point 3: a failure no entry names is not caught, so its fixed row acts as with no list: a quota failure under an
// entry on transient stops the whole Run, though its Harness is in run.quota all the same (point 2).
test('a failure no entry names acts as today: a quota failure stops the Run, and no fallback runs', async (t) => {
  const fixture = await golden.fixture(t, { responses: firstVisitWith({ [greenAttemptKey(1)]: QUOTA_FAILURE }) });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  const runState = sideEffect.createRunState();
  const runFields = fallback.runFields();
  const { outcome } = await interpreter.runExecution({ ...fixture.options, runState, runFields });
  assert.equal(outcome, 'needs-human');
  assert.equal(runState.stop?.failureClass, 'quota');
  assert.deepEqual(loadTicket(fixture).terminalReason!.rule, { table: 'fixed', row: 'run-stop' });
  assert.deepEqual(agentsAt(fixture, 'green', 'green'), [[1, 1, 'model-x', null]]);
  assert.deepEqual([...runFields.quota], ['fake']);
});

// Point 2: `visit` is the Visit number, so an entry on visit >= 3 takes the reviewer's third Visit with no failure.
test('an entry on visit >= 3 gives the third Visit to the fallback, and the two before to the own Agent', async (t) => {
  const reviewAt = (visit: number) => keys.responseKey({ vertex: 'reviewer', visit, action: 'review' });
  const fixAt = (visit: number) => keys.responseKey({ vertex: 'implementer-fix', visit, action: 'fix' });
  const fixture = await reviewFlow.reviewFixture(t, {
    [reviewAt(1)]: reviewFlow.reviewed(
      reviewFlow.review('changes', [reviewFlow.finding('major', 'lib/add.mjs', 'first problem')]),
    ),
    [fixAt(1)]: reviewFlow.fixed({ 'lib/add.mjs': 'export const add = (a, b) => a + b; // one\n' }),
    [reviewAt(2)]: reviewFlow.reviewed(
      reviewFlow.review('changes', [reviewFlow.finding('major', 'lib/add.mjs', 'second problem')]),
    ),
    [fixAt(2)]: reviewFlow.fixed({ 'lib/add.mjs': 'export const add = (a, b) => a + b; // two\n' }),
    [reviewAt(3)]: reviewFlow.reviewed(reviewFlow.review('ok')),
  });
  const fromThird = { visit: { '>=': 3 } };
  fallbackFlow.withFallback(fixture, 'reviewer', [{ use: 'reviewer-backup', when: fromThird }], [REVIEWER_BACKUP]);
  const { outcome } = await interpreter.runExecution(fixture.options);
  assert.equal(outcome, 'ready-for-qa');
  assert.deepEqual(agentsAt(fixture, 'reviewer', 'review'), [
    [1, 1, 'model-r', null],
    [2, 1, 'model-r', null],
    [3, 1, 'model-z', { from: 'reviewer', entry: 0, matched: fromThird }],
  ]);
});

// A Visit pins its Agent at entry (the Configuration Snapshot), its name with it: a later Run that resumes it under a
// Flow whose Vertex names another Agent still names the one the Visit entered with (ADR 0038 point 2).
test("a resumed Visit names the Agent it entered with, though the Run's Flow renamed the Vertex's Agent", async (t) => {
  const fixture = await golden.fixture(t);
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  const greenStart = {
    marker: golden.markerOf(fixture.executionRecord, 'green', 1, 'green', 0, 1),
    point: 'before-intent' as const,
  };
  await assert.rejects(
    interpreter.runExecution({ ...fixture.options, crashAt: greenStart }),
    (err) => err instanceof interpreter.CrashError,
  );
  const flowJson = model.toJson(fixture.flow);
  flowJson.ticket.vertices.green!.use = 'coder';
  const renamed = pinnedValue.withFlow(fixture.options.pinned, model.fromJson(flowJson));
  const { outcome } = await interpreter.runExecution({
    ...fixture.options,
    pinned: renamed,
    record: loadTicket(fixture),
  });
  assert.equal(outcome, 'ready-for-qa');
  const green = loadTicket(fixture).writeAheadLog.find(
    (entry) => entry.step === 'evidence' && entry.effect === 'call' && entry.actionMarker.includes(':green:'),
  )!.evidence as writeAhead.CallEvidence;
  assert.equal(green.agent?.name, 'implementer');
});

// A call held for its cleanup and released by a later Run (J4), as a case scripts it.
const UNCONFIRMED: commandCleanup.CleanupReport = {
  confirmed: false,
  survivors: [
    { pid: 4242, created: '2026-11-06T00:00:00.000Z', commandLine: 'node writer.js', error: 'still running' },
  ],
  reason: 'termination refused',
  containment: { kind: 'group', pgid: 4242 },
};
const held = (response: object) => ({ ...response, cleanup: UNCONFIRMED });
const GREEN_ACTION_KEY = keys.retryKey({ vertex: 'green', visit: 1, action: 'green', recovery: 0 });

// A caught failure keeps its fixed row, Outcome and Failure Class and differs only by direction retry (#611 review
// F1, F7): however its result reaches the Visit, a fresh call, a saved result a resumed Run reads, or a held call a
// later Run releases, a caught quota failure gives the fallback the next Attempt, and the Run neither stops nor reports
// a run stop.
const CAUGHT_WAYS = {
  fresh: { first: QUOTA_FAILURE, before: async () => {} },
  saved: {
    first: QUOTA_FAILURE,
    before: (fixture: golden.GoldenFixture) =>
      crashResume.crashed(fixture, ['green', 1, 'green', 0, 1], 'after-completion'),
  },
  held: {
    first: held(QUOTA_FAILURE),
    before: async (fixture: golden.GoldenFixture) => {
      const pending = await interpreter.runExecution({ ...fixture.options, runFields: fallback.runFields() });
      assert.equal(pending.outcome, 'pending', 'held for its cleanup');
    },
  },
};
for (const [way, { first, before }] of Object.entries(CAUGHT_WAYS))
  test(`a caught quota failure, its result ${way}, gives the fallback the next Attempt and no run stop`, async (t) => {
    const fixture = await golden.fixture(t, {
      responses: firstVisitWith({
        [greenAttemptKey(1)]: first,
        [greenAttemptKey(2)]: golden.firstVisitResponses[GREEN_CALL]!,
      }),
    });
    fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_QUOTA }], [BACKUP]);
    await before(fixture);
    const runState = sideEffect.createRunState();
    const result = await interpreter.runExecution({
      ...fixture.options,
      record: loadTicket(fixture),
      runState,
      runFields: fallback.runFields(),
    });
    assert.deepEqual([result.outcome, runState.stop, result.runStop], ['ready-for-qa', null, undefined]);
    assert.deepEqual(
      agentsAt(fixture, 'green', 'green')
        .filter(([, attempt]) => attempt === 2)
        .map(([, , model]) => model),
      ['model-y'],
    );
  });

// What a green call's evidence names of the Agent that ran it, by its Attempt.
const greenEvidence = (fixture: golden.GoldenFixture) =>
  loadTicket(fixture)
    .writeAheadLog.filter((entry) => entry.step === 'evidence' && entry.effect === 'call')
    .filter((entry) => marker.partsOf(entry.actionMarker).vertex === 'green')
    .map((entry) => {
      const called = entry.evidence as writeAhead.CallEvidence;
      return [marker.partsOf(entry.actionMarker).attempt, called.agent?.name, called.agent?.model];
    });

// The Agent a call ran as is written once, in its evidence at the call; its release from a cleanup hold keeps it
// (#611 review F2), so the commit names the backup that wrote the change.
test("a held call's release keeps the Agent that ran it, which its commit names", async (t) => {
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith({
      [greenAttemptKey(1)]: TRANSIENT_FAILURE,
      [greenAttemptKey(2)]: held(golden.firstVisitResponses[GREEN_CALL]!),
    }),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  assert.equal((await interpreter.runExecution(fixture.options)).outcome, 'pending');
  assert.equal((await laterRun(fixture)).outcome, 'ready-for-qa');
  assert.deepEqual(greenEvidence(fixture), [
    ['1', 'implementer', 'model-x'],
    ['2', 'backup', 'model-y'],
  ]);
  assert.match((await branchMessages(fixture))[1]!, /^Gg-Vertex: green fake\/model-y\/high$/m);
});

// The next Attempt reads the released call's Agent from its evidence, so the backup resumes its own Session.
test("the Attempt after a released fallback call resumes that call's Session", async (t) => {
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith({
      [greenAttemptKey(1)]: TRANSIENT_FAILURE,
      [greenAttemptKey(2)]: held(TRANSIENT_FAILURE),
      [greenAttemptKey(3)]: golden.firstVisitResponses[GREEN_CALL]!,
    }),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  await interpreter.runExecution(fixture.options);
  assert.equal((await laterRun(fixture)).outcome, 'ready-for-qa');
  const greenCalls = fixture.harness.calls.filter((call) => marker.partsOf(call.marker).vertex === 'green');
  const backupSession = (
    loadTicket(fixture).writeAheadLog.find(
      (entry) => entry.step === 'evidence' && entry.actionMarker === greenCalls[1]!.marker,
    )!.evidence as { sessionId: string }
  ).sessionId;
  assert.deepEqual(
    greenCalls.map((call) => call.resume ?? null),
    [null, null, backupSession],
  );
});

// A held call is settled under the Agent its evidence names, not one a walk over a later Run's Run Fields picks
// (#611 review F3): run.quota sent Attempt 1 to the backup, so its released retry is the backup's.
test("a held call's release spends its retry under the Agent that ran it, not this Run's walk", async (t) => {
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith({
      [greenAttemptKey(1)]: held(TRANSIENT_FAILURE),
      [greenAttemptKey(2)]: golden.firstVisitResponses[GREEN_CALL]!,
    }),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: { 'run.quota': true } }], [BACKUP]);
  const quota = fallback.runFields();
  quota.quota.add('fake');
  assert.equal((await interpreter.runExecution({ ...fixture.options, runFields: quota })).outcome, 'pending');
  assert.equal((await laterRun(fixture, { runFields: fallback.runFields() })).outcome, 'ready-for-qa');
  const { retries } = loadTicket(fixture);
  assert.deepEqual(
    [retries[GREEN_ACTION_KEY]?.transient, retries[`${GREEN_ACTION_KEY}/backup`]?.transient],
    [undefined, 1],
  );
});
