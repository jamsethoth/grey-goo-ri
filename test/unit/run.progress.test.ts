// When a Run prints its Visit and Action lines (#720): as they happen, after their save, and only in a Run that enters
// a Visit. What each line says is lib/run-progress.ts's, in run-progress.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type * as events from '../../lib/events.ts';
import * as labels from '../../lib/labels.ts';
import * as procedures from '../../lib/procedures.ts';
import * as run from '../../lib/run.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as addSuite from '../support/add-suite.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as executionContext from '../support/execution-context.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as interruptedCall from '../support/interrupted-call.ts';
import * as keys from '../support/keys.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';
import * as suiteRuns from '../support/suite-runs.ts';

type RunFixture = runFixture.RunFixture;
type Configure = (fixture: RunFixture) => void;

const { firstVisitResponses } = golden;
// A Visit's line or an Action's, as the terminal has it, and an Action's alone.
const PROGRESS_LINE = /^\[o\/r\] #15 \S+ visit \d+( started| resumed|:)/;
const ACTION_LINE = /^\[o\/r\] #15 \S+ visit \d+: /;
const progressOf = (logs: string[]) => logs.filter((line) => PROGRESS_LINE.test(line));
// A Run's lines after its start and its configuration's warnings.
const afterStart = (lines: string[]) => lines.filter((line) => !/^\[o\/r\] (run \S+ started|warning:) /.test(line));

// The Action Events of a Flow's Vertices: those of an admission hold, a Terminal's report or gg work done name an end.
const isFlowAction = (event: { type: string; vertex?: unknown }): event is events.ActionEvent =>
  event.type === 'action' && ![...labels.END_STATES, labels.DONE].includes(event.vertex as 'done');
const flowActions = (fixture: RunFixture) => fixture.readEvents().filter((event) => isFlowAction(event));

const red = { vertex: 'red', visit: 1, action: 'red' };
const transientRed = {
  ...structuredClone(firstVisitResponses),
  [keys.responseKey(red)]: { response: null, failure: { failureClass: 'transient', retryAfterMs: 0 } },
  [keys.responseKey({ ...red, attempt: 2 })]: structuredClone(firstVisitResponses)[keys.responseKey(red)],
} as golden.GoldenOptions['responses'];
const greenKey = (recovery: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', recovery });

// The Run's fixture once `configure` has seen it and before anything runs.
function prepared(t: TestContext, configure: Configure, options: runFixture.RunFixtureOptions = {}) {
  const fixture = runFixture.fixture(t, options);
  configure(fixture);
  return fixture;
}

// The first passing Check's processes are not confirmed gone, so its result is held for the next Run.
function heldCheck(fixture: RunFixture) {
  const held = { once: false };
  suiteRuns.editRuns(fixture, (ran) => {
    if (held.once || ran.code !== 0) return ran;
    held.once = true;
    return { ...ran, cleanup: { ...addSuite.CONFIRMED, confirmed: false, reason: 'termination refused' } };
  });
}

// One Ticket for each way an Action's result is saved, whose `target` is the Action Event that shows it was.
const TICKETS: {
  kind: string;
  target: (event: events.ActionEvent) => boolean;
  runs: (t: TestContext, configure: Configure) => Promise<unknown>;
}[] = [
  {
    kind: 'a review asks for changes, which a fix makes',
    target: ({ vertex, action }) => vertex === 'implementer-fix' && action === 'push',
    runs: async (t, configure) => {
      const { review, reviewed } = reviewFlow;
      const responses = {
        ...structuredClone(firstVisitResponses),
        ...reviewFlow.okReview,
        'reviewer/1/review/0/1': reviewed(review('changes', [reviewFlow.MAJOR], { definitionOfDoneMet: false })),
        'implementer-fix/1/fix/0/1': reviewFlow.fixed({ 'lib/add.mjs': `${goldenRun.RIGHT_ADD}// numbers only\n` }),
        'reviewer/2/review/0/1': reviewed(review('ok')),
      };
      await run.runTarget(prepared(t, configure, { responses, fullFlow: true }).options);
    },
  },
  {
    kind: 'a person approves between two Runs',
    target: ({ vertex, action }) => vertex === 'approve' && action === 'ask',
    runs: async (t, configure) => {
      const fixture = await stoppedTicket.waitingForApproval(t, configure);
      fixture.gh.humanAddsLabel(approvalFlow.APPROVED_LABEL, approvalFlow.OWNER);
      await run.runTarget(fixture.options);
    },
  },
  {
    kind: 'a failed Check is recovered',
    target: ({ vertex, action, outcome }) => vertex === 'green' && action === 'test' && outcome !== 'ok',
    runs: async (t, configure) => {
      const responses = {
        ...structuredClone(firstVisitResponses),
        [greenKey(0)]: goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.WRONG_ADD }),
        [greenKey(1)]: goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD }),
      };
      const fixture = prepared(t, configure, { responses });
      fixture.options.deps.exec = addSuite.addSuite({ worktree: fixture.worktree, checksSum: true });
      await run.runTarget(fixture.options);
    },
  },
  {
    kind: "an Agent's call fails, then its retry passes",
    target: ({ vertex, action, attempt }) => vertex === 'red' && action === 'red' && attempt === 1,
    runs: async (t, configure) => run.runTarget(prepared(t, configure, { responses: transientRed }).options),
  },
  {
    kind: 'an Agent edits a committed test, which stops the Ticket',
    target: ({ outcome }) => outcome === 'integrity-violation',
    runs: async (t, configure) => {
      const responses = {
        ...structuredClone(firstVisitResponses),
        [greenKey(0)]: goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD, 'test/add.test.mjs': '// gone\n' }),
      };
      await run.runTarget(prepared(t, configure, { responses }).options);
    },
  },
  {
    kind: 'GitHub refuses a remote Action',
    target: ({ vertex, action, outcome }) => vertex === 'green' && action === 'pr' && outcome === 'fault',
    runs: async (t, configure) => {
      const fixture = prepared(t, configure);
      fixture.gh.fail({ matches: (args) => args[0] === 'pr' && args[1] === 'create', status: 403 });
      await run.runTarget(fixture.options);
    },
  },
  {
    kind: "a Check's held result is settled by the next Run",
    target: ({ vertex, action, outcome }) => vertex === 'green' && action === 'test' && outcome === 'ok',
    runs: async (t, configure) => {
      const fixture = prepared(t, configure);
      heldCheck(fixture);
      assert.equal((await run.runTarget(fixture.options))[0]!.outcome, 'pending');
      await run.runTarget(fixture.options);
    },
  },
  {
    kind: 'an earlier Run died during a call, which the next Run records',
    target: ({ outcome }) => outcome === 'interrupted',
    runs: async (t, configure) => {
      const fixture = await cutOff(t, 'job', configure);
      await run.runTarget(fixture.options);
    },
  },
];

// Ticket 15 after a Run in which gg died during red's call: gone with its `job`, so the next Run retries the call, or
// with its processes `unsaved`, so the next Run holds the Ticket.
async function cutOff(t: TestContext, how: interruptedCall.Interruption, configure: Configure = () => {}) {
  const responses = interruptedCall.interruptedResponses({ 1: how }, { files: {} });
  const fixture = prepared(t, configure, { responses });
  interruptedCall.interrupting(fixture.harness, { 1: how });
  await run.runTarget(fixture.options);
  assert.equal(executionReads.loadTicket(fixture).state, 'active', 'gg died with the Execution under way');
  return fixture;
}

// The Ticket's fixture once its Runs are over.
async function ranTicket(t: TestContext, ticket: (typeof TICKETS)[number], configure: Configure = () => {}) {
  const ran: { fixture: RunFixture | null } = { fixture: null };
  await ticket.runs(t, (fixture) => {
    ran.fixture = fixture;
    configure(fixture);
  });
  return ran.fixture!;
}

// `#15 red visit 1 started` or `#15 red visit 1: commit ok` of each progress line, its time, cost and tokens left out.
const shortened = (line: string) => line.replace(/^\[o\/r\] /, '').replace(/(; spent|, \d+(m \d+)?s).*$/, '');

const lineOf = ({ vertex, visit, action, outcome }: events.ActionEvent) =>
  `#15 ${vertex} visit ${visit}: ${action} ${outcome}`;

// The lines of what a later Run records before it enters a Visit: the call an earlier Run was cut off in (#504), the
// rescue of that call's work, and the cleanup request it answers. They wait for the Visit, since a Run that enters none
// prints no more than its start and its end.
const BEFORE_VISIT = /: (\S+ interrupted|interrupted-rescue \S+|\S+\.cleanup-release\.\d+ \S+)(,|$)/;

// The lines the Action Events call for, in order: one for each, and one as each Run enters a Visit, after the lines of
// what that Run recorded before it.
function expectedLines(fixture: RunFixture): string[] {
  const visits = new Set<string>();
  const open = { visit: '' };
  return flowActions(fixture).flatMap((event) => {
    const place = `#15 ${event.vertex} visit ${event.visit}`;
    const line = lineOf(event);
    const known = visits.has(place);
    const start = `${place} ${known ? 'resumed' : 'started'}`;
    visits.add(place);
    // A Run cut off in the Visit's first call had entered the Visit and recorded nothing in it.
    if (BEFORE_VISIT.test(line)) return known ? [line] : [start, line];
    const entered = `${event.run} ${place}`;
    const started = open.visit === entered ? [] : [start];
    open.visit = entered;
    return [...started, line];
  });
}

test('a Run prints a line as it enters a Visit and one for each Action Event, however the Action ends', async (t) => {
  const kinds = new Set<string>();
  for (const ticket of TICKETS) {
    const fixture = await ranTicket(t, ticket);
    const actions = flowActions(fixture);
    assert.ok(
      actions.some(ticket.target),
      `${ticket.kind}: its Action Event is saved: ${JSON.stringify(expectedLines(fixture))}`,
    );
    for (const { procedure, action } of actions) {
      const declared = fixture.options.config.repository.procedures[procedure ?? '']?.actions;
      const kind = declared?.find(({ id }) => id === action)?.do;
      if (kind !== undefined) kinds.add(kind as string);
    }
    assert.deepEqual(progressOf(fixture.logs).map(shortened), expectedLines(fixture), ticket.kind);
  }
  assert.deepEqual([...kinds].sort(), Object.keys(procedures.ACTION_KEYS).sort(), 'the Tickets run every Action kind');
});

// Every Action Event another connection reads, so only those whose save has landed, as its line.
function savedLines(fixture: RunFixture): string[] {
  const connection = new DatabaseSync(join(fixture.commonDir, 'gg', 'gg.db'), { readOnly: true });
  try {
    return connection
      .prepare("SELECT json FROM events WHERE type = 'action' ORDER BY id")
      .all()
      .map((row) => lineOf(JSON.parse(row.json as string) as events.ActionEvent));
  } finally {
    connection.close();
  }
}

test("an Action's line is printed once its save has landed, and before the Ticket's next Action ends", async (t) => {
  for (const ticket of TICKETS) {
    const printed: string[] = [];
    const untimely: { line: string; saved: string[] }[] = [];
    const fixture = await ranTicket(t, ticket, (configured) => {
      const { log } = configured.options;
      configured.options.log = (logged) => {
        log(logged);
        if (!ACTION_LINE.test(logged)) return;
        const line = shortened(logged);
        const saved = savedLines(configured);
        printed.push(line);
        if (BEFORE_VISIT.test(line) ? !saved.includes(line) : saved.at(-1) !== line) untimely.push({ line, saved });
      };
    });
    assert.equal(printed.length, flowActions(fixture).length, `${ticket.kind}: every Action prints`);
    assert.deepEqual(untimely, [], `${ticket.kind}: each line's Action is the last one saved`);
  }
});

test('an Action whose save fails prints no line', async (t) => {
  for (const ticket of TICKETS) {
    const failed = { saves: 0 };
    const undo = caseDatabase.failAppends(t, (event) => {
      const failing = isFlowAction(event) && ticket.target(event);
      if (failing) failed.saves += 1;
      return failing;
    });
    const fixture = await ranTicket(t, ticket);
    undo();
    assert.ok(failed.saves > 0, `${ticket.kind}: its Action's save fails`);
    assert.deepEqual(
      progressOf(fixture.logs)
        .filter((line) => ACTION_LINE.test(line))
        .map(shortened),
      flowActions(fixture).map(lineOf),
      ticket.kind,
    );
  }
});

const runLogOf = (fixture: RunFixture) =>
  readFileSync(join(fixture.commonDir, 'gg', 'runs', runFixture.lastRun(fixture)!, 'run.log'), 'utf8');

test("the terminal and run.log hold a Run's every Visit and Action, and at each call the Visit it is in", async (t) => {
  const fixture = runFixture.fixture(t);
  const atCall: (string | undefined)[] = [];
  const { run: call } = fixture.harness;
  fixture.harness.run = (...given) => {
    atCall.push(fixture.logs.at(-1));
    return call(...given);
  };

  await run.runTarget(fixture.options);

  const logs = afterStart(fixture.logs);
  const redCall = 'no cost reported (100 in, 0 cached, 20 out), fake model-x; spent $0.00 + 1 without a cost';
  const greenCall = 'no cost reported (200 in, 0 cached, 40 out), fake model-x; spent $0.00 + 2 without a cost';
  assert.deepEqual(logs.slice(0, -1), [
    '[o/r] #15 red visit 1 started; spent $0.00',
    `[o/r] #15 red visit 1: red ok, 0s, ${redCall}`,
    '[o/r] #15 red visit 1: red-check ok, 0s',
    '[o/r] #15 red visit 1: commit ok, 0s',
    '[o/r] #15 green visit 1 started; spent $0.00 + 1 without a cost',
    `[o/r] #15 green visit 1: green ok, 0s, ${greenCall}`,
    '[o/r] #15 green visit 1: test ok, 0s',
    '[o/r] #15 green visit 1: commit ok, 0s',
    '[o/r] #15 green visit 1: push ok, 0s',
    '[o/r] #15 green visit 1: pr ok, 0s',
    '[o/r] #15 publish visit 1 started; spent $0.00 + 2 without a cost',
    '[o/r] #15 publish visit 1: test ok, 0s',
    '[o/r] #15 publish visit 1: pr ok, 0s',
    '[o/r] #15 publish visit 1: pr-ready ok, 0s',
  ]);
  assert.match(logs.at(-1)!, /^\[o\/r\] #15 ready-for-qa: /, 'the end line stands last, as before');
  assert.deepEqual(atCall, [logs[0], logs[4]], "each call starts under its own Visit's line");
  assert.equal(
    runLogOf(fixture).replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /gm, ''),
    fixture.logs.map((line) => `${line}\n`).join(''),
    'run.log holds every line, after its timestamp',
  );
});

// Every line goes through one write, so refusing them all covers each kind (the owner, 2026-12-16: "d1a").
test('a Run whose run.log takes no more lines ends its Ticket as it would, and prints every line', async (t) => {
  const editsATest = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD, 'test/add.test.mjs': '// edited' });
  const responses = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: editsATest,
  } as golden.GoldenOptions['responses'];
  const runOnce = async (refuses: boolean) => {
    const fixture = runFixture.fixture(t, { responses });
    const { log } = fixture.options;
    fixture.options.log = (line) => {
      log(line);
      if (!refuses || fixture.logs.length > 1) return;
      // A directory in the file's place refuses every append after the Run's first.
      const runLog = join(fixture.commonDir, 'gg', 'runs', runFixture.lastRun(fixture)!, 'run.log');
      rmSync(runLog);
      mkdirSync(runLog);
    };
    const [result] = await run.runTarget(fixture.options);
    const editLeft = existsSync(join(fixture.worktree, 'test/add.test.mjs'));
    return { logs: fixture.logs.slice(1), ended: { outcome: result!.outcome, fault: result!.fault, editLeft } };
  };

  const kept = await runOnce(false);
  const refused = await runOnce(true);

  assert.ok(kept.logs.length > 0, 'the Run prints lines, so the first one set up the refusal');
  assert.deepEqual(refused.ended, kept.ended, 'the Ticket ends the same');
  assert.deepEqual(
    kept.ended,
    { outcome: 'needs-human', fault: undefined, editLeft: false },
    'its violation rolled back',
  );
  const isWarning = (line: string) => line.startsWith('[o/r] warning: run.log does not hold the next line: E');
  assert.deepEqual(
    refused.logs.map((line) => (isWarning(line) ? 'warning' : line)),
    kept.logs.flatMap((line) => ['warning', line]),
    'the terminal has every line, each after its warning',
  );
});

// The lines of the Ticket's next Run after its start.
async function nextRun(fixture: RunFixture): Promise<string[]> {
  const before = fixture.logs.length;
  await run.runTarget(fixture.options);
  return afterStart(fixture.logs.slice(before));
}

test('a Run that finds its request unanswered prints the Visit it waits in, then the request as before', async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  const request = fixture.logs.slice(-2);
  assert.match(request[0]!, /^\[o\/r\] #15 pending: /);
  assert.match(request[1]!, /^\[o\/r\] Answer with: /);

  assert.deepEqual(await nextRun(fixture), [
    '[o/r] #15 approve visit 1 resumed; spent $0.00 + 2 without a cost',
    ...request,
  ]);
});

const commitByHand = (fixture: RunFixture) => stoppedTicket.commitByHand(fixture, 'mine\n');
const addNeedsHuman = (fixture: RunFixture) =>
  fixture.gh.humanAddsLabel(executionContext.NEEDS_HUMAN_LABEL, approvalFlow.OWNER);

// Each Run that ends a Ticket without entering a Visit, after one that entered one: what came between them, and how the
// Ticket ends. A cut-off call is recorded all the same (#504), and is as quiet (the owner, 2026-12-16: "quiet only when
// no Visit").
const QUIET: {
  kind: string;
  left: (t: TestContext) => Promise<RunFixture>;
  end: RegExp;
  cutOffs: number;
}[] = [
  {
    kind: 'a hold over a commit by hand',
    left: async (t) => {
      const fixture = await stoppedTicket.waitingForApproval(t);
      commitByHand(fixture);
      return fixture;
    },
    end: /^\[o\/r\] #15 needs-human: /,
    cutOffs: 0,
  },
  {
    kind: "an abandonment by a person's label",
    left: async (t) => {
      const fixture = await stoppedTicket.waitingForApproval(t);
      addNeedsHuman(fixture);
      return fixture;
    },
    end: /^\[o\/r\] #15 abandoned: /,
    cutOffs: 0,
  },
  {
    kind: 'a hold over a cut-off call whose processes may run on',
    left: (t) => cutOff(t, 'unsaved'),
    end: /^\[o\/r\] #15 needs-human: /,
    cutOffs: 1,
  },
  {
    kind: "an abandonment by a person's label after a cut-off call",
    left: async (t) => {
      const fixture = await cutOff(t, 'job');
      addNeedsHuman(fixture);
      return fixture;
    },
    end: /^\[o\/r\] #15 abandoned: /,
    cutOffs: 1,
  },
];

test('a Run that ends a Ticket without entering a Visit prints its start and its end line alone', async (t) => {
  for (const { kind, left, end, cutOffs } of QUIET) {
    const fixture = await left(t);
    assert.ok(progressOf(fixture.logs).length > 0, `${kind}: the Run before it entered a Visit and said so`);

    const lines = await nextRun(fixture);
    assert.equal(flowActions(fixture).filter(({ outcome }) => outcome === 'interrupted').length, cutOffs, kind);
    assert.equal(lines.length, 1, `${kind}: ${JSON.stringify(lines)}`);
    assert.match(lines[0]!, end, kind);
  }
});

test('a Run that skips a Ticket an earlier Run ended prints its start and the skip alone', async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  assert.ok(progressOf(fixture.logs).length > 0, 'the first Run entered a Visit and said so');
  commitByHand(fixture);
  await run.runTarget(fixture.options);

  const lines = await nextRun(fixture);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0]!, /^\[o\/r\] #15 skipped: /);
});

// The call that faults leaves its intent open and no Usage saved, and gg work resume closes it with none.
test('the running cost counts a call that faulted as one without a cost, once, after gg work resume', async (t) => {
  const greenAgain = keys.responseKey({ vertex: 'green', visit: 2, action: 'green' });
  const fixture = await stoppedTicket.faulted(t, {
    responses: { [greenAgain]: goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD }) },
  });
  const before = fixture.logs.length;

  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });

  assert.deepEqual(
    fixture.logs.slice(before).filter((line) => / visit \d+ started; /.test(line)),
    [
      '[o/r] #15 green visit 2 started; spent $0.00 + 3 without a cost',
      '[o/r] #15 publish visit 1 started; spent $0.00 + 4 without a cost',
    ],
  );
});
