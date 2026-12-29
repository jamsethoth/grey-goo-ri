// A fault's next step (#815): the advice its stop saves, a fix sentence by the kind of fault and then the hand-back,
// which follows its Terminal Reason in its comment and on the line gg run prints, and is never part of the reason.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as effectErrors from '../../lib/effect-errors.ts';
import * as eventRead from '../../lib/event-read.ts';
import * as outcome from '../../lib/outcome.ts';
import * as record from '../../lib/record.ts';
import * as terminal from '../../lib/terminal.ts';
import * as decisionReply from '../support/decision-reply.ts';
import * as endLines from '../support/end-lines.ts';
import * as support from '../support/execution-context.ts';

const { TICKET } = support;

// The fix sentences, word for word as the owner settled them (#815 Q1).
const WAIT_GITHUB = 'Wait until GitHub answers again.';
const WAIT_PUSH = 'Wait until the push goes through again.';
const WAIT_RATE_LIMIT = 'Wait until the rate limit resets.';
const GIVE_ACCESS =
  'Give the account gg runs as the access the error names, such as a token scope or a branch protection rule.';
const REJECTED = 'The remote rejected the push: bring the branch to a state it accepts, as the error says.';
const INVALID = 'GitHub refused the request itself, so the same request fails again: change what the error names.';
const SIGN_IN = 'Sign in again, with gh auth login or the git credential the error names.';
const READ_ERROR =
  'Read the error in this comment: fix what it names on this machine or in the repository; if it names nothing ' +
  'there, it may be a fault in gg.';

// The command that marks the record abandoned, and the one that brings that very Execution back (#818 Q5).
const abandonOf = ({ execution }: record.ExecutionRecord) =>
  `To mark its record abandoned instead, run \`gg work abandon ${TICKET}\`; ` +
  `\`gg work restore ${TICKET} ${execution}\` brings it back.`;

// The hand-back of a fault whose Terminal Reason names a Vertex (#815 Q1).
const handBackAt = (executionRecord: record.ExecutionRecord, vertex: string) =>
  `Then commit or discard any changes in the worktree, and run \`gg work resume ${TICKET} --at ${vertex}\`, which ` +
  `starts a new Visit of ${vertex} from the branch as it is now. ${abandonOf(executionRecord)}`;

// The hand-back of a fault in an end's report (#815 Q2): the end it interrupted, then the Vertex that led to it, or a
// Vertex of the golden Flow for the person to pick when gg can name none a resume takes.
const reached = (end: string) =>
  `The Ticket had already reached ${end}, and only gg's report of it failed: what that end leaves to do is under ` +
  'Interrupted below.';
const goOnAt = (executionRecord: record.ExecutionRecord, end: string, vertex: string) =>
  `${reached(end)} To have gg go on, commit or discard any changes in the worktree, then run ` +
  `\`gg work resume ${TICKET} --at ${vertex}\`, which starts a new Visit of ${vertex}, the Vertex that led to that ` +
  `end, from the branch as it is now. To record it as finished by hand, once its PR is merged, run ` +
  `\`gg work done ${TICKET}\`. ${abandonOf(executionRecord)}`;
const pickAVertex = (executionRecord: record.ExecutionRecord) =>
  `To run a Vertex again, run \`gg work resume ${TICKET} --at <vertex>\` with a Vertex the Flow has: red, green, ` +
  `publish. To record it as finished by hand, run \`gg work done ${TICKET}\`. ${abandonOf(executionRecord)}`;

// A remote Action's retries, spent on failures of `failureClass`.
const spent = (failureClass: outcome.FailureClass, effect: string) =>
  new effectErrors.RetriesExhaustedError('gh: Bad Gateway', { failureClass, status: 502, count: 2, effect });
// A remote Action's final failure of `failureClass`, as remote-effects puts it on its error.
const refused = (failureClass: outcome.FailureClass, effect = 'comment') =>
  Object.assign(new Error('gh: refused (HTTP 422)'), {
    remoteFailure: { failureClass, status: 422, reach: outcome.FAILURE_CLASSES[failureClass].reach, effect },
  });

// Each kind of fault with the fix sentence its next step starts with.
const FIXES: [kind: string, err: () => unknown, fix: string][] = [
  ['whose transient retries ran out on GitHub', () => spent('transient', 'comment'), WAIT_GITHUB],
  ['whose transient retries ran out on a push', () => spent('transient', 'push'), WAIT_PUSH],
  ['whose retries ran out on a rate limit', () => spent('rate-limited', 'comment'), WAIT_RATE_LIMIT],
  ['from a final remote failure of class permission', () => refused('permission'), GIVE_ACCESS],
  ['from a final remote failure of class rejected', () => refused('rejected', 'push'), REJECTED],
  ['from a final remote failure of class invalid', () => refused('invalid'), INVALID],
  ['from a final remote failure of class auth', () => refused('auth'), SIGN_IN],
  ['from a final remote failure of class quota', () => refused('quota'), READ_ERROR],
  ['from a final remote failure of class budget', () => refused('budget'), READ_ERROR],
  ['from a final remote failure of class unknown', () => refused('unknown'), READ_ERROR],
  ['no remote Action explains', () => new Error('git exploded'), READ_ERROR],
  // The wait sentences are for retries that ran out alone: a final failure of either class is every other fault.
  ['from a final remote failure of class transient', () => refused('transient'), READ_ERROR],
  ['from a final remote failure of class transient on a push', () => refused('transient', 'push'), READ_ERROR],
  ['from a final remote failure of class rate-limited', () => refused('rate-limited'), READ_ERROR],
];

// The fixture at the push Action of green, with the Ticket's worktree made and its `.git` entry in it, as a resume
// needs them.
async function faultedAtGreen(t: TestContext) {
  const fixture = await support.executionContext(t);
  mkdirSync(fixture.executionRecord.worktree);
  writeFileSync(join(fixture.executionRecord.worktree, '.git'), 'gitdir: elsewhere\n');
  fixture.executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  return fixture;
}

for (const [kind, err, fix] of FIXES) {
  test(`a fault ${kind} saves its fix sentence, then the hand-back at its Vertex (#815)`, async (t) => {
    const { context, executionRecord } = await faultedAtGreen(t);
    await terminal.fault(context, err());
    assert.equal(executionRecord.terminalStop?.advice, `${fix} ${handBackAt(executionRecord, 'green')}`);
  });
}

// An admission fault on a fresh Ticket saves a worktree path gg never made, where a resume has no git to run in.
test('a fault at a Vertex whose worktree gg never made saves the abandon and run again (#815)', async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  assert.ok(!existsSync(executionRecord.worktree), 'the fixture makes no worktree');
  await terminal.fault(context, new Error('git exploded'));
  assert.equal(
    executionRecord.terminalStop?.advice,
    `${READ_ERROR} gg made no worktree for the Ticket, so there is nothing to resume: run ` +
      `\`gg work abandon ${TICKET}\`, which marks its record abandoned, then run \`gg run ${TICKET}\` again.`,
  );
});

// A leftover folder at the worktree path has no git for a resume to run in either, and stands in the way of a new one.
test('a fault at a Vertex whose worktree path holds no git worktree saves the abandon and removal', async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  mkdirSync(executionRecord.worktree);
  executionRecord.cursor = { ...support.PUSH_ACTION_IDENTITY, attempt: 1 };
  await terminal.fault(context, new Error('git exploded'));
  assert.equal(
    executionRecord.terminalStop?.advice,
    `${READ_ERROR} The folder at the Ticket's worktree path is not a git worktree, so there is nothing to resume: ` +
      `run \`gg work abandon ${TICKET}\`, which marks its record abandoned and prints that path, remove or move the ` +
      `folder, then run \`gg run ${TICKET}\` again.`,
  );
});

// gg work resume refuses a Vertex whose Visits have reached its Bound, so the next step says what makes it work.
test('a fault at a Vertex that has used its Visit Bound saves the raise of its max, then the resume', async (t) => {
  const { context, executionRecord } = await faultedAtGreen(t);
  context.flow.ticket.vertices.get('green')!.max = 1;
  executionRecord.visits.set('green', 1);
  await terminal.fault(context, new Error('git exploded'));
  assert.equal(
    executionRecord.terminalStop?.advice,
    `${READ_ERROR} Then commit or discard any changes in the worktree. green has used its Visit Bound, so raise its ` +
      `\`max\` in the Flow first, then run \`gg work resume ${TICKET} --at green\`, which starts a new Visit of ` +
      `green from the branch as it is now. ${abandonOf(executionRecord)}`,
  );
});

const UNEXPECTED = 'An unexpected fault stopped the Execution at push; the error is in this comment and on ticket_end.';

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a fault's comment and end line show its next step after its Terminal Reason, which stays as it was (#815)", async (t) => {
  const { context, executionRecord, fakeGh, logs, commonDir } = await faultedAtGreen(t);
  await terminal.fault(context, new Error('git exploded'));
  const advice = `${READ_ERROR} ${handBackAt(executionRecord, 'green')}`;
  const body = fakeGh.comments[0]!.body;
  assert.ok(
    body.includes(`**Terminal Reason:** ${UNEXPECTED}\n\n${advice}\n\n\`\`\`\ngit exploded\n\`\`\``),
    `the next step follows the reason after a blank line, before the error: ${body}`,
  );
  assert.deepEqual(endLines.endLines(logs, TICKET), [`#${TICKET} needs-human: ${UNEXPECTED} ${advice}`]);
  assert.equal(executionRecord.terminalReason?.text, UNEXPECTED, 'the next step is no part of the Terminal Reason');
  const saved = eventRead.executionEvents(commonDir, executionRecord.execution);
  const [end] = saved.filter((event) => event.type === 'ticket_end');
  assert.equal(end?.terminalReason?.text, UNEXPECTED);
  assert.ok(!JSON.stringify(end).includes('gg work resume'), 'ticket_end carries no next step');
});

test('a fault comment whose error is cut past 3,000 characters keeps its whole next step (#815)', async (t) => {
  const { context, executionRecord, fakeGh } = await faultedAtGreen(t);
  const error = decisionReply.numberedLines(100).join('\n');
  assert.ok(error.length > 3000);
  await terminal.fault(context, new Error(error));
  const body = fakeGh.comments[0]!.body;
  assert.match(body, /characters left out/, 'the error is cut');
  assert.ok(!body.includes(error), 'the error is cut');
  assert.ok(
    body.includes(`${UNEXPECTED}\n\n${READ_ERROR} ${handBackAt(executionRecord, 'green')}\n`),
    body.slice(0, 1500),
  );
});

// The Terminal Reason of an end the fault interrupts has no limit of its own, so it takes the whole comment past
// GitHub's.
test('a fault comment cut as a whole past 262,144 bytes keeps its whole next step (#815)', async (t) => {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.visits.set('green', 1);
  executionRecord.cursor = record.terminalCursor('needs-human');
  executionRecord.terminalReason = {
    decidedBy: { vertex: 'green', visit: 1, action: 'push', recovery: 0 },
    outcome: 'failed',
    rule: null,
    text: decisionReply.numberedLines(3000).join('\n'),
  };
  assert.ok(Buffer.byteLength(executionRecord.terminalReason.text) > 262_144);
  await terminal.fault(context, new Error('git exploded'));
  const body = fakeGh.comments[0]!.body;
  assert.ok(Buffer.byteLength(body) <= 262_144, `posted at ${Buffer.byteLength(body)} bytes`);
  assert.match(body, /characters left out/, 'the comment is cut');
  assert.ok(
    body.includes(`\n\n${READ_ERROR} ${goOnAt(executionRecord, 'needs-human', 'green')}\n`),
    body.slice(0, 1500),
  );
});

// The end a fault's report interrupts: the cursor at `end`, and the Terminal Reason that led there.
function interruptedAt(
  executionRecord: record.ExecutionRecord,
  end: string,
  decidedBy: record.TerminalReason['decidedBy'],
) {
  executionRecord.cursor = record.terminalCursor(end);
  executionRecord.terminalReason = { decidedBy, outcome: 'ok', rule: null, text: `The Ticket reached ${end}.` };
}
const PUBLISH_VISIT = { vertex: 'publish', visit: 1, action: 'pr', recovery: 0 };

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a fault at the ready-for-qa Terminal's comment saves the resume at the Vertex whose Visit routed there (#815)", async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  executionRecord.visits.set('publish', 1);
  interruptedAt(executionRecord, 'ready-for-qa', PUBLISH_VISIT);
  assert.equal(context.flow.ticket.vertices.get('publish')?.max, null, 'publish has no Visit Bound');
  await terminal.fault(context, refused('invalid'));
  assert.equal(
    executionRecord.terminalStop?.advice,
    `${INVALID} ${goOnAt(executionRecord, 'ready-for-qa', 'publish')}`,
  );
});

// Each way gg can name no Vertex a resume takes after a fault in an end's report, so the person picks one.
type Fixture = Awaited<ReturnType<typeof support.executionContext>>;
const NO_VERTEX_TO_NAME: [kind: string, place: (fixture: Fixture) => void][] = [
  [
    'names a Vertex that has used its Bound',
    ({ context, executionRecord }) => {
      context.flow.ticket.vertices.get('publish')!.max = 1;
      executionRecord.visits.set('publish', 1);
      interruptedAt(executionRecord, 'ready-for-qa', PUBLISH_VISIT);
    },
  ],
  [
    'names a Vertex the Flow no longer has',
    ({ executionRecord }) => {
      executionRecord.visits.set('reviewer', 1);
      interruptedAt(executionRecord, 'ready-for-qa', { ...PUBLISH_VISIT, vertex: 'reviewer' });
    },
  ],
  ['names no Vertex', ({ executionRecord }) => interruptedAt(executionRecord, 'ready-for-qa', { hold: 'conflict' })],
];

for (const [kind, place] of NO_VERTEX_TO_NAME) {
  test(`a fault at an end whose interrupted reason ${kind} saves the Flow's Vertices to pick one (#815)`, async (t) => {
    const fixture = await support.executionContext(t);
    place(fixture);
    await terminal.fault(fixture.context, refused('invalid'));
    const stop = fixture.executionRecord.terminalStop;
    assert.equal(stop?.advice, `${INVALID} ${reached('ready-for-qa')} ${pickAVertex(fixture.executionRecord)}`);
  });
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a fault at an end with no interrupted reason saves the Flow's Vertices alone, with no end it had reached (#815)", async (t) => {
  const { context, executionRecord } = await support.executionContext(t);
  executionRecord.cursor = record.terminalCursor('needs-human');
  executionRecord.terminalReason = null;
  await terminal.fault(context, new Error('git exploded'));
  assert.equal(executionRecord.terminalStop?.advice, `${READ_ERROR} ${pickAVertex(executionRecord)}`);
});
