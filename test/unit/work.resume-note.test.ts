import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as options from '../../lib/options.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as fakeGh from '../support/fake-gh.ts';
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
