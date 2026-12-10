import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as marker from '../../lib/marker.ts';
import * as options from '../../lib/options.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import type * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';

// The Resume Note each ticket_resumed Event of the fixture keeps.
const resumeNotes = (fixture: runFixture.RunFixture) =>
  fixture.readEvents().flatMap((event) => (event.type === 'ticket_resumed' ? [event.resumeNote] : []));

// Q1 C, Q4 A: the words a person gives with the resume are kept on its Event, which outlives gg work abandon.
test('gg work resume keeps the Resume Note it is given on its ticket_resumed Event', async (t) => {
  const fixture = await stoppedTicket.faulted(t);
  await run.runTarget({
    ...fixture.options,
    resume: { vertex: 'green', resumeNote: 'Take exception 1; exclude call and pipelines.' },
  });
  assert.deepEqual(resumeNotes(fixture), ['Take exception 1; exclude call and pipelines.']);
});

// Q1 C: with no note given, the reply is read as an Approval reply is: the comments the person running gg wrote after
// the stop's comment, oldest first, an earlier comment and a stranger's left out.
test("with no Resume Note given, gg work resume takes the resumer's comments after the stop's comment", async (t) => {
  const fixture = await stoppedTicket.faulted(t, {
    configure: (before) => before.gh.humanComments('A comment before the stop.', fakeGh.HUMAN_LOGIN),
  });
  fixture.gh.humanComments('Take exception 1.', fakeGh.HUMAN_LOGIN);
  fixture.gh.humanComments('Not the resumer.', 'someone-else');
  fixture.gh.humanComments('   ', fakeGh.HUMAN_LOGIN);
  fixture.gh.humanComments('Strip a trailing &.', fakeGh.HUMAN_LOGIN);
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.deepEqual(resumeNotes(fixture), ['Take exception 1.\n\nStrip a trailing &.']);
});

// Q1 C: the flag wins when both exist.
test('a Resume Note given wins over the comments after the stop', async (t) => {
  const fixture = await stoppedTicket.faulted(t);
  fixture.gh.humanComments('The comment.', fakeGh.HUMAN_LOGIN);
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green', resumeNote: 'The flag.' } });
  assert.deepEqual(resumeNotes(fixture), ['The flag.']);
});

test('--reply gives its text as the Resume Note, and neither flag gives none', () => {
  const unread = () => assert.fail('nothing is read');
  assert.equal(work.resumeNoteGiven({ reply: 'Take exception 1.' }, unread), 'Take exception 1.');
  assert.equal(work.resumeNoteGiven({}, unread), undefined);
});

// Q5 A: a file carries a reply no shell quoting, length cap or cmd.exe parsing touches; `-` reads standard input.
test("--reply-file gives the file's text, and - reads standard input", () => {
  const read: (string | 0)[] = [];
  const reader = (file: string | 0) => {
    read.push(file);
    return file === 0 ? 'From standard input.\n' : 'From the file.\n';
  };
  assert.equal(work.resumeNoteGiven({ replyFile: 'C:/notes/reply.md' }, reader), 'From the file.\n');
  assert.equal(work.resumeNoteGiven({ replyFile: '-' }, reader), 'From standard input.\n');
  assert.deepEqual(read, ['C:/notes/reply.md', 0], 'the path, then standard input by its descriptor');
});

test('--reply and --reply-file together are a usage error', () => {
  assert.throws(
    () => work.resumeNoteGiven({ reply: 'a', replyFile: 'b' }, () => 'c'),
    (err) => err instanceof options.UsageError && err.message === 'work resume takes --reply or --reply-file, not both',
  );
});

// GLOSSARY.md's Resume Note holds only words a person wrote, so a blank note given, as git refuses an empty commit
// message, stops the resume before it touches the repository; a file's byte-order mark is not the person's text.
test("a blank --reply, --reply-file or - is a usage error, and a reply file's BOM is dropped", () => {
  const blank = (flag: string) => (err: unknown) =>
    err instanceof options.UsageError && err.message.includes(`${flag} gave none`);
  for (const reply of ['', '   \n'])
    assert.throws(() => work.resumeNoteGiven({ reply }, () => assert.fail('nothing is read')), blank('--reply'));
  for (const text of ['', ' \r\n', '\uFEFF', '\uFEFF\n'])
    for (const replyFile of ['C:/notes/reply.md', '-'])
      assert.throws(() => work.resumeNoteGiven({ replyFile }, () => text), blank('--reply-file'), JSON.stringify(text));
  assert.equal(
    work.resumeNoteGiven({ replyFile: '-' }, () => '\uFEFFTake it.\r\n'),
    'Take it.\r\n',
  );
});

// The text of each Brief gg sent an Agent from the `from`th call on, by the Attempt it briefed.
const briefsFrom = (fixture: runFixture.RunFixture, from: number) =>
  Object.fromEntries(
    fixture.harness.calls.slice(from).map((call) => {
      const { vertex, visit, recovery, attempt } = marker.partsOf(call.marker);
      return [`${vertex} visit ${visit} recovery ${recovery} attempt ${attempt}`, call.brief!];
    }),
  );
const RED_FIRST = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
const GREEN_RIGHT = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD });
const FAULT_REASON =
  'An unexpected fault stopped the Execution at green (recovery 1); the error is in this comment and on ticket_end.';
const BLOCKED_REASON = 'The agent made a blocked Claim at green; its diagnosis in the blocked comment says why.';

const HANDOFF_NOTE = 'lib/add.mjs is read; write the sum.';
const greenAt = (recovery: number, attempt: number) =>
  keys.responseKey({ vertex: 'green', visit: 2, action: 'green', recovery, attempt });
// A budgeted green's answer, which carries a hand-off note, empty unless it hands off.
const budgeted = (files: Record<string, string>, handoff: string) => ({
  files,
  response: { ...golden.greenResponse, ...(handoff && { claim: 'handed-off' }), handoff },
});
// green on an Agent of its own whose contextBudget is set, so it may hand off; red keeps the implementer.
const budgetGreen = (fixture: runFixture.RunFixture) => {
  const { agents, flows } = fixture.options.config.repository;
  agents.budgeted = { ...agents.implementer!, contextBudget: 150000 };
  flows.default!.ticket.vertices.green!.use = 'budgeted';
};

// Q2 A: gg adds the section in the one step that builds every Agent's Brief, an Action's, a recovery pass's, a parse
// retry's nudge and the Attempt after a hand-off alike, so every Agent Attempt the resume leads to sees why the Ticket
// stopped and the Resume Note.
test('every Agent Attempt after gg work resume is briefed with the Terminal Reason and the Resume Note', async (t) => {
  const fixture = await stoppedTicket.faulted(t, {
    configure: budgetGreen,
    responses: {
      // The first Run's wrong add, as a budgeted Agent answers, so it faults as the fixture's does.
      [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: budgeted(
        { 'lib/add.mjs': goldenRun.WRONG_ADD },
        '',
      ),
      [keys.responseKey({ vertex: 'red', visit: 2, action: 'red' })]: golden.firstVisitResponses[RED_FIRST],
      [greenAt(0, 1)]: { files: {}, response: null },
      [greenAt(0, 2)]: budgeted({ 'lib/add.mjs': goldenRun.WRONG_ADD }, ''),
      [greenAt(1, 1)]: budgeted({}, HANDOFF_NOTE),
      [greenAt(1, 2)]: budgeted({ 'lib/add.mjs': goldenRun.RIGHT_ADD }, ''),
    },
  });
  const before = fixture.harness.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'red', resumeNote: 'Keep the test; fix add.' } });
  const briefs = briefsFrom(fixture, before);
  assert.deepEqual(
    Object.keys(briefs),
    [
      'red visit 2 recovery 0 attempt 1',
      'green visit 2 recovery 0 attempt 1',
      'green visit 2 recovery 0 attempt 2',
      'green visit 2 recovery 1 attempt 1',
      'green visit 2 recovery 1 attempt 2',
    ],
    'the resumed Run briefs two Actions, a nudge, a recovery pass and the Attempt after its hand-off',
  );
  const nudge = briefs['green visit 2 recovery 0 attempt 2']!;
  assert.ok(nudge.startsWith('Your last answer was not a valid Structured Response'), `a nudge:\n${nudge}`);
  const handedOver = briefs['green visit 2 recovery 1 attempt 2']!;
  assert.ok(handedOver.includes(HANDOFF_NOTE), `the Attempt after a hand-off:\n${handedOver}`);
  const unbriefed = Object.entries(briefs)
    .filter(([, brief]) => !brief.includes(FAULT_REASON) || !brief.includes('Keep the test; fix add.'))
    .map(([attempt]) => attempt);
  assert.deepEqual(unbriefed, [], 'each Attempt is told why the Ticket stopped and the Resume Note');
});

// DoD 2: a blocked Claim's diagnosis is why the Ticket stopped, and the Resume Note read from the comments reaches the
// Brief as a given one does.
test("a Visit resumed after a blocked Claim is briefed with its diagnosis and the resumer's comment", async (t) => {
  const fixture = await stoppedTicket.blocked(t, ['The test asserts the wrong sum.']);
  fixture.gh.humanComments('Fix the test first.', fakeGh.HUMAN_LOGIN);
  const before = fixture.harness.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  const brief = briefsFrom(fixture, before)['green visit 2 recovery 0 attempt 1']!;
  assert.ok(brief.includes(BLOCKED_REASON), `the Terminal Reason in:\n${brief}`);
  assert.ok(brief.includes('The test asserts the wrong sum.'), `the diagnosis in:\n${brief}`);
  assert.ok(brief.includes('Fix the test first.'), `the Resume Note in:\n${brief}`);
});

test('with no Resume Note, the resumed Visit is still briefed with why the Ticket stopped', async (t) => {
  const fixture = await stoppedTicket.faulted(t, {
    responses: { [keys.responseKey({ vertex: 'green', visit: 2, action: 'green' })]: GREEN_RIGHT },
  });
  const before = fixture.harness.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  const brief = briefsFrom(fixture, before)['green visit 2 recovery 0 attempt 1']!;
  assert.ok(brief.includes(FAULT_REASON), `the Terminal Reason in:\n${brief}`);
});

// red's Brief prints the History, which keeps the resume's entries: gg's section alone shows them.
test('a Brief that prints the History shows the stop and the Resume Note once each', async (t) => {
  const fixture = await stoppedTicket.faulted(t, {
    responses: {
      [keys.responseKey({ vertex: 'red', visit: 2, action: 'red' })]: golden.firstVisitResponses[RED_FIRST],
      [keys.responseKey({ vertex: 'green', visit: 2, action: 'green' })]: GREEN_RIGHT,
    },
  });
  const before = fixture.harness.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'red', resumeNote: 'Keep the test; fix add.' } });
  const brief = briefsFrom(fixture, before)['red visit 2 recovery 0 attempt 1']!;
  const count = (text: string) => brief.split(text).length - 1;
  assert.deepEqual([count(FAULT_REASON), count('Keep the test; fix add.')], [1, 1], brief);
});

// Q2 A: the section stays for every later Visit of the Execution, each resume's stop and Resume Note added after the
// ones before, each once.
test('each resume adds its stop and Resume Note to every later Brief, oldest first and each once', async (t) => {
  const fixture = await stoppedTicket.blocked(t, ['First diagnosis.', 'Second diagnosis.']);
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green', resumeNote: 'First note.' } });
  const before = fixture.harness.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green', resumeNote: 'Second note.' } });
  const brief = briefsFrom(fixture, before)['green visit 3 recovery 0 attempt 1']!;
  assert.deepEqual(
    brief.match(/First diagnosis\.|First note\.|Second diagnosis\.|Second note\./g),
    ['First diagnosis.', 'First note.', 'Second diagnosis.', 'Second note.'],
    brief,
  );
});
