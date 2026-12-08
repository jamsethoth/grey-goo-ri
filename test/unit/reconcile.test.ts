import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as config from '../../lib/config.ts';
import * as reset from '../../lib/effects/reset.ts';
import * as integrity from '../../lib/integrity.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as reconcile from '../../lib/reconcile.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import type * as writeAhead from '../../lib/write-ahead.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as crashResume from '../support/crash-resume.ts';
import * as effectFixture from '../support/effect-fixture.ts';
import * as executionContext from '../support/execution-context.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import * as firstVisit from '../support/first-visit.ts';
import * as keys from '../support/keys.ts';
import * as namedFlow from '../support/named-flow.ts';
import * as pinnedValue from '../support/pinned-value.ts';
import * as remoteFailures from '../support/remote-failures.ts';
import * as resetInterruption from '../support/reset-interruption.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// The Ticket branch's log from its head: two commits since the base, the base, and the commit the base was cut from.
const branchLog = [
  { sha: 'c'.repeat(40), message: 'feat: b' },
  { sha: 'b'.repeat(40), message: 'feat: a' },
  { sha: 'a'.repeat(40), message: 'base' },
  { sha: '9'.repeat(40), message: 'before the base' },
];
const onBranch = (base: string) =>
  ({
    worktree: '/wt',
    base,
    options: { deps: { git: { commitLog: async () => branchLog } } },
  }) as unknown as Parameters<typeof executionReads.branchMessages>[0];

test('branchMessages lists the commits since the base, oldest first', async () => {
  assert.deepEqual(await executionReads.branchMessages(onBranch('a'.repeat(40))), ['feat: a', 'feat: b']);
});

test('branchMessages throws when the base is not in the log', async () => {
  await assert.rejects(executionReads.branchMessages(onBranch('d'.repeat(40))), /base d{40} is not in the log/);
});

// Only a corrupt row is held for a human; any other failure to read the record reaches the caller. This case also keeps
// the coverage gate steady: without a process that runs the rethrow, some orders of node's merge of the test processes'
// ranges leave it uncovered (#281).
test('a record the State Database cannot open fails with its error, not as a corrupt record', async (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-reconcile-');
  mkdirSync(join(commonDir, 'gg', 'gg.db'), { recursive: true });
  assert.throws(
    () => reconcile.loadExecutionRecord(commonDir, 1, stateDatabase),
    (err: Error) => !(err instanceof record.RecordCorruptError) && /unable to open database file/.test(err.message),
  );
});

test('a corrupt row loads as corrupt, not as an error', async (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-reconcile-');
  stateDatabase.open(commonDir).prepare("INSERT INTO records (kind, n, json) VALUES ('ticket', 1, '{')").run();
  const loaded = reconcile.loadExecutionRecord(commonDir, 1, stateDatabase);
  assert.equal(loaded.executionRecord, null);
  assert.ok(loaded.corrupt instanceof record.RecordCorruptError);
  assert.equal(loaded.corrupt.raw, '{', 'the error keeps the row');
});

// An Integrity Violation at red's Attempt, which a reset rolls back.
const violating = (fixture: golden.GoldenFixture): integrity.Integrity => ({
  ...(fixture.options.deps.integrity as integrity.Integrity),
  findViolations: async () => ({
    violations: [
      { worktree: fixture.worktree, surface: 'head', before: fixture.base, after: 'a'.repeat(40) },
    ] as integrity.IntegrityViolation[],
  }),
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a reset whose evidence was saved but not its completion is completed without a second History item', async (t) => {
  const fixture = await golden.fixture(t);
  await interpreter.runExecution({
    ...fixture.options,
    deps: { ...fixture.options.deps, integrity: violating(fixture) },
  });
  const executionRecord = record.load(fixture.commonDir, 'ticket', golden.TICKET) as record.ExecutionRecord;
  executionRecord.writeAheadLog = executionRecord.writeAheadLog.filter(
    (entry) => !(entry.effect === 'reset' && entry.step === 'complete'),
  );

  assert.equal(await reconcile.resets(executionRecord, { git: fixture.options.deps.git }), 'continue');
  assert.equal(executionRecord.history.length, 1);
  assert.deepEqual(crashResume.resetEntries(executionRecord), ['intent', 'evidence', 'complete']);
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a failed HEAD read after the reset of an Integrity Violation leaves the History item to Reconciliation, once', async (t) => {
  const fixture = await golden.fixture(t);
  fixture.options.deps.integrity = violating(fixture);
  const git = fixture.options.deps.git;
  const noted = resetInterruption.notedReset(git);
  fixture.options.deps.git = {
    ...noted.git,
    headSha: async (cwd) => {
      if (noted.reset()) throw new interpreter.CrashError('head read failed');
      return git.headSha(cwd);
    },
  };
  await assert.rejects(interpreter.runExecution(fixture.options), /head read failed/);

  const loaded = record.load(fixture.commonDir, 'ticket', golden.TICKET) as record.ExecutionRecord;
  assert.deepEqual(loaded.history, [], 'no History item is saved without the reset evidence');
  assert.equal(await reconcile.resets(loaded, { git }), 'continue');
  assert.equal(loaded.history.length, 1);
});

// A push that landed before the crash is found on the remote by its sha, which Reconciliation saves as its evidence, so
// the resume completes the push rather than making it again.
test('a push that landed before a crash is found by its remote sha', async (t) => {
  const fixture = await golden.fixture(t);
  const { actionMarker, loaded } = await crashResume.crashed(fixture, crashResume.EFFECTS.push.place, 'after-effect');
  const pushed = await executionReads.originSha(fixture);

  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, loaded));
  assert.equal(decided.next, 'continue');
  assert.deepEqual(executionReads.writeAheadSteps(loaded, actionMarker), ['intent', 'evidence']);
  assert.deepEqual(loaded.writeAheadLog.findLast((entry) => entry.actionMarker === actionMarker)?.evidence, {
    remoteSha: pushed,
  });
});

// Reconciliation finishes open resets before it looks for any other intent, which would hold a reset as an effect it
// does not recognise.
test('an open reset is finished before any intent is looked for, so the Ticket continues', async (t) => {
  const given = await effectFixture.effectFixture(t);
  given.write('extra.txt', 'left by the agent\n');
  const left = await given.context.integrity.snapshot(given.worktree);
  const history = { kind: 'integrity violation', text: 'The agent wrote outside its scope.' };
  const actionMarker = given.markerOf('reset');
  given.database.intent(given.executionRecord, actionMarker, reset.effect.name, {
    baseline: given.fixture.base,
    history,
    left: { ...left, files: {} },
  });
  const decided = await reconcile.reconcile({
    ...crashResume.reconcileOptions(given.fixture, given.executionRecord),
    database: given.database,
  });
  assert.equal(decided.next, 'continue', JSON.stringify(decided));
  assert.deepEqual(executionReads.writeAheadSteps(given.executionRecord, actionMarker), [
    'intent',
    'evidence',
    'complete',
  ]);
  assert.deepEqual(given.executionRecord.history, [history]);
});

test('an unknown intent effect holds', async (t) => {
  const fixture = await golden.fixture(t);
  fixture.options.deps.database!.intent(fixture.executionRecord, 'gg:someone-elses', 'teleport', {
    branch: 'ticket/8',
    sha: 'abc',
  });
  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, fixture.executionRecord));
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason as string, /teleport/);
});

test('a finder-less replay-safe action replays', async (t) => {
  const fixture = await golden.fixture(t);
  fixture.options.deps.database!.intent(fixture.executionRecord, 'gg:pr-ready', 'pr-ready', {
    number: 1,
    sha: null,
    tree: null,
  });
  const decided = await reconcile.reconcile(crashResume.reconcileOptions(fixture, fixture.executionRecord));
  assert.equal(decided.next, 'continue');
  assert.deepEqual(executionReads.writeAheadSteps(fixture.executionRecord, 'gg:pr-ready'), ['intent']);
});

test('a record at a Vertex named constructor resumes, and one the Flow lacks holds', async (t) => {
  const names = namedFlow.PROTOTYPE;
  // Crashed after the commit of the Visit to the Vertex named constructor, then resumed: the same as the ordinary
  // Flow's restart, renamed.
  const ordinary = await namedFlow.restartNamed(t, namedFlow.ORDINARY);
  assert.equal(ordinary.result.outcome, 'ready-for-qa');
  assert.deepEqual(await namedFlow.restartNamed(t, names), namedFlow.renamed(ordinary));

  const held = await namedFlow.namedFixture(t, names);
  await crashResume.crashed(held, [names.first, 1, names.commit, 0], 'after-completion');
  // The same Flow with that Vertex renamed, so the record continues at a Vertex the Flow lacks.
  const lacking = golden.resolve(namedFlow.namedConfig({ ...names, first: 'builder' }));
  const ended = await interpreter.runExecution({
    ...held.options,
    pinned: pinnedValue.withFlow(held.options.pinned, lacking),
    record: executionReads.loadTicket(held),
  });
  assert.deepEqual([ended.outcome, ended.held], ['needs-human', true]);
  assert.match(
    executionReads.loadTicket(held).terminalReason!.text,
    /The record continues at Vertex constructor, which the Flow no longer has\./,
  );
});

// Every way a resumed Visit's Harness can differ from what its Config Hash pinned, made on the Harness that runs, with
// this Run's Flow still on that Harness or moved to another, at each resume point that reaches an agent call (#428 D1).
const PINNED_FAKE = { name: 'fake-headless', version: 1, confinement: 'none' };
const MOVED = { other: { name: 'other-headless', version: 1, confinement: 'none' } };
const RETRIED = {
  ...golden.firstVisitResponses,
  [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: {
    failure: { failureClass: 'transient' as const, retryAfterMs: 0 },
  },
  [keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt: 2 })]: {
    files: { 'lib/add.mjs': goldenRun.RIGHT_ADD },
    response: golden.greenResponse,
  },
};
const CHANGES = [
  ['launch profile changed is held before any agent call', { launchProfile: { name: 'fake-headless', version: 2 } }],
  ['confinement changed is held before any agent call', { capabilities: { confinement: 'trusted-commands' } }],
  ['launch profile and confinement unchanged continues', null],
] as const;
for (const [change, harnessNow] of CHANGES)
  for (const moved of [false, true])
    for (const pending of [false, true]) {
      const flowAt = moved ? 'moved to another Harness' : 'still on it';
      const point = pending ? 'an agent call pending' : 'after the commit';
      test(`a resumed Visit whose Harness's ${change}, its Flow ${flowAt}, ${point}`, async (t) => {
        const fixture = await golden.fixture(t, pending ? { responses: RETRIED } : {});
        const { pinned } = fixture.options;
        stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, {
          ...pinned.configuration,
          launchProfile: { fake: PINNED_FAKE },
        });
        Object.assign(fixture.harness, { launchProfile: { name: 'fake-headless', version: 1 } });
        await (pending
          ? crashResume.crashed(fixture, ['green', 1, 'green', 0, 1], 'after-completion')
          : crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion'));
        const callsBefore = fixture.harness.calls.length;
        if (harnessNow && 'launchProfile' in harnessNow) Object.assign(fixture.harness, harnessNow);
        if (harnessNow && 'capabilities' in harnessNow)
          Object.assign(fixture.harness.capabilities, harnessNow.capabilities);

        // This Run pins what a real gg run pins: the entry of the Harness the Flow uses now.
        const launchProfile = moved ? MOVED : { fake: config.launchEntry(fixture.options.harness!) };
        const ended = await interpreter.runExecution({
          ...fixture.options,
          pinned: { ...pinned, configuration: { ...pinned.configuration, launchProfile } },
          record: executionReads.loadTicket(fixture),
        });
        const held = harnessNow !== null;
        assert.deepEqual([ended.outcome, ended.held === true], [held ? 'needs-human' : 'ready-for-qa', held]);
        if (held || pending)
          assert.equal(fixture.harness.calls.length - callsBefore, held ? 0 : 1, 'agent calls after the resume');
        if (!held) return;
        assert.match(
          executionReads.loadTicket(fixture).terminalReason!.text,
          /entered with Harness fake's launch profile and confinement as they were then, and this Run has changed them/,
        );
      });
    }

// A call a fallback ran is on its own Agent's Harness, so the launch hold judges the Harness its intent names, not the
// Vertex's Agent's (ADR 0037, #611 Q2 A).
test("an interrupted call on a fallback's Harness is held when that Harness's launch changed", async (t) => {
  const fixture = await golden.fixture(t);
  const { pinned } = fixture.options;
  const standby = { name: 'standby-headless', version: 1, confinement: 'none' };
  stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, {
    ...pinned.configuration,
    launchProfile: { fake: PINNED_FAKE, standby },
  });
  fixture.harness.run = () => Promise.reject(new interpreter.CrashError('gg died during the call'));
  await assert.rejects(interpreter.runExecution(fixture.options), interpreter.CrashError);
  const executionRecord = executionReads.loadTicket(fixture);
  const intent = reconcile.interruptedAttempt(executionRecord)!;
  const payload = intent.payload as { agent: { harness: string } };
  payload.agent = { ...payload.agent, harness: 'standby' };
  const launch = (harness: string) => (harness === 'standby' ? { ...standby, version: 2 } : PINNED_FAKE);

  const decided = await reconcile.reconcile({ ...crashResume.reconcileOptions(fixture, executionRecord), launch });
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason!, /entered with Harness standby's launch profile and confinement as they were then/);
});

// With no call open, the Agent that made the Visit's last call may resume its Session, so the launch hold judges its
// Harness beside the Vertex's own (#611 review F4): here the backup, on Harness standby, failed Attempt 2.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a resumed Visit whose last call a fallback made on another Harness is held when that Harness's launch changed", async (t) => {
  const transient = { files: {}, response: null, failure: { failureClass: 'transient' as const, retryAfterMs: 0 } };
  const attemptKey = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
  const fixture = await golden.fixture(t, {
    responses: firstVisit.firstVisitWith({ [attemptKey(1)]: transient, [attemptKey(2)]: transient }),
  });
  const backup = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: { 'failure.class': 'transient' } }], [backup]);
  const { pinned } = fixture.options;
  const standby = { name: 'standby-headless', version: 1, confinement: 'none' };
  stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, {
    ...pinned.configuration,
    launchProfile: { fake: PINNED_FAKE, standby },
  });
  const attempt3 = golden.markerOf(fixture.executionRecord, 'green', 1, 'green', 0, 3);
  await assert.rejects(
    interpreter.runExecution({ ...fixture.options, crashAt: { marker: attempt3, point: 'before-intent' } }),
    interpreter.CrashError,
  );
  const executionRecord = executionReads.loadTicket(fixture);
  // The backup runs on Harness standby: its pin and its call's evidence say so.
  executionRecord.configurationSnapshot!.fallbacks!.backup!.agent.harness = 'standby';
  for (const entry of executionRecord.writeAheadLog) {
    const called = entry.step === 'evidence' ? (entry.evidence as writeAhead.CallEvidence | null) : null;
    if (called?.agent?.name === 'backup') called.agent.harness = 'standby';
  }
  assert.equal(reconcile.interruptedAttempt(executionRecord), undefined, 'no call open');
  const launch = (harness: string) => (harness === 'standby' ? { ...standby, version: 2 } : PINNED_FAKE);

  const decided = await reconcile.reconcile({ ...crashResume.reconcileOptions(fixture, executionRecord), launch });
  assert.equal(decided.next, 'hold');
  assert.match(decided.reason!, /entered with Harness standby's launch profile and confinement as they were then/);
});

// gg work resume at the held Vertex starts a new Visit there with no Action yet and keeps the saved snapshot
// (lib/work.ts), which is how a Ticket held for its Harness's launch gets out (#428 D3).
test('a Visit resumed at the Vertex its launch hold stopped continues', async (t) => {
  const fixture = await golden.fixture(t);
  const { pinned } = fixture.options;
  stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, {
    ...pinned.configuration,
    launchProfile: { fake: PINNED_FAKE },
  });
  await crashResume.crashed(fixture, crashResume.EFFECTS.commit.place, 'after-completion');
  const launch = () => ({ ...PINNED_FAKE, version: 2 });
  const decide = (executionRecord: record.ExecutionRecord) =>
    reconcile.reconcile({ ...crashResume.reconcileOptions(fixture, executionRecord), launch });
  const executionRecord = executionReads.loadTicket(fixture);
  assert.equal((await decide(executionRecord)).next, 'hold');

  executionRecord.cursor = { vertex: 'green', visit: 2, action: null, recovery: 0, attempt: 1 };
  assert.equal((await decide(executionRecord)).next, 'continue');
});

const { NEEDS_HUMAN_LABEL } = executionContext;
const stateLabels = (fixture: runFixture.RunFixture) =>
  [...fixture.gh.labels].filter((name) => name.startsWith('gg:state:'));

// A Ticket that waited at its approve Vertex, ended at gg's own needs-human when the owner rejected it, and waits there
// again after gg work resume: the write-ahead log still holds the stop's label (#643).
async function waitingAfterResume(t: TestContext) {
  const fixture = runFixture.fixture(t);
  const { procedures, flows } = fixture.options.config.repository;
  procedures.approval = { actions: [{ id: 'ask', do: 'await-approval', decisions: ['approved', 'rejected'] }] };
  const { vertices } = flows.default!.ticket;
  vertices.green!.route = { ok: 'approve' };
  vertices.approve = { procedure: 'approval', route: { approved: 'publish', rejected: { end: 'needs-human' } } };
  fixture.gh.permissions.set(approvalFlow.OWNER, 'write');
  await run.runTarget(fixture.options);
  fixture.gh.humanAddsLabel(approvalFlow.REJECTED_LABEL, approvalFlow.OWNER);
  await run.runTarget(fixture.options);
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], 'gg stopped the Ticket');
  const [waiting] = await run.runTarget({ ...fixture.options, resume: { vertex: 'approve' } });
  assert.equal(waiting?.outcome, 'pending', 'the resumed Ticket waits again');
  return fixture;
}

test("a person's needs-human label abandons a Ticket that waits again after gg's own stop and a resume", async (t) => {
  const fixture = await waitingAfterResume(t);
  fixture.gh.humanAddsLabel(NEEDS_HUMAN_LABEL, approvalFlow.OWNER);

  const [result] = await run.runTarget(fixture.options);
  assert.equal(result?.outcome, 'abandoned');
  assert.equal(executionReads.loadTicket(fixture).state, 'abandoned');
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], "the person's label stays, alone");
});

test("a person's needs-human label abandons a resumed Ticket that also carries a Decide Label", async (t) => {
  const fixture = await waitingAfterResume(t);
  fixture.gh.humanAddsLabel(approvalFlow.APPROVED_LABEL, approvalFlow.OWNER);
  fixture.gh.humanAddsLabel(NEEDS_HUMAN_LABEL, approvalFlow.OWNER);

  const [result] = await run.runTarget(fixture.options);
  assert.equal(result?.outcome, 'abandoned');
  assert.equal(executionReads.loadTicket(fixture).state, 'abandoned');
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], "the person's label stays, alone");
  assert.equal(fixture.gh.pr()?.isDraft, true, 'nothing is published');
});

// Stops the Ticket at gg's own needs-human by failing every fetch of main, then resumes it at `vertex`, where a person
// sets needs-human while gg waits to fetch main again. Gives the resumed Run's result.
async function labelledInFetchWait(fixture: runFixture.RunFixture, vertex: string) {
  remoteFailures.failBaseFetch(fixture, 3);
  await run.runTarget(fixture.options);
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], 'gg stopped the Ticket');
  remoteFailures.failBaseFetch(fixture, 1);
  const { sleep } = fixture.clock;
  fixture.clock.sleep = async (ms) => {
    fixture.gh.humanAddsLabel(NEEDS_HUMAN_LABEL, approvalFlow.OWNER);
    await sleep(ms);
  };
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex } });
  return result;
}

test("a person's needs-human label set while a resumed Ticket's review waits to fetch spares its Agent", async (t) => {
  const secondReview = keys.responseKey({ vertex: 'reviewer', visit: 2, action: 'review' });
  const responses = firstVisit.firstVisitWith({ [secondReview]: reviewFlow.reviewed(reviewFlow.review('ok')) });
  const fixture = runFixture.fixture(t, { responses, fullFlow: true });

  const result = await labelledInFetchWait(fixture, 'reviewer');
  assert.equal(result?.outcome, 'abandoned');
  assert.equal(fixture.harness.calls.length, 2, 'red and green alone');
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], "the person's label stays, alone");
});

test("a person's needs-human label set while a resumed Ticket's ready-for-qa waits to fetch abandons it", async (t) => {
  const fixture = runFixture.fixture(t);

  const result = await labelledInFetchWait(fixture, 'publish');
  assert.equal(result?.outcome, 'abandoned');
  assert.deepEqual(stateLabels(fixture), [NEEDS_HUMAN_LABEL], "the person's label stays, alone");
});
