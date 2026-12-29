import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as github from '../../lib/github.ts';
import * as labels from '../../lib/labels.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import * as caseDatabase from '../support/case-database.ts';
import type * as fakeGh from '../support/fake-gh.ts';
import * as outOfDateReads from '../support/out-of-date-reads.ts';
import * as publishedState from '../support/published-state.ts';
import * as removalWatch from '../support/removal-watch.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';

// One label of each family gg writes, one from each builder of GgLabels, so a family added there is held here too. A
// person's own label is no gg label and stays.
type Builder = (subject: string, detail: string) => string;
const gg = labels.labelsFor('gg');
const EVERY_FAMILY = Object.entries(gg)
  .filter(([name]) => name !== 'parse')
  .map(([, build]) => (build as Builder)('approve', 'approved'));
const OWN_LABEL = 'bug';

// The labels each issue edit after call `from` removes, one list per edit.
const removals = (fake: fakeGh.FakeGh, from: number) =>
  fake.calls
    .slice(from)
    .filter(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--remove-label'))
    .map(({ args }) => args.filter((_, index) => args[index - 1] === '--remove-label'));

test('the label corpus has one label of each family labels.parse reads', () => {
  assert.deepEqual(
    EVERY_FAMILY.map((label) => gg.parse(label)?.family),
    ['state', 'await', 'decide'],
  );
});

// Both verbs drop the Approval Request a Decide Label answers, so one left after them says a Decision stands where
// none does (#698, Q1 A).
test('gg work abandon removes every State, Await and Decide Label in one update and names them', async (t) => {
  const { fake, options } = abandonableTicket.seed(t);
  for (const label of [...EVERY_FAMILY, OWN_LABEL]) fake.labels.add(label);
  const text = await work.abandon(options);
  assert.deepEqual([...fake.labels], [OWN_LABEL], "every gg label goes and the person's own stays");
  assert.deepEqual(removals(fake, 0), [[abandonableTicket.IN_PROGRESS, ...EVERY_FAMILY]], 'in one update');
  for (const label of EVERY_FAMILY) assert.ok(text.includes(` ${label}`), `abandon names ${label}`);
});

// The labels are those of the newer Execution, which the restore sets aside (#818, Q1 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg work restore over a newer Execution removes every State, Await and Decide Label in one update and names them', async (t) => {
  const { commonDir, fake, options } = abandonableTicket.seed(t);
  const seeded = record.load(commonDir, 'ticket', abandonableTicket.TICKET)!;
  caseDatabase.keepAsAbandoned(commonDir, abandonableTicket.TICKET, seeded.execution);
  record.save({ ...seeded, execution: '7.newer' });
  for (const label of [...EVERY_FAMILY, OWN_LABEL]) fake.labels.add(label);
  const text = await work.restore(options).catch(String);
  assert.deepEqual([...fake.labels], [OWN_LABEL], "every gg label goes and the person's own stays");
  assert.deepEqual(removals(fake, 0), [[abandonableTicket.IN_PROGRESS, ...EVERY_FAMILY]], 'in one update');
  for (const label of EVERY_FAMILY) assert.ok(text.includes(` ${label}`), `restore names ${label}`);
});

test('gg work resume removes every State, Await and Decide Label in one update', async (t) => {
  const fixture = await stoppedTicket.faulted(t);
  for (const label of [...EVERY_FAMILY, OWN_LABEL]) fixture.gh.labels.add(label);
  const before = fixture.gh.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  // The resume's own update is the first label removal after it starts; the Run it hands on to edits labels later.
  const [removed] = removals(fixture.gh, before);
  for (const label of EVERY_FAMILY) assert.ok(removed?.includes(label), `resume removes ${label}`);
  assert.ok(!removed?.includes(OWN_LABEL), "the person's own label stays");
});

const NEEDS_HUMAN = 'gg:state:needs-human';
// GitHub matches label names without regard to case, so this is the same label (lib/labels.ts).
const NEEDS_HUMAN_IN_CAPITALS = 'GG:STATE:NEEDS-HUMAN';
// The diagnosis of the blocked green Visit gg stops Ticket 15 at needs-human with.
const BLOCKED = ['The test asserts the wrong sum.'];

// gg work resume reads the issue until its removal shows, up to 4 times with waits of 1, 2 and 4 s (#663 Q1 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work resume of a Ticket a person stopped with needs-human goes on when the first 1 of GitHub's reads still show the label", async (t) => {
  const fixture = await stoppedTicket.abandonedByPerson(t);
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
  const calls = fixture.harness.calls.length;
  const watched = outOfDateReads.answer(fixture, { stale: 1 });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
  assert.deepEqual(watched.waits, [1000], 'it waits on the clock between its reads, and no longer');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work resume of a Ticket a person stopped with needs-human goes on when the first 3 of GitHub's reads still show the label", async (t) => {
  const fixture = await stoppedTicket.abandonedByPerson(t);
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
  const calls = fixture.harness.calls.length;
  const watched = outOfDateReads.answer(fixture, { stale: 3 });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits on the clock between its reads, and no longer');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work resume of a Ticket gg stopped at needs-human goes on when the first 1 of GitHub's reads still show the label", async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
  const calls = fixture.harness.calls.length;
  const watched = outOfDateReads.answer(fixture, { stale: 1 });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
  assert.deepEqual(watched.waits, [1000], 'it waits on the clock between its reads, and no longer');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work resume of a Ticket gg stopped at needs-human goes on when the first 3 of GitHub's reads still show the label", async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
  const calls = fixture.harness.calls.length;
  const watched = outOfDateReads.answer(fixture, { stale: 3 });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits on the clock between its reads, and no longer');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
});

// A label's name is compared as GitHub compares it, so a removed label shown in another capitalization is still there.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg work resume goes on when the first 3 of GitHub's reads still show the removed label in another capitalization", async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
  const calls = fixture.harness.calls.length;
  const watched = outOfDateReads.answer(fixture, { stale: 3, shown: [NEEDS_HUMAN_IN_CAPITALS] });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits until the label is gone in every capitalization');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
});

// The refusal names the label gg removed (#663 Q2 A).
const REFUSAL =
  "GitHub still shows gg:state:needs-human on #15, 7 s after gg removed it: GitHub's answer is out of date, or " +
  'someone set the label again; Ticket 15 is not resumed. Run the same gg work resume command again to retry.';

// Refused before the record is saved, and gg puts no label back (#663 Q2 A).
test('gg work resume refuses when GitHub still shows the removed label at the end of the wait', async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  const before = await publishedState.snapshot(fixture);
  const watched = outOfDateReads.answer(fixture, { stale: Infinity });
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.ok(String(result?.error).includes(REFUSAL), String(result?.error));
  assert.deepEqual(watched.waits, [1000, 2000, 4000], '7 s of waits on the clock');
  assert.equal(watched.reads, 4, 'it reads the issue 4 times after the removal, and no more');
  assert.deepEqual(
    await publishedState.snapshot(fixture),
    before,
    'the record stays stopped, and nothing runs, is published or is pushed',
  );
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'gg puts no label back');
});

// gg cannot tell it from an out-of-date answer, so both end the same way (#663 Q3 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a needs-human label a person sets right after the removal, and leaves on, refuses the resume and stays on', async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  const before = await publishedState.snapshot(fixture);
  const { watched, transport } = removalWatch.watch(fixture, () => fixture.gh.humanAddsLabel(NEEDS_HUMAN, 'the-owner'));
  fixture.options.deps.gh = github.createGh(transport);
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.ok(String(result?.error).includes(REFUSAL), String(result?.error));
  assert.deepEqual(watched.waits, [1000, 2000, 4000]);
  assert.deepEqual(
    await publishedState.snapshot(fixture),
    before,
    'no Agent runs, nothing is published or pushed, and the record stays stopped',
  );
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), "the person's label stays on");
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a needs-human label a person sets in another capitalization right after the removal refuses the resume and stays on', async (t) => {
  const fixture = await stoppedTicket.blocked(t, BLOCKED);
  const before = await publishedState.snapshot(fixture);
  const { watched, transport } = removalWatch.watch(fixture, () =>
    fixture.gh.humanAddsLabel(NEEDS_HUMAN_IN_CAPITALS, 'the-owner'),
  );
  fixture.options.deps.gh = github.createGh(transport);
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.ok(String(result?.error).includes(REFUSAL), String(result?.error));
  assert.deepEqual(watched.waits, [1000, 2000, 4000]);
  assert.deepEqual(
    await publishedState.snapshot(fixture),
    before,
    'no Agent runs, nothing is published or pushed, and the record stays stopped',
  );
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN_IN_CAPITALS), "the person's label stays on");
});
