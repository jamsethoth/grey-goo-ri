import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as effectErrors from '../../lib/effect-errors.ts';
import * as sideEffect from '../../lib/effects/side-effect.ts';
import * as eventRead from '../../lib/event-read.ts';
import * as events from '../../lib/events.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as labels from '../../lib/labels.ts';
import * as locks from '../../lib/locks.ts';
import * as marker from '../../lib/marker.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import type * as visit from '../../lib/visit.ts';
import * as work from '../../lib/work.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as corruptResumes from '../support/corrupt-resumes.ts';
import * as endLines from '../support/end-lines.ts';
import * as support from '../support/execution-context.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as remoteFailures from '../support/remote-failures.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';

const ticketEnds = (commonDir: string, execution: string) =>
  eventRead.executionEvents(commonDir, execution).filter((event) => event.type === 'ticket_end');

const PUSH_EVENT = {
  flow: 'default',
  configHash: 'abc123',
  launchProfile: null,
  confinement: null,
  ticket: support.TICKET,
  owner: { kind: 'ticket', number: support.TICKET },
  run: 'run-1',
  execution: 'e1',
  vertex: 'green',
  visit: 1,
  procedure: 'implement',
  action: 'push',
  recovery: 0,
  attempt: 1,
  durationMs: 0,
  outcome: 'run-stop',
  direction: 'stop',
  signals: {},
  rule: { table: 'fixed', row: 'run-stop' },
  agent: false,
} satisfies events.EventInput<'action'>;

// An Event as the State Database gives it back: its header, then its body.
const saved = <Body extends object>(body: Body) => ({ schemaVersion: 5 as const, time: 't', ...body });

test("an Execution's run stop is its first Action Event whose class reaches the run", () => {
  const event = (action: string, failureClass: string | null) =>
    saved(events.actionEvent({ ...PUSH_EVENT, action, failureClass }));
  const harnessAuth = event('red', 'auth');
  const remoteAuth = event('push', 'auth');
  const permission = event('push', 'permission');
  const ticketEnd = saved(
    events.lifecycleEvent('ticket_end', {
      run: 'run-1',
      execution: 'e1',
      ticket: 7,
      owner: { kind: 'ticket', number: 7 },
    }),
  );
  assert.equal(
    terminalReport.runStopEvent([event('red-check', null), harnessAuth, remoteAuth]),
    harnessAuth,
    'a Harness auth',
  );
  assert.equal(terminalReport.runStopEvent([permission, remoteAuth, ticketEnd]), remoteAuth, 'a remote auth');
  assert.equal(terminalReport.runStopEvent([permission]), null, 'a permission failure faults only its Ticket');
  assert.equal(terminalReport.runStopEvent([]), null, 'none');
});

test('a declared stop holds every field, the flags false and the rest null', () => {
  assert.deepEqual(terminalReport.declaredStop({ outcome: 'fault', error: 'boom' }), {
    outcome: 'fault',
    response: null,
    actionRef: null,
    held: false,
    abandoned: false,
    inProgress: false,
    fresh: false,
    stopped: false,
    commentTemplate: null,
    advice: null,
    detail: null,
    error: 'boom',
    failureClass: null,
    interrupted: null,
  });
});

test("an Execution's run stop is read from its Action Events in the State Database", async (t) => {
  const { context, executionRecord, logs } = await support.executionContext(t);
  assert.equal(terminalReport.runStopOf(executionRecord, context.log, context.database), null);
  context.events('action', { ...PUSH_EVENT, execution: executionRecord.execution, failureClass: 'auth' });
  assert.deepEqual(terminalReport.runStopOf(executionRecord, context.log, context.database), { failureClass: 'auth' });
  assert.deepEqual(logs, []);
});

// The ticket_end rows, counted by their type column, so the refused row is not read.
const ticketEndRows = (commonDir: string) =>
  Number(stateDatabase.open(commonDir).prepare("SELECT count(*) AS n FROM events WHERE type = 'ticket_end'").get()?.n);

const NOT_JSON_REASON = 'Unexpected end of JSON input';

// A row of the Execution in the events table that no Event declaration accepts, and its id.
const plantCorrupt = (commonDir: string, execution: string) =>
  stateDatabase
    .open(commonDir)
    .prepare("INSERT INTO events (ts, type, run, execution, ticket, json) VALUES ('t', 'action', 'run-1', ?, ?, ?)")
    .run(execution, support.TICKET, '{"type":"action","failureClass":').lastInsertRowid;
// The planted row goes as the case ends, so the golden fixture's end-of-case check refuses any other corrupt row.
const removePlanted = (commonDir: string, planted: number | bigint) =>
  stateDatabase.open(commonDir).prepare('DELETE FROM events WHERE id = ?').run(planted);

test('a refused row of the Execution is skipped and logged by name; the others give the run stop', async (t) => {
  const { context, executionRecord, logs, commonDir } = await support.executionContext(t);
  plantCorrupt(commonDir, executionRecord.execution);
  context.events('action', { ...PUSH_EVENT, execution: executionRecord.execution, failureClass: 'auth' });
  let runStop: ReturnType<typeof terminalReport.runStopOf> = null;
  assert.doesNotThrow(() => {
    runStop = terminalReport.runStopOf(executionRecord, context.log, context.database);
  });
  assert.deepEqual(runStop, { failureClass: 'auth' });
  assert.equal(logs.length, 1, logs.join('\n'));
  assert.match(
    logs[0],
    new RegExp(`^#${support.TICKET} run stop: skipped corrupt event 1 \\(action\\): its JSON does not parse: .+`),
  );
});

// The read checks no Action Event's rule, so the run stop reads none (#611 review F9).
test('a run-reach Action Event whose rule is corrupt gives the run stop by its Outcome', async (t) => {
  const { context, executionRecord, logs, commonDir } = await support.executionContext(t);
  context.events('action', { ...PUSH_EVENT, execution: executionRecord.execution, failureClass: 'auth' });
  stateDatabase.open(commonDir).prepare("UPDATE events SET json = json_set(json, '$.rule', json('null'))").run();
  let runStop: ReturnType<typeof terminalReport.runStopOf> = null;
  assert.doesNotThrow(() => {
    runStop = terminalReport.runStopOf(executionRecord, context.log, context.database);
  });
  assert.deepEqual(runStop, { failureClass: 'auth' });
  assert.deepEqual(logs, []);
});

test('a Terminal lands once beside a refused row of its Execution, and the log names the row', async (t) => {
  const fixture = await golden.fixture(t);
  const planted = plantCorrupt(fixture.commonDir, fixture.executionRecord.execution);
  const result = await interpreter.runExecution(fixture.options).catch((err: unknown) => ({ rejected: String(err) }));

  assert.deepEqual(result, { outcome: 'ready-for-qa' });
  assert.equal(executionReads.loadTicket(fixture).state, 'ready-for-qa');
  assert.equal(ticketEndRows(fixture.commonDir), 1);
  assert.deepEqual([...fixture.gh.labels], ['gg:state:ready-for-qa']);
  assert.deepEqual(
    fixture.logs.filter((line) => line.includes('corrupt event')),
    [
      `#${golden.TICKET} run stop: skipped corrupt event ${planted} (action): its JSON does not parse: ` +
        NOT_JSON_REASON,
    ],
  );
  removePlanted(fixture.commonDir, planted);
});

test('a run stop beside a refused row of its Execution is still reported', async (t) => {
  const fixture = await golden.fixture(t);
  const planted = plantCorrupt(fixture.commonDir, fixture.executionRecord.execution);
  remoteFailures.pushThrough(fixture, () =>
    Promise.reject(remoteFailures.refusedPush("fatal: Authentication failed for 'https://github.com/o/r.git/'\n")),
  );
  const runState = sideEffect.createRunState();
  const result = await interpreter
    .runExecution({ ...fixture.options, runState })
    .catch((err: unknown) => ({ rejected: String(err) }));

  assert.deepEqual(result, { outcome: 'needs-human', runStop: { failureClass: 'auth' } });
  assert.equal(executionReads.loadTicket(fixture).state, 'needs-human');
  assert.equal(ticketEndRows(fixture.commonDir), 1);
  removePlanted(fixture.commonDir, planted);
});

test("a Terminal's Actions are named for its report: end, fault, hold or abandon", async (t) => {
  const { context } = await support.executionContext(t);
  assert.deepEqual(terminalReport.terminalActionIdentity(context, 'ready-for-qa', null)('comment'), {
    vertex: 'ready-for-qa',
    visit: 1,
    procedure: null,
    action: 'end-comment',
    recovery: 0,
  });
  assert.equal(
    terminalReport.terminalActionIdentity(context, 'needs-human', { error: 'boom', held: true })('label').action,
    'fault-label',
  );
  assert.equal(
    terminalReport.terminalActionIdentity(context, 'needs-human', { held: true })('label').action,
    'hold-label',
  );
  assert.deepEqual(terminalReport.terminalActionIdentity(context, 'abandoned', { abandoned: true })('label'), {
    vertex: 'needs-human',
    visit: 1,
    procedure: null,
    action: 'abandon-label',
    recovery: 0,
  });
});

test('a fault report whose comment cannot be rendered fails, rather than landing without its comment', async (t) => {
  const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
  executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It faulted.' };
  // The stopped Visit's snapshot pins no stopped.md, so its comment cannot render.
  executionRecord.configurationSnapshot = { files: {} } as unknown as visit.ConfigurationSnapshot;
  const stop = {
    outcome: 'fault',
    error: 'boom',
    stopped: true,
    response: { claim: 'blocked' },
    commentTemplate: 'stopped.md',
    actionRef: { vertex: 'green', visit: 1, action: 'green', recovery: 0 },
  };
  await assert.rejects(terminalReport.report(context, 'needs-human', stop), /no source names file "stopped\.md"/);
  assert.deepEqual(fakeGh.comments, []);
  assert.equal(executionRecord.state, 'active', 'the fault has not landed');
  assert.deepEqual(ticketEnds(commonDir, executionRecord.execution), []);
});

test('a Terminal posts its reason, sets its end label and lands that state with ticket_end', async (t) => {
  const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
  executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: 'replan', rule: null, text: 'Replan it.' };
  const result = await terminalReport.report(context, 'needs-replan', { outcome: 'replan' });
  assert.deepEqual(result, { outcome: 'needs-replan' });
  assert.equal(executionRecord.state, 'needs-replan');
  assert.ok(fakeGh.comments[0].body.startsWith('### gg: needs-replan\n\n**Terminal Reason:** Replan it.'));
  assert.deepEqual([...fakeGh.labels], ['gg:state:needs-replan']);
  assert.deepEqual(
    ticketEnds(commonDir, executionRecord.execution).map((event) => event.outcome),
    ['needs-replan'],
  );
});

// A person's gg work resume as the next stop finds it: its Event, and the issue labelled in progress again.
function resumed({ context, executionRecord, fakeGh }: Awaited<ReturnType<typeof support.executionContext>>) {
  const { execution, ticket, owner } = executionRecord;
  context.events('ticket_resumed', {
    run: 'run-2',
    execution,
    ticket,
    owner,
    human: 'octo-human',
    vertex: 'green',
    head: 'person-sha',
    superseded: [],
  });
  Object.assign(executionRecord, { state: 'active', terminalStop: null });
  fakeGh.labels.clear();
  fakeGh.labels.add(support.IN_PROGRESS_LABEL);
}

// Each Action a report may make, as docs/interfaces/events.md lists them: resolve is gg work done's, the rest a stop's.
const REPORT_ACTIONS = /^```text list:report-actions\n([\s\S]*?)^```$/m
  .exec(readFileSync(new URL('../../docs/interfaces/events.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'))![1]!
  .split('\n')
  .filter(Boolean);
const STOP_ACTIONS = REPORT_ACTIONS.filter((id) => !id.startsWith('resolve-'));
const DONE_ACTIONS = REPORT_ACTIONS.filter((id) => id.startsWith('resolve-'));

// A stop at each end state, and one of each report that is not an end's, with the State Label it leaves on the issue.
const STOPS: { name: string; stop: terminalReport.StopDeclaration; stateLabels: string[] }[] = [
  ...labels.END_STATES.map((end) => ({ name: end, stop: { outcome: end }, stateLabels: [`gg:state:${end}`] })),
  {
    name: 'needs-human',
    stop: { outcome: 'needs-human', held: true },
    stateLabels: [support.NEEDS_HUMAN_LABEL],
  },
  { name: 'needs-human', stop: { outcome: 'fault', error: 'boom' }, stateLabels: [support.NEEDS_HUMAN_LABEL] },
  { name: 'abandoned', stop: { outcome: 'abandoned', abandoned: true, inProgress: true }, stateLabels: [] },
];

test('a second stop of every kind makes each of its reporting Actions again, as stop 2 (#642)', async (t) => {
  const seen = new Set<string>();
  for (const { name, stop, stateLabels } of STOPS) {
    const kind = `${name} ${JSON.stringify(stop)}`;
    const given = await support.executionContext(t);
    const { context, executionRecord, fakeGh } = given;
    executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It stopped.' };
    // needs-replan's Epic, and what ready-for-qa's line counts read.
    executionRecord.epic = 3;
    executionRecord.configurationSnapshot = { files: {}, testPaths: [] } as unknown as visit.ConfigurationSnapshot;
    Object.assign(context, {
      base: 'main',
      git: { ...context.git, remoteSha: async () => 'abc', diffStats: async () => [] },
    });
    fakeGh.labels.add(support.IN_PROGRESS_LABEL);
    await terminalReport.report(context, name, stop);
    const first = support.actionEvents(executionRecord).map(({ action }) => action);
    resumed(given);
    await terminalReport.report(context, name, stop);

    assert.ok(first.length, `${kind}: the first stop is reported`);
    assert.deepEqual(
      support.actionEvents(executionRecord).map(({ action, visit: number }) => `${number}:${action}`),
      [...first.map((action) => `1:${action}`), ...first.map((action) => `2:${action}`)],
      kind,
    );
    assert.deepEqual([...fakeGh.labels], stateLabels, `${kind}: its State Label alone`);
    const markers = fakeGh.comments.map(({ body }) => JSON.stringify(marker.parseMarker(body)));
    const commented = first.filter((action) => action.endsWith('comment')).length;
    assert.equal(new Set(markers).size, commented * 2, `${kind}: a comment of its own for each stop`);
    for (const action of first) seen.add(action);
  }
  assert.deepEqual([...seen].sort(), [...STOP_ACTIONS].sort(), 'the stops above make every reporting Action');
});

test('gg work done after a resume makes each of its reporting Actions again, as number 2 (#642)', async (t) => {
  const given = await support.executionContext(t);
  const { context, executionRecord, fakeGh: github } = given;
  const reason = { decidedBy: { human: 'octo-human' }, outcome: null, rule: null, text: 'It is done.' };
  const resolved = { human: 'octo-human', reason, close: true };
  await terminalReport.resolve(context, resolved);
  resumed(given);
  await terminalReport.resolve(context, resolved);
  assert.deepEqual(
    support.actionEvents(executionRecord).map(({ action, visit: number }) => `${number}:${action}`),
    [...DONE_ACTIONS.map((action) => `1:${action}`), ...DONE_ACTIONS.map((action) => `2:${action}`)],
  );
  assert.deepEqual([...github.labels], ['gg:state:done'], 'done alone');
});

// The two retries a remote Action has are saved under its identity, so stops that shared one would share them.
test('a second stop has its own two retries after a first that spent both (#642)', async (t) => {
  const given = await support.executionContext(t);
  const { context, executionRecord, fakeGh } = given;
  executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It is held.' };
  const hold = { outcome: 'needs-human', held: true };
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  await terminalReport.report(context, 'needs-human', hold);
  assert.equal(fakeGh.comments.length, 1, 'the first stop is posted on its last retry');
  resumed(given);
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  fakeGh.fail({ matches: support.commentPost, status: 502 });
  await terminalReport.report(context, 'needs-human', hold);
  assert.equal(fakeGh.comments.length, 2, 'and so is the second');
});

// Each stop needs a number no other has, so a resume counts though gg cannot read its Event, and the stop is shown: to
// refuse the read would leave it unreported.
test('a resume whose Event gg cannot read still gives the next stop its own number (#642)', async (t) => {
  for (const [name, change] of Object.entries(corruptResumes.ROW_CORRUPTIONS)) {
    const given = await support.executionContext(t);
    const { context, commonDir } = given;
    resumed(given);
    stateDatabase.open(commonDir).prepare(`UPDATE events SET ${change} WHERE type = 'ticket_resumed'`).run();
    resumed(given);
    const { visit: number } = terminalReport.terminalActionIdentity(context, 'needs-human', null)('comment');
    assert.equal(number, 3, `${name}, on the first of two resumes`);
  }
});

test("a resume of another Execution does not count toward this one's stops (#642)", async (t) => {
  const given = await support.executionContext(t);
  const { context, executionRecord } = given;
  resumed(given);
  context.events('ticket_resumed', {
    run: 'run-3',
    execution: 'another-execution',
    ticket: executionRecord.ticket,
    owner: executionRecord.owner,
    human: 'octo-human',
    vertex: 'green',
    head: 'person-sha',
    superseded: [],
  });
  assert.equal(terminalReport.terminalActionIdentity(context, 'needs-human', null)('comment').visit, 2);
});

// What GitHub and the Execution Record show of the Ticket: the State and Await Labels on its issue, and each stop's
// comment by its Action Marker's end state, stop number and Action id.
const shown = (fixture: runFixture.RunFixture) => ({
  state: executionReads.loadTicket(fixture).state,
  labels: [...fixture.gh.labels].sort(),
  stops: fixture
    .comments()
    .map((body) => marker.parseMarker(body)!)
    .filter(({ action }) => /^(end|hold|fault|resolve)-comment$/.test(action))
    .map(({ vertex, visit: number, action }) => `${vertex}:${number}:${action}`),
});
const resumeAt = (fixture: runFixture.RunFixture, vertex: string) =>
  run.runTarget({ ...fixture.options, resume: { vertex } });
const workDone = (fixture: runFixture.RunFixture) =>
  work.done({
    ticket: runFixture.TICKET,
    commonDir: fixture.commonDir,
    cwd: fixture.mainRoot,
    labelPrefix: 'gg',
    deps: { ...fixture.options.deps, locks },
    close: true,
    log: () => {},
  });

test('a waiting Ticket held, resumed and held again shows both holds and no Await Label (#642)', async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  stoppedTicket.commitByHand(fixture, 'first\n');
  await run.runTarget(fixture.options);
  await resumeAt(fixture, 'approve');
  assert.ok(fixture.gh.labels.has(approvalFlow.AWAIT_LABEL), 'the resumed Ticket waits again');
  stoppedTicket.commitByHand(fixture, 'second\n');
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), {
    state: 'held',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:hold-comment', 'needs-human:2:hold-comment'],
  });
});

test('a Ticket a failed Check stops, resumed and stopped again, shows both stops (#642)', async (t) => {
  const { fixture } = await stoppedTicket.stoppedAtPublish(t, () => {});
  await resumeAt(fixture, 'publish');
  assert.deepEqual(shown(fixture), {
    state: 'needs-human',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:end-comment', 'needs-human:2:end-comment'],
  });
});

test('a Ticket a blocked Agent stops, resumed and blocked again, shows both stops (#642)', async (t) => {
  const blocked = {
    files: {},
    response: { ...golden.greenResponse, claim: 'blocked', diagnosis: 'The test is wrong.' },
  };
  const fixture = runFixture.fixture(t, {
    responses: {
      ...golden.firstVisitResponses,
      [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: blocked,
      [keys.responseKey({ vertex: 'green', visit: 2, action: 'green' })]: blocked,
    },
  });
  await run.runTarget(fixture.options);
  await resumeAt(fixture, 'green');
  assert.deepEqual(shown(fixture), {
    state: 'needs-human',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:end-comment', 'needs-human:2:end-comment'],
  });
});

test('a Ticket whose fetch of main fails three times, resumed and failed again, shows both stops (#642)', async (t) => {
  const fixture = runFixture.fixture(t);
  remoteFailures.failBaseFetch(fixture, 6);
  await run.runTarget(fixture.options);
  await resumeAt(fixture, 'publish');
  assert.deepEqual(shown(fixture), {
    state: 'fault',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:fault-comment', 'needs-human:2:fault-comment'],
  });
});

test('a ready-for-qa labelled, stopped by a failed fetch and resumed ends with its label alone (#642)', async (t) => {
  const fixture = runFixture.fixture(t);
  // gg exits once the label is on the issue, before the end is saved.
  const mended = caseDatabase.onSave(t, (next) => {
    if ('state' in next && next.state === 'ready-for-qa') throw new effectErrors.CrashError('gg exits here');
  });
  await run.runTarget(fixture.options);
  mended();
  assert.deepEqual([...fixture.gh.labels], ['gg:state:ready-for-qa'], 'the first Run labels it');
  remoteFailures.failBaseFetch(fixture, 3);
  await run.runTarget(fixture.options);
  assert.deepEqual([...fixture.gh.labels], ['gg:state:needs-human'], 'the failed fetch stops it');
  await resumeAt(fixture, 'publish');
  assert.deepEqual(shown(fixture), {
    state: 'ready-for-qa',
    labels: ['gg:state:ready-for-qa'],
    stops: ['ready-for-qa:1:end-comment', 'needs-human:1:fault-comment', 'ready-for-qa:2:end-comment'],
  });
});

// A person's label overrides the record, and gg posts nothing: it only takes its own labels down, for each abandonment.
test('a waiting Ticket a person abandons, resumes and abandons again keeps only their label (#642)', async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  fixture.gh.humanAddsLabel('gg:state:needs-human', approvalFlow.OWNER);
  await run.runTarget(fixture.options);
  await resumeAt(fixture, 'approve');
  fixture.gh.humanAddsLabel('gg:state:needs-human', approvalFlow.OWNER);
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), { state: 'abandoned', labels: ['gg:state:needs-human'], stops: [] });
});

// Here the abandonment ends a Run in progress, and gg:state:in-progress is the only label it has to take down.
test('a Ticket a person abandons while gg waits to fetch main, twice, keeps only their label (#642)', async (t) => {
  const fixture = runFixture.fixture(t);
  const { sleep } = fixture.clock;
  fixture.clock.sleep = async (ms) => {
    fixture.gh.humanAddsLabel('gg:state:needs-human', approvalFlow.OWNER);
    await sleep(ms);
  };
  const abandoned = { state: 'abandoned', labels: ['gg:state:needs-human'], stops: [] };
  remoteFailures.failBaseFetch(fixture, 1);
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), abandoned, 'the first abandonment');
  remoteFailures.failBaseFetch(fixture, 1);
  await resumeAt(fixture, 'publish');
  assert.deepEqual(shown(fixture), abandoned, 'the second');
});

// gg exits in a Ticket's report, once the cursor is saved at the report's first Action and before that Action's intent.
const exitInReport = (t: TestContext, report: 'needs-human' | 'done') =>
  caseDatabase.failSaves(
    t,
    (saved) => !!saved && 'execution' in saved && saved.state === 'active' && saved.cursor.vertex === report,
  );

test("a resumed Ticket's cut-off fault is shown by the next Run, though a person commits first (#642)", async (t) => {
  const fixture = runFixture.fixture(t);
  remoteFailures.failBaseFetch(fixture, 6);
  await run.runTarget(fixture.options);
  const restarted = exitInReport(t, 'needs-human');
  await resumeAt(fixture, 'publish');
  restarted();
  const cutOff = executionReads.loadTicket(fixture);
  assert.equal(cutOff.state, 'active', 'the second fault has not landed');
  assert.match(cutOff.terminalStop?.error ?? '', /git fetch/, 'and is saved');
  stoppedTicket.commitByHand(fixture, 'after the fault\n');
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), {
    state: 'fault',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:fault-comment', 'needs-human:2:fault-comment'],
  });
});

// Whether the comment landed before gg exited is not known until it is looked for: a fault landed first could lose it.
test("a resumed Ticket's cut-off fault stays pending while its comment cannot be looked for (#642)", async (t) => {
  const fixture = runFixture.fixture(t);
  remoteFailures.failBaseFetch(fixture, 6);
  await run.runTarget(fixture.options);
  const comment = async () => {
    throw new effectErrors.CrashError('gg exits here');
  };
  const { deps } = fixture.options;
  const cutOff = { ...deps, gh: { ...deps.gh, comment } };
  await run.runTarget({ ...fixture.options, deps: cutOff, resume: { vertex: 'publish' } });
  fixture.gh.fail({ matches: (args) => fakeGh.isCommentRead(args), status: 404 });
  await run.runTarget(fixture.options);
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), {
    state: 'fault',
    labels: ['gg:state:needs-human'],
    stops: ['needs-human:1:fault-comment', 'needs-human:2:fault-comment'],
  });
});

test("a resumed Ticket's cut-off gg work done is not replaced by a hold (#642)", async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  stoppedTicket.commitByHand(fixture, 'by hand\n');
  await run.runTarget(fixture.options);
  await resumeAt(fixture, 'approve');
  // The person merged the Ticket's PR by hand.
  fixture.gh.prs.get(runFixture.BRANCH)!.state = 'MERGED';
  const restarted = exitInReport(t, 'done');
  await assert.rejects(workDone(fixture), record.RecordSaveError);
  restarted();
  await run.runTarget(fixture.options);
  assert.deepEqual(shown(fixture), {
    state: 'active',
    labels: [approvalFlow.AWAIT_LABEL, support.IN_PROGRESS_LABEL],
    stops: ['needs-human:1:hold-comment'],
  });
  const { terminalReason } = executionReads.loadTicket(fixture);
  assert.deepEqual(terminalReason?.decidedBy, { human: fakeGh.HUMAN_LOGIN }, 'the person still decided it');
});

// gg work done fails at its close, its comment posted and its label set.
async function doneFailsAtClose(fixture: runFixture.RunFixture) {
  fixture.gh.fail({ matches: (args) => args[0] === 'issue' && args[1] === 'close', status: 404 });
  await assert.rejects(workDone(fixture), /404/);
}

test('a gg work done that failed, a resume that stops again, then gg work done shows the second (#642)', async (t) => {
  const { fixture } = await stoppedTicket.stoppedAtPublish(t, () => {});
  fixture.gh.prs.get(runFixture.BRANCH)!.state = 'CLOSED';
  await doneFailsAtClose(fixture);
  await resumeAt(fixture, 'publish');
  await workDone(fixture);
  assert.deepEqual(shown(fixture), {
    state: 'done',
    labels: ['gg:state:done'],
    stops: [
      'needs-human:1:end-comment',
      'done:1:resolve-comment',
      'needs-human:2:end-comment',
      'done:2:resolve-comment',
    ],
  });
});

test('a gg work done that failed, a resume that waits again, then gg work done shows the second (#642)', async (t) => {
  const fixture = await stoppedTicket.waitingForApproval(t);
  stoppedTicket.commitByHand(fixture, 'by hand\n');
  await run.runTarget(fixture.options);
  fixture.gh.prs.get(runFixture.BRANCH)!.state = 'CLOSED';
  await doneFailsAtClose(fixture);
  await resumeAt(fixture, 'approve');
  assert.ok(fixture.gh.labels.has(approvalFlow.AWAIT_LABEL), 'the resumed Ticket waits again');
  await workDone(fixture);
  assert.deepEqual(shown(fixture), {
    state: 'done',
    labels: ['gg:state:done'],
    stops: ['needs-human:1:hold-comment', 'done:1:resolve-comment', 'done:2:resolve-comment'],
  });
});

// Only a resume begins a new number: gg work done run again without one finishes the report it left.
test('a second gg work done that failed too is finished by the next, its comment posted once (#642)', async (t) => {
  const { fixture } = await stoppedTicket.stoppedAtPublish(t, () => {});
  fixture.gh.prs.get(runFixture.BRANCH)!.state = 'CLOSED';
  await doneFailsAtClose(fixture);
  await resumeAt(fixture, 'publish');
  await doneFailsAtClose(fixture);
  await workDone(fixture);
  assert.deepEqual(shown(fixture), {
    state: 'done',
    labels: ['gg:state:done'],
    stops: [
      'needs-human:1:end-comment',
      'done:1:resolve-comment',
      'needs-human:2:end-comment',
      'done:2:resolve-comment',
    ],
  });
});

// What an Agent left in the worktree at a stop, as git reads it: a file git does not track, as Red's probe on #659 was,
// and a tracked file it changed and did not commit. The other verbs are those a stop at another end reads.
const LEFT_UNTRACKED = 'probe-675.cjs';
const LEFT_CHANGED = 'lib/left-changed.mjs';
const leftoverGit = {
  remoteSha: async () => 'abc',
  diffStats: async () => [],
  headSha: async () => 'head-sha',
  statusPaths: async () => ({ untracked: [LEFT_UNTRACKED], changed: [LEFT_CHANGED] }),
};

// A stop token's own comment, which replaces its end's (U6), and the stopped Visit it reads.
const STOP_TEMPLATE = '### gg: {{outcome}}\n\n{{response.diagnosis}}\n\n{{marker}}\n';
const asStopToken = (stop: terminalReport.StopDeclaration): terminalReport.StopDeclaration => ({
  ...stop,
  stopped: true,
  response: { claim: 'blocked', diagnosis: 'The test is wrong.' },
  commentTemplate: 'blocked.md',
  actionRef: { vertex: 'green', visit: 1, action: 'green', recovery: 0 },
});

// Every stop at needs-human that posts a comment: each report STOPS makes there, in gg's comment and in a stop token's.
const NEEDS_HUMAN_STOPS = STOPS.filter(({ name, stop }) => name === labels.NEEDS_HUMAN && !stop.abandoned).flatMap(
  ({ stop }) => [
    { kind: JSON.stringify(stop), stop },
    { kind: `${JSON.stringify(stop)} as a stop token`, stop: asStopToken(stop) },
  ],
);

test('every stop at needs-human names in its comment each file left untracked or changed (#675)', async (t) => {
  const commented = new Set<string>();
  for (const { kind, stop } of NEEDS_HUMAN_STOPS) {
    const { context, executionRecord, fakeGh } = await support.executionContext(t);
    executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It stopped.' };
    executionRecord.configurationSnapshot = {
      files: { 'blocked.md': { bytes: STOP_TEMPLATE, hash: 'template-hash' } },
      inputs: {},
      testPaths: [],
    } as unknown as visit.ConfigurationSnapshot;
    Object.assign(context, { base: 'main', git: { ...leftoverGit, commonDir: async () => executionRecord.commonDir } });
    await terminalReport.report(context, labels.NEEDS_HUMAN, stop);
    const [posted] = fakeGh.comments;
    assert.ok(posted, `${kind}: its comment is posted`);
    for (const path of [LEFT_UNTRACKED, LEFT_CHANGED])
      assert.ok(posted.body.includes(path), `${kind}: its comment names ${path}:\n${posted.body}`);
    commented.add(marker.parseMarker(posted.body)!.action);
  }
  assert.deepEqual(
    [...commented].sort(),
    STOP_ACTIONS.filter((action) => action.endsWith('-comment') && !action.includes('epic')).sort(),
    'the stops above post every comment a stop at needs-human posts',
  );
});

test('a stop at any other end names no file left in the worktree (#675)', async (t) => {
  const others = STOPS.filter(({ name }) => name !== labels.NEEDS_HUMAN);
  const commented = new Set<string>();
  for (const { name, stop } of others) {
    const { context, executionRecord, fakeGh } = await support.executionContext(t);
    executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It ended.' };
    executionRecord.configurationSnapshot = {
      files: {},
      inputs: {},
      testPaths: [],
    } as unknown as visit.ConfigurationSnapshot;
    Object.assign(context, { base: 'main', git: { ...leftoverGit, commonDir: async () => executionRecord.commonDir } });
    await terminalReport.report(context, name, stop);
    for (const posted of fakeGh.comments) {
      commented.add(name);
      for (const path of [LEFT_UNTRACKED, LEFT_CHANGED])
        assert.ok(!posted.body.includes(path), `${name}: its comment names ${path}:\n${posted.body}`);
    }
  }
  assert.ok(commented.size > 0, 'a stop at another end posts a comment');
});

// CommonMark ends a code span at a backtick run as long as its fence, and git allows a backtick in a path.
test('a path holding backticks is named in one code span (#675)', async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It stopped.' };
  executionRecord.configurationSnapshot = {
    files: {},
    inputs: {},
    testPaths: [],
  } as unknown as visit.ConfigurationSnapshot;
  const git = {
    ...leftoverGit,
    statusPaths: async () => ({ untracked: ['has`tick.txt'], changed: ['two``ticks`.txt'] }),
    commonDir: async () => executionRecord.commonDir,
  };
  Object.assign(context, { base: 'main', git });
  await terminalReport.report(context, labels.NEEDS_HUMAN, { outcome: 'needs-human', held: true });
  const lines = fakeGh.comments[0]!.body.split('\n');
  assert.ok(lines.includes('- `` has`tick.txt ``, untracked'), lines.join('\n'));
  assert.ok(lines.includes('- ``` two``ticks`.txt ```, changed and not committed'), lines.join('\n'));
});

test("a blocked Agent's leftover files are named in its stop's comment and left in place (#675)", async (t) => {
  const probe = "console.log('probe');\n";
  // A tracked file that is not a test, since a changed test breaks an Integrity Assertion and gg restores the worktree.
  const changedPackage = '{ "name": "changed-by-green" }\n';
  const fixture = runFixture.fixture(t, {
    responses: {
      ...golden.firstVisitResponses,
      [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: {
        files: { 'probe-659.cjs': probe, 'package.json': changedPackage },
        response: { ...golden.greenResponse, claim: 'blocked', diagnosis: 'The test is wrong.' },
      },
    },
  });
  await run.runTarget(fixture.options);
  assert.equal(executionReads.loadTicket(fixture).state, 'needs-human');
  const stop = fixture.comments().find((body) => marker.parseMarker(body)?.action === 'end-comment');
  assert.ok(stop, 'the stop posts its comment');
  for (const path of ['probe-659.cjs', 'package.json'])
    assert.ok(stop.includes(path), `the stop's comment names ${path}:\n${stop}`);
  assert.equal(readFileSync(join(fixture.worktree, 'probe-659.cjs'), 'utf8'), probe, 'the untracked file stays');
  assert.equal(readFileSync(join(fixture.worktree, 'package.json'), 'utf8'), changedPackage, 'the change stays');
});

// A Terminal's end is printed where it lands, once, whatever decided it (#670).
test('every Terminal that lands prints one line naming its Ticket, end and Terminal Reason (#670)', async (t) => {
  for (const { name, stop } of STOPS) {
    const { context, executionRecord, logs } = await support.executionContext(t);
    executionRecord.terminalReason = { decidedBy: { hold: null }, outcome: null, rule: null, text: 'It stopped.' };
    executionRecord.epic = 3;
    executionRecord.configurationSnapshot = { files: {}, testPaths: [] } as unknown as visit.ConfigurationSnapshot;
    Object.assign(context, { base: 'main', git: { ...leftoverGit, commonDir: async () => executionRecord.commonDir } });
    await terminalReport.report(context, name, stop);
    assert.deepEqual(
      endLines.endLines(logs, support.TICKET),
      [`#${support.TICKET} ${name}: It stopped.`],
      `${name} ${JSON.stringify(stop)}: ${JSON.stringify(logs)}`,
    );
  }
});

test("a hold's end line carries its advice after its Terminal Reason (#670)", async (t) => {
  const { context, executionRecord, logs } = await support.executionContext(t);
  executionRecord.terminalReason = { decidedBy: { hold: 'dirty-worktree' }, outcome: null, rule: null, text: 'Held.' };
  Object.assign(context, { git: { ...leftoverGit, commonDir: async () => executionRecord.commonDir } });
  await terminalReport.report(context, labels.NEEDS_HUMAN, { outcome: 'needs-human', held: true, advice: 'Fix it.' });
  assert.deepEqual(endLines.endLines(logs, support.TICKET), [`#${support.TICKET} needs-human: Held. Fix it.`]);
});
