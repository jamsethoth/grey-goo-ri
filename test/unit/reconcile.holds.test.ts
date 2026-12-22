import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as events from '../../lib/events.ts';
import * as effects from '../../lib/effects/index.ts';
import type * as integrity from '../../lib/integrity.ts';
import * as interpreter from '../../lib/interpreter.ts';
import type * as model from '../../lib/model.ts';
import * as reconcile from '../../lib/reconcile.ts';
import * as record from '../../lib/record.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as writeAhead from '../../lib/write-ahead.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as crashResume from '../support/crash-resume.ts';
import * as executionContext from '../support/execution-context.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as pinnedValue from '../support/pinned-value.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as caseDatabase from '../support/case-database.ts';

const { NEEDS_HUMAN_LABEL } = executionContext;
const CRASH_POINTS = Object.keys(crashResume.POINTS) as (keyof typeof crashResume.POINTS)[];
const ticketEnds = (fixture: golden.GoldenFixture) =>
  fixture.readEvents().filter((event): event is events.TicketEndEvent => event.type === 'ticket_end');
// The golden Flow with its green Vertex renamed, so a record that visited green names a Vertex it no longer has.
function withoutGreen(fixture: golden.GoldenFixture): model.ResolvedFlow {
  const flow = structuredClone(fixture.flow);
  flow.ticket.vertices = new Map([['builder', flow.ticket.vertices.get('green')!]]);
  flow.ticket.entry = 'builder';
  return flow;
}

// Each Terminal kind crashes at its needs-human label (a fault report's Actions are fault-<effect>), then resumes on a
// freshly loaded record with the same options.
for (const point of CRASH_POINTS) {
  test(`a crash ${point} of the held needs-human label keeps the held classification`, async (t) => {
    const fixture = await golden.fixture(t);
    // The completed commit's Vertex is gone from the Flow, so Reconciliation holds the Ticket.
    await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
    fixture.options.pinned = pinnedValue.withFlow(fixture.options.pinned, withoutGreen(fixture));
    fixture.options.record = executionReads.loadTicket(fixture);
    await crashResume.crashed(fixture, ['needs-human', 1, 'hold-label', 0], point);

    const result = await interpreter.runExecution({
      ...fixture.options,
      record: executionReads.loadTicket(fixture),
    });
    assert.equal(result.outcome, 'needs-human');
    assert.equal(result.held, true);
    assert.ok(fixture.gh.labels.has(NEEDS_HUMAN_LABEL));
    assert.equal(executionReads.loadTicket(fixture).state, 'held');
    const ends = ticketEnds(fixture);
    assert.equal(ends.length, 1);
    assert.match(ends[0]?.terminalReason?.text as string, /Vertex green/);
  });
}

for (const point of CRASH_POINTS) {
  test(`a crash ${point} of the fault needs-human label keeps the fault classification`, async (t) => {
    const fixture = await golden.fixture(t);
    const run = fixture.harness.run;
    fixture.harness.run = async (call) => {
      if (call.phase === 'red') throw new Error('the harness exploded');
      return run(call);
    };
    await crashResume.crashed(fixture, ['needs-human', 1, 'fault-label', 0], point);

    const result = await interpreter.runExecution({
      ...fixture.options,
      record: executionReads.loadTicket(fixture),
    });
    assert.equal(result.outcome, 'needs-human');
    assert.equal(result.fault, true);
    assert.ok(fixture.gh.labels.has(NEEDS_HUMAN_LABEL));
    assert.equal(executionReads.loadTicket(fixture).state, 'fault');
    const ends = ticketEnds(fixture);
    assert.equal(ends.length, 1);
    assert.equal(ends[0]?.error, 'the harness exploded');
  });
}

for (const point of CRASH_POINTS) {
  test(`a crash ${point} of the run stop needs-human label keeps the run stop classification`, async (t) => {
    const fixture = await golden.fixture(t, {
      responses: { 'red/1/red/0/1': { files: {}, response: null, failure: { failureClass: 'auth' } } },
    });
    await crashResume.crashed(fixture, ['needs-human', 1, 'end-label', 0], point);

    const result = await interpreter.runExecution({
      ...fixture.options,
      record: executionReads.loadTicket(fixture),
    });
    assert.equal(result.outcome, 'needs-human');
    assert.equal((executionReads.runStopEvent(fixture) as { failureClass?: string } | undefined)?.failureClass, 'auth');
    assert.ok(fixture.gh.labels.has(NEEDS_HUMAN_LABEL));
    assert.equal(executionReads.loadTicket(fixture).state, 'needs-human');
    assert.equal(ticketEnds(fixture).length, 1);
  });
}

// A Visit that completes and takes its Edge to needs-human saves no Terminal stop, yet its label is gg's own (#643).
for (const point of CRASH_POINTS) {
  test(`a crash ${point} of the needs-human label of a Visit routed there finishes gg's own end`, async (t) => {
    const fixture = await golden.fixture(t);
    golden.configure(fixture, (configured) => {
      configured.flows.golden!.ticket.vertices.publish!.route = { ok: { end: 'needs-human' } };
    });
    const { loaded } = await crashResume.crashed(fixture, ['needs-human', 1, 'end-label', 0], point);
    assert.equal(loaded.terminalStop, null, 'no Action stopped the Visit');

    const result = await interpreter.runExecution({ ...fixture.options, record: loaded });
    assert.equal(result.outcome, 'needs-human');
    assert.deepEqual([...fixture.gh.labels], [NEEDS_HUMAN_LABEL]);
    assert.equal(executionReads.loadTicket(fixture).state, 'needs-human', 'not mistaken for a human override');
    assert.equal(ticketEnds(fixture).length, 1);
  });
}

test('dirtyState and humanOverride return decisions without finalizing the record', async (t) => {
  const fixture = await golden.fixture(t);
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'before-effect');
  writeFileSync(join(fixture.worktree, 'human.txt'), 'mine\n');
  const before = executionReads.loadTicket(fixture);
  const executionRecord = executionReads.loadTicket(fixture);

  assert.ok(
    await reconcile.dirtyState(executionRecord, { git: fixture.options.deps.git, worktree: fixture.worktree }),
    'the human file is unknown dirty state',
  );
  assert.equal(executionRecord.state, 'active');
  assert.deepEqual(executionReads.loadTicket(fixture), before, 'the hold is only decided');
  assert.equal(reconcile.humanOverride(executionRecord, [NEEDS_HUMAN_LABEL], 'gg')?.next, 'abandon');
  assert.equal(executionRecord.state, 'active');
  assert.deepEqual(executionReads.loadTicket(fixture), before, 'the abandonment is only decided');
});

test('a vertex missing from the flow holds the ticket', async (t) => {
  const fixture = await golden.fixture(t);
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
  const flow = withoutGreen(fixture);

  const loaded = executionReads.loadTicket(fixture);
  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, loaded, flow));
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason as string, /Vertex green/);

  const pinned = pinnedValue.withFlow(fixture.options.pinned, flow);
  await interpreter.runExecution({ ...fixture.options, pinned, record: executionReads.loadTicket(fixture) });
  assert.equal(executionReads.loadTicket(fixture).state, 'held');
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN_LABEL));
  assert.equal(fixture.harness.calls.length, 2);
});

// A green whose first pass fails the Green Check, so its recovery pass runs and passes.
const testFixFixture = (t: TestContext) =>
  goldenRun.greenFixture(t, {
    responses: {
      'green/1/green/0/1': goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.WRONG_ADD }),
      'green/1/green/1/1': goldenRun.greenWrites({ 'lib/add.mjs': 'export const add = (a, b) => a + b;\n' }),
    },
  });
const greenActions = (fixture: golden.GoldenFixture) =>
  fixture
    .readEvents()
    .filter((event): event is events.ActionEvent => event.type === 'action' && event.vertex === 'green')
    .map((event) => `${event.action}/${event.recovery}`);

test('a resume after the commit of a recovery pass continues at its push', async (t) => {
  const fixture = await testFixFixture(t);
  await assert.rejects(
    interpreter.runExecution({
      ...fixture.options,
      crashAt: { marker: golden.markerOf(fixture.executionRecord, 'green', 1, 'commit', 1), point: 'after-completion' },
    }),
    (err) => err instanceof interpreter.CrashError,
  );
  const loaded = executionReads.loadTicket(fixture);
  assert.deepEqual(
    [loaded.cursor.action, loaded.cursor.recovery],
    ['commit', 1],
    'the commit inherits the recovery pass number',
  );

  const result = await interpreter.runExecution({ ...fixture.options, record: loaded });
  assert.equal(result.outcome, 'ready-for-qa');
  assert.equal(fixture.harness.calls.length, 3, 'no agent call runs again');
  assert.deepEqual(greenActions(fixture), ['green/0', 'test/0', 'green/1', 'test/1', 'commit/1', 'push/1', 'pr/1']);
});

test('a missing transcript starts the phase fresh', async (t) => {
  const fixture = await testFixFixture(t);
  // Before the recovery Attempt's intent: one interrupted after it would be held instead.
  await assert.rejects(
    interpreter.runExecution({
      ...fixture.options,
      crashAt: { marker: golden.markerOf(fixture.executionRecord, 'green', 1, 'green', 1), point: 'before-intent' },
    }),
    (err) => err instanceof interpreter.CrashError,
  );
  const loaded = executionReads.loadTicket(fixture);
  assert.deepEqual([loaded.cursor.action, loaded.cursor.recovery], ['green', 1], 'the recovery pass');
  rmSync(loaded.sessions['green/1/green']?.transcriptPath as string);

  const result = await interpreter.runExecution({ ...fixture.options, record: loaded });
  const call = fixture.harness.calls[2];
  assert.equal(call?.marker, golden.markerOf(loaded, 'green', 1, 'green', 1), 'the recovery pass of the green call');
  assert.equal(call?.resume, null, 'the green Session is not resumed without its transcript');
  assert.ok(call?.brief?.includes(golden.GREEN_FAIL_OUTPUT), 'the full recovery Brief, not a nudge');
  assert.ok(
    fixture.logs.some((line) => /transcript/.test(line)),
    `the fresh start is logged: ${JSON.stringify(fixture.logs)}`,
  );
  assert.equal(result.outcome, 'ready-for-qa');
  // The resume continues at the recovery pass: no first-pass Action runs again, and the Actions after it carry its
  // number.
  assert.deepEqual(greenActions(fixture), ['green/0', 'test/0', 'green/1', 'test/1', 'commit/1', 'push/1', 'pr/1']);
});

test('bounds survive a restart', async (t) => {
  const review = (findings: unknown[]) => ({
    files: {},
    response: {
      claim: 'changes',
      summary: 'The review says changes.',
      definitionOfDoneMet: true,
      redGreenEvidenceOk: true,
      findings,
      diagnosis: '',
    },
  });
  const finding = (issue: string) => ({ severity: 'major', file: 'lib/add.mjs', issue, fix: 'Make it right.' });
  const fixture = await reviewFlow.reviewFixture(
    t,
    {
      'reviewer/1/review/0/1': review([finding('first problem')]),
      'implementer-fix/1/fix/0/1': {
        files: { 'lib/add.mjs': 'export const add = (a, b) => a + b; // one\n' },
        response: { ...golden.greenResponse, summary: 'Address the findings.' },
      },
      'reviewer/2/review/0/1': review([finding('second problem')]),
    },
    {
      configure: (configured) => {
        (configured.flows.golden.ticket.vertices.reviewer.route as { changes: { max: number } }).changes.max = 1;
      },
    },
  );
  const key = 'reviewer->implementer-fix:changes';
  const { loaded } = await crashResume.crashed(fixture, ['reviewer', 2, 'comment', 0], 'after-completion');
  assert.equal(loaded.traversals.get(key), 1, 'the Edge is at its Bound');

  const before = fixture.harness.calls.length;
  const result = await interpreter.runExecution({ ...fixture.options, record: loaded });
  assert.equal(result.outcome, 'needs-human', 'the changes Edge routes to its exhausted target');
  assert.ok(
    !fixture.harness.calls.slice(before).some((call) => call.brief?.startsWith('FIX VISIT')),
    'no fix call after the restart',
  );
  const final = executionReads.loadTicket(fixture);
  assert.equal(final.traversals.get(key), 1);
  assert.deepEqual(Object.fromEntries(final.visits), { red: 1, green: 1, reviewer: 2, 'implementer-fix': 1 });
});

test('a corrupt record holds the ticket', async (t) => {
  const fixture = await golden.fixture(t);
  const corrupt = '{ "schemaVersion": 1, "log": [';
  const database = stateDatabase.open(fixture.commonDir);
  database.prepare("UPDATE records SET json = ? WHERE kind = 'ticket' AND n = ?").run(corrupt, golden.TICKET);
  let err: unknown;
  try {
    executionReads.loadTicket(fixture);
  } catch (thrown) {
    err = thrown;
  }
  assert.ok(err instanceof record.RecordCorruptError, String(err));

  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, err));
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason as string, /corrupt/);
  assert.equal(
    caseDatabase.savedJson(fixture.commonDir, 'ticket', golden.TICKET),
    corrupt,
    'the corrupt record is never discarded',
  );
});

// #66: a lookup that fails proves nothing either way. The done comment landed before the crash, so only a working
// lookup can tell.
const badGateway = () =>
  Object.assign(new Error('gh: Bad Gateway (HTTP 502)\ngh api repos/{owner}/{repo}/issues/15/comments'), {
    code: 1,
    stdout: '',
    stderr: 'gh: Bad Gateway (HTTP 502)',
  });
const withDoneMarker = (fixture: golden.GoldenFixture, actionMarker: string) =>
  crashResume.withMarker(
    fixture.gh.comments.map((comment) => comment.body),
    actionMarker,
  );

test('a failed lookup is unknown, not absent', async (t) => {
  const fixture = await golden.fixture(t);
  const { actionMarker, loaded } = await crashResume.crashed(
    fixture,
    crashResume.EFFECTS.comment.place,
    'after-effect',
  );
  const entry = writeAhead.openIntents(loaded).find((open) => open.actionMarker === actionMarker);
  const down = {
    ...fixture.options.deps.gh,
    comments: async () => {
      throw badGateway();
    },
  };

  // Only the context a comment's lookup reads.
  const context = { executionRecord: loaded, gh: down, cwd: fixture.mainRoot } as unknown as Parameters<
    typeof effects.findEffect
  >[1];
  const found = await effects.findEffect(entry as writeAhead.WriteAheadEntry, context);
  assert.equal(found.status, 'unknown');
  assert.match((found as { error: Error }).error.message, /HTTP 502/);
  await assert.rejects(
    reconcile.reconcile({ ...crashResume.reconcileOptions(fixture, loaded), gh: down }),
    /HTTP 502/,
    'never taken for absence',
  );
  assert.deepEqual(executionReads.writeAheadSteps(loaded, actionMarker), ['intent'], 'no evidence or completion');
  assert.equal(withDoneMarker(fixture, actionMarker).length, 1);
});

test('a failed lookup in a Run is retried on the Action budget and finds the landed effect', async (t) => {
  const fixture = await golden.fixture(t);
  const { actionMarker } = await crashResume.crashed(fixture, crashResume.EFFECTS.comment.place, 'after-effect');
  const failures = { left: 1 };
  const gh = fixture.options.deps.gh;
  const once: typeof gh = {
    ...gh,
    comments: async (...args) => {
      if (failures.left-- > 0) throw badGateway();
      return gh.comments(...args);
    },
  };

  const result = await interpreter.runExecution({
    ...fixture.options,
    deps: { ...fixture.options.deps, gh: once },
    record: executionReads.loadTicket(fixture),
  });
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.equal(withDoneMarker(fixture, actionMarker).length, 1, 'not posted again');
  assert.deepEqual(fixture.sleeps, [60_000]);
  assert.deepEqual(executionReads.writeAheadSteps(executionReads.loadTicket(fixture), actionMarker), [
    'intent',
    'evidence',
    'complete',
  ]);
});

test('a resumed Visit whose Procedure changed is held', async (t) => {
  const fixture = await golden.fixture(t);
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
  golden.configure(fixture, (configured) => {
    (configured.procedures.implement as unknown as { recover: { max: number } }).recover.max = 2;
  });

  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, executionReads.loadTicket(fixture)));
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason as string, /Procedure implement/);

  await interpreter.runExecution({ ...fixture.options, record: executionReads.loadTicket(fixture) });
  assert.equal(executionReads.loadTicket(fixture).state, 'held');
  assert.equal(fixture.harness.calls.length, 2, 'nothing ran after the hold');
});

// What a hold Reconciliation decides advises (#499): the command that hands the Ticket back at the Vertex its cursor
// names, and the one that forgets its position. Each case arranges its hold on Ticket 15, crashed after green's commit
// completed, and its reason sentence stays as it was.
const RESET_HISTORY = { kind: 'integrity violation', text: 'The agent wrote outside its scope.' };

// The branch as a person's commit leaves it: at a head no Action of gg's made.
const movedByHand = (fixture: golden.GoldenFixture): reconcile.ReconcileGit => ({
  ...fixture.options.deps.git,
  headSha: async () => 'f'.repeat(40),
});
// An open reset intent that saved no worktree to finish from, so its reset cannot be told finished.
const openReset = (fixture: golden.GoldenFixture, loaded: record.ExecutionRecord) =>
  fixture.options.deps.database!.intent(loaded, golden.markerOf(loaded, 'green', 1, 'reset', 0), 'reset', {
    baseline: fixture.base,
    history: RESET_HISTORY,
  });
// The golden Flow with its green Vertex renamed in place, so the Flow has red, builder and publish.
function greenRenamed(fixture: golden.GoldenFixture): model.ResolvedFlow {
  const flow = structuredClone(fixture.flow);
  flow.ticket.vertices = new Map(
    [...flow.ticket.vertices].map(([name, vertex]) => [name === 'green' ? 'builder' : name, vertex]),
  );
  return flow;
}

test('a hold for a changed Procedure advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  golden.configure(fixture, (configured) => {
    (configured.procedures.implement as unknown as { recover: { max: number } }).recover.max = 2;
  });

  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, loaded));
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(
    decided.reason,
    /entered with Procedure implement as it was then, and the configuration has changed it since/,
  );
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a hold for a changed Harness launch profile or confinement advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    // The entry this Run has for the Harness, where the Config Hash pinned version 1.
    launch: () => ({ name: 'fake-headless', version: 2, confinement: 'none' }),
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(decided.reason, /entered with Harness fake's launch profile and confinement as they were then/);
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

test('a hold for a branch changed by hand advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    git: movedByHand(fixture),
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(decided.reason, /so it was changed by hand; nothing was committed, pushed or discarded\.$/);
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

test('a hold for an open intent whose effect conflicts advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  fixture.options.deps.database!.intent(loaded, golden.markerOf(loaded, 'green', 1, 'pr-ready', 0), 'pr-ready', {
    number: 1,
    sha: null,
    tree: null,
  });

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    find: async () => effects.conflicting('PR #3 is not the one this Action opened.'),
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.equal(decided.reason, 'PR #3 is not the one this Action opened.');
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a hold for an open intent whose effect is not recognised advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  fixture.options.deps.database!.intent(loaded, golden.markerOf(loaded, 'green', 1, 'teleport', 0), 'teleport', {
    branch: 'ticket/8',
    sha: 'abc',
  });

  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, loaded));
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(decided.reason, /names the effect teleport, which this gg does not recognise/);
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a hold for an interrupted reset that did not leave the worktree clean advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  openReset(fixture, loaded);

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    integrity: fixture.options.deps.integrity as integrity.Integrity,
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.equal(
    decided.reason,
    'An interrupted reset did not leave the worktree clean at its baseline; nothing was discarded.',
  );
  assert.equal(
    decided.advice,
    'Commit or discard the changes in the worktree first. To hand the Ticket back, run `gg work resume 15 --at ' +
      'green`, which starts a new Visit of green from the branch as it is now. To forget its position instead, run ' +
      '`gg work abandon 15`.',
  );
});

test('a hold for a Vertex the Flow no longer has advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);

  // The Flow has red, builder and publish, and the record's cursor names green.
  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, loaded, greenRenamed(fixture)));
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.equal(decided.reason, 'The record continues at Vertex green, which the Flow no longer has.');
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at <vertex>` with a Vertex the Flow has: red, builder, ' +
      'publish. To forget its position instead, run `gg work abandon 15`.',
  );
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a hold for a branch changed by hand, its cursor at an end state and no Vertex advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  loaded.cursor = record.terminalCursor('needs-human');

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    git: movedByHand(fixture),
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(decided.reason, /so it was changed by hand/);
  assert.equal(
    decided.advice,
    'To hand the Ticket back, run `gg work resume 15 --at <vertex>`, which starts a new Visit of <vertex> from the ' +
      'branch as it is now. To forget its position instead, run `gg work abandon 15`.',
  );
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a hold for an interrupted reset, its cursor at an end state and no Vertex advises the command that releases it (#499)', async (t) => {
  const { fixture, loaded } = await crashResume.crashedAfterGreenCommit(t);
  loaded.cursor = record.terminalCursor('needs-human');
  openReset(fixture, loaded);

  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(fixture, loaded),
    integrity: fixture.options.deps.integrity as integrity.Integrity,
  });
  assert.ok(decided.next === 'hold', JSON.stringify(decided));
  assert.match(decided.reason, /^An interrupted reset did not leave the worktree clean/);
  assert.equal(
    decided.advice,
    'Commit or discard the changes in the worktree first. To hand the Ticket back, run `gg work resume 15 --at ' +
      '<vertex>`, which starts a new Visit of <vertex> from the branch as it is now. To forget its position ' +
      'instead, run `gg work abandon 15`.',
  );
});

// The advice travels in the hold's advice field, so it follows the reason and is never part of the Terminal Reason.
test("a Reconciliation hold's comment and end line give its release command after its reason (#499)", async (t) => {
  const fixture = await golden.fixture(t);
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
  golden.configure(fixture, (configured) => {
    (configured.procedures.implement as unknown as { recover: { max: number } }).recover.max = 2;
  });

  const result = await interpreter.runExecution({ ...fixture.options, record: executionReads.loadTicket(fixture) });
  assert.deepEqual([result.outcome, result.held], ['needs-human', true]);
  const held = executionReads.loadTicket(fixture);
  const reason = held.terminalReason!.text;
  assert.match(reason, /the configuration has changed it since; nothing was run or discarded\.$/);
  assert.equal(
    held.terminalStop?.advice,
    'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the branch ' +
      'as it is now. To forget its position instead, run `gg work abandon 15`.',
    'the stop saves the advice',
  );
  const comment = fixture.gh.comments.at(-1)!.body;
  assert.ok(
    comment.includes(
      `**Terminal Reason:** ${reason}\n\n` +
        'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the ' +
        'branch as it is now. To forget its position instead, run `gg work abandon 15`.\n',
    ),
    comment,
  );
  assert.ok(
    fixture.logs.includes(
      `#15 needs-human: ${reason} ` +
        'To hand the Ticket back, run `gg work resume 15 --at green`, which starts a new Visit of green from the ' +
        'branch as it is now. To forget its position instead, run `gg work abandon 15`.',
    ),
    fixture.logs.join('\n'),
  );
});

// gg work resume at the held Vertex starts a new Visit there with no Action yet and keeps the saved snapshot
// (lib/work.ts), which is how a Ticket held for its Procedure gets out (#428 D3).
test('a Visit resumed at the Vertex its Procedure hold stopped continues', async (t) => {
  const fixture = await golden.fixture(t);
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
  golden.configure(fixture, (configured) => {
    (configured.procedures.implement as unknown as { recover: { max: number } }).recover.max = 2;
  });
  const decide = (executionRecord: record.ExecutionRecord) =>
    reconcile.reconcile(crashResume.reconcileOptions(fixture, executionRecord));
  const executionRecord = executionReads.loadTicket(fixture);
  assert.equal((await decide(executionRecord)).next, 'hold');

  executionRecord.cursor = { vertex: 'green', visit: 2, action: null, recovery: 0, attempt: 1 };
  assert.equal((await decide(executionRecord)).next, 'continue');
});
