// The comments on a Ticket in its Agents' Briefs: taken once, at the start, and printed under the Ticket's body (#809).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as github from '../../lib/github.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import * as run from '../../lib/run.ts';
import * as addSuite from '../support/add-suite.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as firstVisit from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as runFixture from '../support/run-fixture.ts';

type RunFixture = runFixture.RunFixture;
const { HUMAN_LOGIN } = fakeGh;

// The run fixture's Ticket body, and what the owner writes on the Ticket.
const BODY = 'Add `add(a, b)`.';
const FOLLOW_UP = 'Also add a --json flag.';
const ANSWER = 'Q1a, and keep {{ticket.title}} as typed.';
const DURING = 'Written while gg runs.';
const NOTE = 'The network is back.';

const timesIn = (text: string, part: string) => text.split(part).length - 1;
const briefsOf = ({ harness }: RunFixture) => harness.calls.map(({ brief }) => brief ?? '');
const lastBrief = (fixture: RunFixture) => briefsOf(fixture).at(-1) ?? '';
// What the shipped Briefs print between the Ticket's body and their next heading.
const underBody = (brief: string) => (brief.split(BODY)[1] ?? '').split('## Repo commands')[0] ?? '';
const callKey = (vertex: string, visit = 1, action = vertex, attempt = 1) =>
  keys.responseKey({ vertex, visit, action, attempt });
const redAgain = () => ({ [callKey('red', 2)]: golden.firstVisitResponses[callKey('red')]! });
const resumed = (fixture: RunFixture, vertex: string, resumeNote?: string) =>
  run.runTarget({ ...fixture.options, resume: { vertex, ...(resumeNote && { resumeNote }) } });

// The full Flow, whose every Vertex with an Agent is visited; red's first answer is lost, so gg nudges its Session.
function fullRun(t: TestContext) {
  const red = golden.firstVisitResponses[callKey('red')]!;
  const fix = reviewFlow.fixed({ 'lib/add.mjs': goldenRun.RIGHT_ADD });
  const reviewing = (visit: number, claim: string, findings: object[] = []) => ({
    [callKey('reviewer', visit, 'review')]: reviewFlow.reviewed(reviewFlow.review(claim, findings)),
  });
  const responses = firstVisit.firstVisitWith({
    [callKey('red')]: { ...red, response: null },
    [callKey('red', 1, 'red', 2)]: red,
    ...reviewing(1, 'changes', [reviewFlow.MAJOR]),
    [callKey('implementer-fix', 1, 'fix')]: fix,
    ...reviewing(2, 'changes', [reviewFlow.MAJOR]),
    [callKey('senior-dev', 1, 'fix')]: fix,
    ...reviewing(3, 'ok'),
  });
  return runFixture.fixture(t, { responses, fullFlow: true });
}

test('at every Vertex with an Agent, each Brief that prints the body holds the comments right under it', async (t) => {
  const fixture = fullRun(t);
  fixture.gh.humanComments(FOLLOW_UP, HUMAN_LOGIN);
  fixture.gh.humanComments(ANSWER, HUMAN_LOGIN);
  await run.runTarget(fixture.options);

  const { vertices } = fixture.options.config.repository.flows.default!.ticket;
  const withAgent = Object.keys(vertices).filter((vertex) => vertices[vertex]!.use);
  const called = new Set(fixture.harness.calls.map((call) => marker.partsOf(call.marker).vertex));
  assert.deepEqual([...called].toSorted(), withAgent.toSorted(), 'every Vertex with an Agent is visited');
  const briefs = briefsOf(fixture);
  assert.ok(
    briefs.some((brief) => !brief.includes(BODY)),
    'the nudge prints no body',
  );
  for (const [index, brief] of briefs.entries()) {
    const callMarker = fixture.harness.calls[index]!.marker;
    const printed = timesIn(brief, BODY);
    for (const comment of [FOLLOW_UP, ANSWER])
      assert.equal(timesIn(brief, comment), printed, `${callMarker}: "${comment}"`);
    if (!printed) continue;
    const [line = '', after = ''] = underBody(brief).split(FOLLOW_UP);
    assert.ok(after.includes(ANSWER), `${callMarker}: under the body, oldest first`);
    // An answer to an earlier try names that try's ids (Q3 A of #809).
    assert.match(line, /\bQ1\b/, `${callMarker}: the line above the comments`);
    assert.match(line, /\bearlier\b/, `${callMarker}: the line above the comments`);
  }
});

test('the comments reach the Briefs, not a PR body that prints the body', async (t) => {
  const fixture = runFixture.fixture(t);
  const files = fixture.options.config.files.repository;
  files['templates/pr-body.md'] = golden.sourceFile('{{ticket.body}}\n\n{{marker}}\n');
  fixture.gh.humanComments(FOLLOW_UP, HUMAN_LOGIN);
  await run.runTarget(fixture.options);
  assert.equal(timesIn(lastBrief(fixture), FOLLOW_UP), 1, 'the Brief');
  const body = fixture.gh.pr()!.body ?? '';
  assert.ok(body.includes(BODY), 'the PR body prints the Ticket body');
  assert.equal(timesIn(body, FOLLOW_UP), 0, 'the PR body');
});

for (const { approverComments, expected } of [
  { approverComments: undefined, expected: ['by the owner'] },
  { approverComments: true, expected: ['by the owner', 'by a writer', 'by a reader listed in approvers'] },
]) {
  test(`gg run takes the comments approverComments ${approverComments ?? 'absent'} lets through`, async (t) => {
    const fixture = runFixture.fixture(t);
    const { repository } = fixture.options.config;
    Object.assign(repository, { approvers: ['listed-reader'] }, approverComments && { approverComments });
    for (const login of [HUMAN_LOGIN, 'a-writer']) fixture.gh.permissions.set(login, 'write');
    fixture.gh.humanComments('by the owner', HUMAN_LOGIN);
    fixture.gh.humanComments('by a writer', 'a-writer');
    fixture.gh.humanComments('by a reader listed in approvers', 'listed-reader');
    fixture.gh.humanComments('by a stranger', 'a-stranger');
    await assert.doesNotReject(run.runTarget(fixture.options), 'preflight takes the setting');
    assert.deepEqual(underBody(briefsOf(fixture)[0] ?? '').match(/^by .*$/gm) ?? [], expected);
  });
}

test('a Ticket with no comment that passes gives its Agents the body alone', async (t) => {
  const fixture = runFixture.fixture(t);
  fixture.gh.humanComments('by a stranger', 'a-stranger');
  await run.runTarget(fixture.options);
  assert.deepEqual(briefsOf(fixture).map(underBody), ['\n\n', '\n\n']);
});

// Two ways a later gg run goes on with an Execution: a person hands back one that stopped, or gg's process died in it.
for (const { ends, dies, goesOn } of [
  { ends: 'stopped and was resumed', dies: false, goesOn: (fixture: RunFixture) => resumed(fixture, 'green', NOTE) },
  { ends: 'was cut off', dies: true, goesOn: (fixture: RunFixture) => run.runTarget(fixture.options) },
]) {
  test(`an Execution that ${ends} keeps the comments it took at its start, and takes no more`, async (t) => {
    const right = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD });
    const wrong = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.WRONG_ADD });
    const responses = { [callKey('green')]: dies ? right : wrong, [callKey('green', 2)]: right };
    const fixture = runFixture.fixture(t, { responses: firstVisit.firstVisitWith(responses) });
    const { gh, options, worktree } = fixture;
    gh.humanComments(FOLLOW_UP, HUMAN_LOGIN);
    const suite = { runs: 0 };
    const onRun = () => {
      suite.runs += 1;
      if (suite.runs !== 1) return;
      gh.humanComments(DURING, HUMAN_LOGIN);
      if (dies) throw new interpreter.CrashError('gg died');
    };
    options.deps.exec = addSuite.addSuite({ worktree, checksSum: true, onRun });
    await run.runTarget(options).catch((err: unknown) => assert.ok(err instanceof interpreter.CrashError));
    const before = fixture.harness.calls.length;
    gh.comments[0]!.body = 'Edited since.';
    await goesOn(fixture);

    assert.ok(fixture.harness.calls.length > before, 'an Agent is called again');
    const brief = lastBrief(fixture);
    assert.equal(timesIn(brief, FOLLOW_UP), 1, 'the comment as gg took it');
    assert.equal(timesIn(brief, 'Edited since.'), 0, 'its later edit');
    assert.equal(timesIn(brief, DURING), 0, 'a comment made since the start');
    assert.equal(timesIn(brief, NOTE), dies ? 0 : 1, 'the Resume Note');
  });
}

test('the comments a start reads are saved before its next step, so a cut-off gg does not read again', async (t) => {
  const fixture = runFixture.fixture(t);
  const { gh } = fixture.options.deps;
  const { setLabels } = gh;
  const saved: string[][] = [];
  gh.setLabels = async (...args) => {
    saved.push(executionReads.ticketRow(fixture).history.map(({ kind }) => kind));
    return setLabels(...args);
  };
  fixture.gh.humanComments(FOLLOW_UP, HUMAN_LOGIN);
  await run.runTarget(fixture.options);
  assert.deepEqual(saved[0], ['ticket-comment'], 'the record saved at the in-progress label');
});

// Fails each GitHub call `matches` takes with HTTP 502 while `on` is set.
function failReads(fixture: RunFixture, matches: (args: string[]) => boolean) {
  const failing = { on: true };
  const transport = fakeGh.ghThrough(fixture.gh, async ({ args }, next) => {
    if (failing.on && matches(args)) throw fakeGh.ghError(args, { status: 502 });
    return next();
  });
  fixture.options.deps.gh = github.createGh(transport);
  return failing;
}
// A Ticket the owner has commented on, whose red may be visited twice.
function commentedTicket(t: TestContext, approverComments: boolean) {
  const fixture = runFixture.fixture(t, { responses: firstVisit.firstVisitWith(redAgain()) });
  Object.assign(fixture.options.config.repository, approverComments && { approverComments });
  fixture.gh.permissions.set(HUMAN_LOGIN, 'write');
  fixture.gh.humanComments(FOLLOW_UP, HUMAN_LOGIN);
  return fixture;
}

const isCommentRead = (args: string[]) => fakeGh.isCommentRead(args);
const isLoginRead = (args: string[]) => args[1] === 'user';
const isPermissionRead = (args: string[]) => args.some((arg) => arg.endsWith('/permission'));
for (const { read, matches, approverComments } of [
  { read: 'comments', matches: isCommentRead, approverComments: false },
  { read: 'login', matches: isLoginRead, approverComments: false },
  { read: 'comments', matches: isCommentRead, approverComments: true },
  { read: 'permission', matches: isPermissionRead, approverComments: true },
]) {
  const start = `with approverComments ${approverComments}, a start whose ${read} read fails`;
  test(`${start} calls no Agent, and the resume takes the comments`, async (t) => {
    const fixture = commentedTicket(t, approverComments);
    const failing = failReads(fixture, matches);
    await assert.doesNotReject(run.runTarget(fixture.options), 'preflight takes the setting');
    assert.equal(fixture.harness.calls.length, 0, 'no Agent is called');

    failing.on = false;
    fixture.gh.humanComments(NOTE, HUMAN_LOGIN);
    await resumed(fixture, 'red');
    const brief = briefsOf(fixture)[0] ?? '';
    assert.equal(timesIn(underBody(brief), FOLLOW_UP), 1, 'the comment, under the body');
    assert.equal(timesIn(brief, NOTE), 1, 'the Resume Note');
  });
}

test('when the resume fails to read the comments too, the next resume takes them', async (t) => {
  const fixture = commentedTicket(t, false);
  const failing = failReads(fixture, isCommentRead);
  await run.runTarget(fixture.options);
  await resumed(fixture, 'red', 'Try again.');
  assert.equal(fixture.harness.calls.length, 0, 'no Agent is called');

  failing.on = false;
  await resumed(fixture, 'red', NOTE);
  const brief = briefsOf(fixture)[0] ?? '';
  assert.equal(timesIn(underBody(brief), FOLLOW_UP), 1, 'the comment, under the body');
  assert.equal(timesIn(brief, NOTE), 1, 'the Resume Note');
});

test('a start that fails before it reads the comments leaves them to the resume', async (t) => {
  const fixture = commentedTicket(t, false);
  const { git } = fixture.options.deps;
  const { conflictedPaths } = git;
  git.conflictedPaths = async () => {
    throw new Error('git status failed');
  };
  await run.runTarget(fixture.options);
  assert.equal(fixture.harness.calls.length, 0, 'no Agent is called');
  assert.ok(!fixture.gh.calls.some(({ args }) => isCommentRead(args)), 'no comment is read');

  git.conflictedPaths = conflictedPaths;
  await resumed(fixture, 'red', NOTE);
  assert.equal(timesIn(underBody(briefsOf(fixture)[0] ?? ''), FOLLOW_UP), 1, 'the comment, under the body');
});

// Comments are taken once, at the start (Q2 A of #809), so a start that found none has still taken them.
test('after a start that found no comment, a later one reaches the Agents only as the Resume Note', async (t) => {
  const fixture = runFixture.fixture(t, { responses: firstVisit.firstVisitWith(redAgain()) });
  const { gh, harness, options } = fixture;
  const answering = harness.run;
  harness.run = async () => {
    gh.humanComments(DURING, HUMAN_LOGIN);
    throw new Error('the Agent never answered');
  };
  await run.runTarget(options);
  harness.run = answering;
  gh.humanComments(NOTE, HUMAN_LOGIN);
  await resumed(fixture, 'red');

  const brief = briefsOf(fixture)[0] ?? '';
  assert.ok(brief.includes(BODY), 'the resume calls red');
  assert.equal(timesIn(brief, DURING), 0, "a comment made before gg's stop comment");
  assert.equal(timesIn(brief, NOTE), 1, "the person's comment on the stop");
});
