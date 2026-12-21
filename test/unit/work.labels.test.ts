import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as github from '../../lib/github.ts';
import * as labels from '../../lib/labels.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as runFixture from '../support/run-fixture.ts';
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

const NEEDS_HUMAN = gg.state(labels.NEEDS_HUMAN);
const GREEN_AT_VISIT_2 = keys.responseKey({ vertex: 'green', visit: 2, action: 'green' });
const RIGHT_GREEN = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD });
const isIssue = (args: string[], verb: string) => args[0] === 'issue' && args[1] === verb;
const isRemoval = (args: string[]) => isIssue(args, 'edit') && args.includes('--remove-label');

// What gg does after its first label removal from now on: each wait it sleeps on the fake clock, and how many times it
// reads the issue. `afterRemoval` runs once, right after that removal lands.
function watchResume(fixture: runFixture.RunFixture, afterRemoval: (removed: string[]) => void = () => {}) {
  const watched = { waits: [] as number[], reads: 0, removed: false };
  const { sleep } = fixture.clock;
  fixture.clock.sleep = (ms) => {
    watched.waits.push(ms);
    return sleep(ms);
  };
  const transport = fakeGh.ghThrough(fixture.gh, async ({ args }, next) => {
    if (watched.removed && isIssue(args, 'view')) watched.reads += 1;
    const answered = await next();
    if (!watched.removed && isRemoval(args)) {
      watched.removed = true;
      afterRemoval(args.filter((_, index) => args[index - 1] === '--remove-label'));
    }
    return answered;
  });
  return { watched, transport };
}

// GitHub answering out of date (#663): the first `stale` issue reads after gg's first label removal still show the
// labels it removed.
function outOfDate(fixture: runFixture.RunFixture, stale: number) {
  const shown = { labels: [] as string[] };
  const { watched, transport } = watchResume(fixture, (removed) => (shown.labels = removed));
  fixture.options.deps.gh = github.createGh(async (args, cwd, input) => {
    const answered = await transport(args, cwd, input);
    if (!isIssue(args, 'view') || watched.reads === 0 || watched.reads > stale) return answered;
    const issue = JSON.parse(answered) as { labels: { name: string }[] };
    issue.labels.push(...shown.labels.map((name) => ({ name })));
    return JSON.stringify(issue);
  });
  return watched;
}

// Ticket 15 abandoned by a person's needs-human label, as gg work resume finds it.
async function stoppedByPerson(t: TestContext) {
  const fixture = await stoppedTicket.faulted(t, { responses: { [GREEN_AT_VISIT_2]: RIGHT_GREEN } });
  const executionRecord = executionReads.loadTicket(fixture);
  // An active record with no label intent of gg's own, so the needs-human label reads as the person's.
  executionRecord.writeAheadLog = executionRecord.writeAheadLog.filter((entry) => entry.effect !== 'label');
  Object.assign(executionRecord, { state: 'active', terminalReason: null, terminalStop: null });
  record.save(executionRecord);
  fixture.gh.humanAddsLabel(NEEDS_HUMAN, 'the-owner');
  await run.runTarget(fixture.options);
  assert.equal(executionReads.loadTicket(fixture).state, 'abandoned', "the person's label abandons it");
  return fixture;
}
const stoppedByGg = (t: TestContext) => stoppedTicket.blocked(t, ['The test asserts the wrong sum.']);

// gg work resume reads the issue until its removal shows, up to 4 times with waits of 1, 2 and 4 s (#663 Q1 A).
const WAITS = [1000, 2000, 4000];
const STOPS = [
  { stop: 'a person stopped with needs-human', stopped: stoppedByPerson },
  { stop: 'gg stopped at needs-human', stopped: stoppedByGg },
];

for (const { stop, stopped } of STOPS) {
  for (const stale of [1, 3]) {
    // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
    test(`gg work resume of a Ticket ${stop} goes on when the first ${stale} of GitHub's reads still show the label`, async (t) => {
      const fixture = await stopped(t);
      assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), 'the stop left the label');
      const calls = fixture.harness.calls.length;
      const watched = outOfDate(fixture, stale);
      const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
      assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
      assert.ok(fixture.harness.calls.length > calls, 'the resumed green Visit ran');
      assert.deepEqual(watched.waits, WAITS.slice(0, stale), 'it waits on the clock between its reads, and no longer');
      assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'the label stays down');
    });
  }
}

const refusal = (seconds: number) =>
  `GitHub still shows ${NEEDS_HUMAN} on #15, ${seconds} s after gg removed it: GitHub's answer is out of date, or ` +
  'someone set the label again; Ticket 15 is not resumed. Run gg work resume again to retry.';
// What a refused resume leaves alone: the record, the Agents, and everything gg publishes.
const published = (fixture: runFixture.RunFixture) => ({
  executionRecord: executionReads.loadTicket(fixture),
  agentCalls: fixture.harness.calls.length,
  comments: fixture.comments(),
  labelAdds: fixture.labelAdds(),
  pr: structuredClone(fixture.gh.pr()),
  resumes: fixture.readEvents().filter((event) => event.type === 'ticket_resumed').length,
});
// The Ticket branch's commit on origin, or null.
const originSha = (fixture: runFixture.RunFixture) =>
  fixture.options.deps.git.remoteSha(fixture.mainRoot, runFixture.BRANCH);

// Refused before the record is saved, and gg puts no label back (#663 Q2 A).
test('gg work resume refuses when GitHub still shows the removed label at the end of the wait', async (t) => {
  const fixture = await stoppedByGg(t);
  const before = published(fixture);
  const origin = await originSha(fixture);
  const watched = outOfDate(fixture, Infinity);
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.ok(String(result?.error).includes(refusal(7)), String(result?.error));
  assert.deepEqual(watched.waits, WAITS, '7 s of waits on the clock');
  assert.equal(watched.reads, 4, 'it reads the issue 4 times after the removal, and no more');
  assert.deepEqual(published(fixture), before, 'the record stays stopped, and nothing runs or is published');
  assert.equal(await originSha(fixture), origin, 'nothing is pushed');
  assert.ok(!fixture.gh.labels.has(NEEDS_HUMAN), 'gg puts no label back');
});

// gg cannot tell it from an out-of-date answer, so both end the same way (#663 Q3 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a needs-human label a person sets right after the removal, and leaves on, refuses the resume and stays on', async (t) => {
  const fixture = await stoppedByGg(t);
  const before = published(fixture);
  const origin = await originSha(fixture);
  const { watched, transport } = watchResume(fixture, () => fixture.gh.humanAddsLabel(NEEDS_HUMAN, 'the-owner'));
  fixture.options.deps.gh = github.createGh(transport);
  const [result] = await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  assert.ok(String(result?.error).includes(refusal(7)), String(result?.error));
  assert.deepEqual(watched.waits, WAITS);
  assert.deepEqual(published(fixture), before, 'no Agent runs, nothing is published, and the record stays stopped');
  assert.equal(await originSha(fixture), origin, 'nothing is pushed');
  assert.ok(fixture.gh.labels.has(NEEDS_HUMAN), "the person's label stays on");
});
