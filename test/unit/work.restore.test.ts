import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as github from '../../lib/github.ts';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as corruptRecords from '../support/corrupt-records.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as golden from '../support/golden.ts';
import * as goldenRun from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import * as outOfDateReads from '../support/out-of-date-reads.ts';
import type * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const { TICKET, IN_PROGRESS } = abandonableTicket;
const NEWER = '7.newer';
const UNREADABLE = '7.corrupt';

const rowsOf = (commonDir: string, ticket = TICKET) => ({
  current: caseDatabase.savedJson(commonDir, 'ticket', ticket),
  abandoned: caseDatabase.abandonedJson(commonDir, ticket),
});

// What gg work restore prints, or the error it throws as text, so a case compares either with the text it expects.
const restoreText = (options: work.RestoreOptions) => work.restore(options).catch(String);

// Ticket 7 with its seeded Execution abandoned and, with `newer`, a newer one current and labelled in progress. A
// corruption given is planted in that record's row, whose id is then `7.corrupt`: `first` and `last` are the ids the
// abandoned record and the current one are kept under.
function abandonedTicket(
  t: TestContext,
  {
    newer = false,
    abandonedAs,
    newerAs,
  }: { newer?: boolean; abandonedAs?: corruptRecords.Corruption; newerAs?: corruptRecords.Corruption } = {},
) {
  const seeded = abandonableTicket.seed(t);
  const { commonDir, fake } = seeded;
  const executionRecord = record.load(commonDir, 'ticket', TICKET)!;
  if (abandonedAs) corruptRecords.plant(commonDir, TICKET, abandonedAs);
  const first = abandonedAs ? UNREADABLE : executionRecord.execution;
  caseDatabase.keepAsAbandoned(commonDir, TICKET, first);
  if (newer) record.save({ ...executionRecord, execution: NEWER });
  else fake.labels.delete(IN_PROGRESS);
  if (newerAs) corruptRecords.plant(commonDir, TICKET, newerAs);
  return { ...seeded, executionRecord, first, last: newerAs ? UNREADABLE : NEWER, rows: rowsOf(commonDir) };
}

test('gg work restore brings back the abandoned record as it was and says how to go on', async (t) => {
  const { commonDir, fake, options, first, rows } = abandonedTicket(t);
  fake.labels.add('bug');
  const text = await restoreText(options);
  assert.equal(
    text,
    `gg work restore brought back Execution ${first} of Flow gone, active at red. gg run 7 --flow gone continues it.\n`,
  );
  assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned[first], abandoned: {} });
  assert.deepEqual([...fake.labels], ['bug'], "the Ticket's labels stay as they are");
});

// #818, Q3 C: the newer record is not lost, so a person who restored by mistake restores again.
test('gg work restore swaps the abandoned record with a newer one, and a second restore swaps them back', async (t) => {
  const { commonDir, fake, options, first, rows } = abandonedTicket(t, { newer: true });
  const text = await restoreText(options);
  assert.equal(
    text,
    `gg work restore marked as abandoned Execution ${NEWER} and removed the ${IN_PROGRESS} label; it brought back ` +
      `Execution ${first} of Flow gone, active at red. gg run 7 --flow gone continues it; gg work restore 7 swaps ` +
      'the two again.\n',
  );
  assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned[first], abandoned: { [NEWER]: rows.current } });
  assert.deepEqual([...fake.labels], [], "the newer Execution's State Label goes");
  const again = await restoreText(options);
  assert.deepEqual(rowsOf(commonDir), rows);
  assert.ok(
    again.startsWith(`gg work restore marked as abandoned Execution ${first}; it brought back Execution ${NEWER} `),
    again,
  );
});

// Restore reads only the record it brings back (#818, Q4 A).
test('gg work restore swaps the abandoned record with a current one gg cannot read', async (t) => {
  for (const newerAs of corruptRecords.CORRUPTIONS) {
    const { commonDir, options, first, last, rows } = abandonedTicket(t, { newer: true, newerAs });
    const text = await restoreText(options);
    assert.equal(
      text,
      `gg work restore marked as abandoned the current Execution Record, which could not be read ` +
        `(${newerAs.reason}), and removed the ${IN_PROGRESS} label; it brought back Execution ${first} of Flow gone, ` +
        'active at red. gg run 7 --flow gone continues it; gg work restore 7 swaps ' +
        'the two again once gg can read the abandoned one.\n',
      newerAs.name,
    );
    const swapped = { current: rows.abandoned[first], abandoned: { [last]: rows.current } };
    assert.deepEqual(rowsOf(commonDir), swapped, newerAs.name);
  }
});

// Ticket 7 with three Executions abandoned in turn by gg work abandon, and the JSON of each record by its id.
async function thriceAbandoned(t: TestContext) {
  const seeded = abandonableTicket.seed(t);
  const { commonDir, options } = seeded;
  const executionRecord = record.load(commonDir, 'ticket', TICKET)!;
  const ids = [executionRecord.execution, '7.second', '7.third'] as const;
  const saved: Record<string, unknown> = {};
  for (const execution of ids) {
    record.save({ ...executionRecord, execution });
    saved[execution] = rowsOf(commonDir).current;
    await work.abandon(options);
  }
  return { ...seeded, executionRecord, ids, saved };
}

// `saved` without the record of `id`.
const without = (saved: Record<string, unknown>, id: string) =>
  Object.fromEntries(Object.entries(saved).filter(([kept]) => kept !== id));

// #818, Q3 C: the first of several abandoned records may be the one that holds the person's answers.
test('gg work restore with an id brings back that record, of three a Ticket keeps', async (t) => {
  for (const index of [0, 1, 2] as const) {
    const { commonDir, options, ids, saved } = await thriceAbandoned(t);
    const execution = ids[index];
    const text = await restoreText({ ...options, execution });
    assert.ok(text.startsWith(`gg work restore brought back Execution ${execution} of Flow gone, `), text);
    assert.deepEqual(rowsOf(commonDir), { current: saved[execution], abandoned: without(saved, execution) });
  }
});

test('gg work restore without an id brings back the last abandoned, not the newest Execution', async (t) => {
  const { commonDir, options, ids, saved } = await thriceAbandoned(t);
  const third = await restoreText(options);
  assert.ok(third.startsWith(`gg work restore brought back Execution ${ids[2]} `), third);
  assert.deepEqual(rowsOf(commonDir), { current: saved[ids[2]], abandoned: without(saved, ids[2]) });
  // The swap abandons the third after the second, and the next abandon the first after both.
  await restoreText({ ...options, execution: ids[0] });
  await work.abandon(options);
  const first = await restoreText(options);
  assert.ok(first.startsWith(`gg work restore brought back Execution ${ids[0]} `), first);
  await restoreText({ ...options, execution: ids[1] });
  assert.deepEqual(rowsOf(commonDir), { current: saved[ids[1]], abandoned: without(saved, ids[1]) });
});

test('gg work restore with an id swaps it with the current one, and one without an id swaps them back', async (t) => {
  const { commonDir, fake, options, executionRecord, ids, saved } = await thriceAbandoned(t);
  record.save({ ...executionRecord, execution: NEWER });
  fake.labels.add(IN_PROGRESS);
  const newer = rowsOf(commonDir).current;
  const text = await restoreText({ ...options, execution: ids[1] });
  assert.equal(
    text,
    `gg work restore marked as abandoned Execution ${NEWER} and removed the ${IN_PROGRESS} label; it brought back ` +
      'Execution 7.second of Flow gone, active at red. gg run 7 --flow gone continues it; gg work restore 7 swaps ' +
      'the two again.\n',
  );
  assert.deepEqual(rowsOf(commonDir), {
    current: saved[ids[1]],
    abandoned: { ...without(saved, ids[1]), [NEWER]: newer },
  });
  await restoreText(options);
  assert.deepEqual(rowsOf(commonDir), { current: newer, abandoned: saved });
});

// A mistyped id must not bring back another record, and the person needs the ids there are.
test('gg work restore refuses an id no abandoned record has, lists those kept and changes nothing', async (t) => {
  const { commonDir, fake, options, executionRecord, ids } = await thriceAbandoned(t);
  record.save({ ...executionRecord, execution: NEWER });
  fake.labels.add(IN_PROGRESS);
  const rows = rowsOf(commonDir);
  // The current Execution's own id is one no abandoned record has.
  for (const execution of ['7.zzzzzz', NEWER, '']) {
    const text = await restoreText({ ...options, execution });
    assert.equal(
      text,
      `Error: Ticket 7 has no abandoned Execution ${execution}; it has 7.third, 7.second, ${ids[0]}`,
      `the id '${execution}'`,
    );
    assert.deepEqual(rowsOf(commonDir), rows);
    assert.deepEqual([...fake.labels], [IN_PROGRESS]);
  }
});

// Once a newer gg can read the row, or a person repaired it, the id abandon printed for it brings it back (#818, Q4 A).
test('gg work restore brings back a record kept as unreadable by its printed id, once gg can read it', async (t) => {
  const { commonDir, options } = abandonableTicket.seed(t);
  const { execution } = record.load(commonDir, 'ticket', TICKET)!;
  const { current } = rowsOf(commonDir);
  caseDatabase.keepAsAbandoned(commonDir, TICKET, UNREADABLE);
  const text = await restoreText({ ...options, execution: UNREADABLE });
  assert.ok(text.startsWith(`gg work restore brought back Execution ${execution} of Flow gone, `), text);
  assert.deepEqual(rowsOf(commonDir), { current, abandoned: {} });
});

// A record gg cannot read is no bar to the others the Ticket keeps (#818, Q3 C).
test('gg work restore brings back an earlier record by its id beside a later one gg cannot read', async (t) => {
  for (const newerAs of corruptRecords.CORRUPTIONS) {
    const { commonDir, options, first, rows } = abandonedTicket(t, { newer: true, newerAs });
    await work.abandon(options);
    const text = await restoreText({ ...options, execution: first });
    assert.ok(text.startsWith(`gg work restore brought back Execution ${first} `), `${newerAs.name}: ${text}`);
    const kept = { current: rows.abandoned[first], abandoned: { [UNREADABLE]: rows.current } };
    assert.deepEqual(rowsOf(commonDir), kept, newerAs.name);
  }
});

// A Ticket has one place for a record gg cannot read (#818, Q3 C), and the person learns what the swap cost them.
test('gg work restore over a current record gg cannot read replaces an earlier such one and says so', async (t) => {
  const [earlier, later] = corruptRecords.CORRUPTIONS;
  const ticket = abandonedTicket(t, { newer: true, newerAs: earlier! });
  const { commonDir, options, executionRecord, first, rows } = ticket;
  await work.abandon(options);
  record.save({ ...executionRecord, execution: '7.third' });
  corruptRecords.plant(commonDir, TICKET, later!);
  const { current } = rowsOf(commonDir);
  const text = await restoreText({ ...options, execution: first });
  assert.ok(text.includes(`(${later!.reason}); it brought back `), `no comma left with no label removed: ${text}`);
  assert.ok(
    text.endsWith(
      '; gg work restore 7 swaps the two again once gg can read the abandoned one. ' +
        "The record just marked abandoned replaces the Ticket's earlier one kept as 7.corrupt, which is gone.\n",
    ),
    text,
  );
  assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned[first], abandoned: { [UNREADABLE]: current } });
});

// The person learns which records they can still ask for by id (#818, Q3 C).
test('gg work restore of a record gg cannot read names the others the Ticket keeps', async (t) => {
  for (const newerAs of corruptRecords.CORRUPTIONS) {
    const { commonDir, options, executionRecord, first } = abandonedTicket(t, { newer: true });
    await work.abandon(options);
    record.save({ ...executionRecord, execution: '7.third' });
    corruptRecords.plant(commonDir, TICKET, newerAs);
    await work.abandon(options);
    for (const execution of [undefined, UNREADABLE])
      await assert.rejects(
        work.restore({ ...options, execution }),
        {
          message:
            `the abandoned Execution Record of Ticket 7 could not be read (${newerAs.reason}); it is kept; ` +
            `gg work restore 7 <Execution id> can bring back ${NEWER}, ${first}`,
        },
        newerAs.name,
      );
  }
});

// A person who asks for a record gg cannot give back keeps what the Ticket has, whether or not a newer one is current.
for (const newer of [false, true]) {
  const beside = newer ? 'beside a current one' : 'with no current one';
  test(`gg work restore refuses an abandoned record gg cannot read, ${beside}, and changes nothing`, async (t) => {
    for (const abandonedAs of corruptRecords.CORRUPTIONS) {
      const { commonDir, fake, options, rows } = abandonedTicket(t, { newer, abandonedAs });
      const carried = [...fake.labels];
      await assert.rejects(
        work.restore(options),
        {
          message: `the abandoned Execution Record of Ticket 7 could not be read (${abandonedAs.reason}); it is kept`,
        },
        abandonedAs.name,
      );
      assert.deepEqual(rowsOf(commonDir), rows, abandonedAs.name);
      assert.deepEqual([...fake.labels], carried, abandonedAs.name);
    }
  });
}

test('gg work restore of a Ticket with no abandoned record says so and changes nothing', async (t) => {
  const { commonDir, fake, options } = abandonableTicket.seed(t);
  const refusal = { message: 'Ticket 7 has no abandoned Execution Record to restore' };
  const rows = rowsOf(commonDir);
  await assert.rejects(work.restore(options), refusal, 'with a current record');
  await assert.rejects(work.restore({ ...options, execution: NEWER }), refusal, 'with an id given');
  assert.deepEqual(rowsOf(commonDir), rows);
  assert.deepEqual([...fake.labels], [IN_PROGRESS]);
  caseDatabase.deleteRecord(commonDir, TICKET);
  await assert.rejects(work.restore(options), refusal, 'with no record at all');
  assert.deepEqual([...fake.labels], [IN_PROGRESS]);
});

test('gg work restore refuses while the ticket lock is held, and changes nothing', async (t) => {
  const { commonDir, fake, options, rows } = abandonedTicket(t, { newer: true });
  const held = await locks.tryAcquire(commonDir, `ticket-${TICKET}`);
  assert.ok(held, 'the case holds the ticket lock');
  try {
    await assert.rejects(work.restore(options), {
      message: 'another process holds the ticket-7 lock, so Ticket 7 may be running; restore it once that process ends',
    });
  } finally {
    // Before the temp directory goes: Windows will not remove an open lock file.
    await locks.release(held);
  }
  assert.deepEqual(rowsOf(commonDir), rows);
  assert.deepEqual([...fake.labels], [IN_PROGRESS]);
});

// Only gg init creates the State Database (#150); the lock would leave its file behind.
test('gg work restore refuses a missing State Database before it takes the ticket lock', async (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-work-');
  const fake = fakeGh.fakeGh({ branch: 'ticket/7-add', ticket: TICKET });
  const options = { ticket: TICKET, commonDir, cwd: commonDir, labelPrefix: 'gg', gh: github.createGh(fake.gh), locks };
  await assert.rejects(work.restore(options), {
    message: `no State Database at ${join(commonDir, 'gg', 'gg.db')}: run gg init`,
  });
  assert.equal(existsSync(join(commonDir, 'gg')), false, 'no gg directory: no lock file and no database');
  assert.deepEqual(fake.calls, [], 'no gh call');
});

// The newer Execution's labels on the restored record would read as its own, so both records stay until they are gone.
test('gg work restore keeps both records when the labels cannot be removed', async (t) => {
  const { commonDir, fake, options, rows } = abandonedTicket(t, { newer: true });
  fake.fail({ matches: (args) => args[0] === 'issue' && args[1] === 'edit', status: 502 });
  await assert.rejects(work.restore(options), /label update .* failed: .*; Ticket 7 is not restored$/);
  assert.deepEqual(rowsOf(commonDir), rows);
  assert.deepEqual([...fake.labels], [IN_PROGRESS]);
});

// `ticket`'s options with GitHub's first `stale` reads after the removal out of date, on a clock that only counts.
function outOfDate({ fake, options }: ReturnType<typeof abandonedTicket>, stale: number) {
  const clock = { now: () => 0, sleep: async () => {}, every: () => () => {} };
  const fixture = { gh: fake, clock, options: { deps: { gh: options.gh } } };
  const watched = outOfDateReads.answer(fixture, { stale });
  return { watched, options: { ...options, clock, gh: fixture.options.deps.gh } };
}

// The restored record holds no intent for the newer Execution's labels, so a gg run on GitHub's out-of-date answer
// would read its needs-human as a person's and abandon the Ticket; restore waits as gg work resume does (#663).
test("gg work restore waits while the first 3 of GitHub's reads still show a removed label", async (t) => {
  const ticket = abandonedTicket(t, { newer: true });
  const { watched, options } = outOfDate(ticket, 3);
  await restoreText(options);
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits on the clock between its reads, and no longer');
  const { first, last, rows } = ticket;
  assert.deepEqual(rowsOf(ticket.commonDir), { current: rows.abandoned[first], abandoned: { [last]: rows.current } });
});

test('gg work restore keeps both records when GitHub still shows a removed label at the end of the wait', async (t) => {
  // The retry names the record asked for or, with no id given, the last abandoned.
  for (const asked of ['first', undefined] as const) {
    const ticket = abandonedTicket(t, { newer: true });
    await work.abandon(ticket.options);
    record.save({ ...ticket.executionRecord, execution: '7.third' });
    for (const label of [IN_PROGRESS, 'gg:await:approve']) ticket.fake.labels.add(label);
    const rows = rowsOf(ticket.commonDir);
    const { watched, options } = outOfDate(ticket, Infinity);
    await assert.rejects(work.restore({ ...options, execution: asked && ticket.first }), {
      message:
        `GitHub still shows ${IN_PROGRESS}, gg:await:approve on #7, 7 s after gg removed it: GitHub's answer is ` +
        'out of date, or someone set the label again; Ticket 7 is not restored. Run gg work restore 7 ' +
        `${asked ? ticket.first : NEWER} again to retry.`,
    });
    assert.deepEqual(watched.waits, [1000, 2000, 4000]);
    assert.deepEqual(rowsOf(ticket.commonDir), rows);
  }
});

const RED = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });

// Ticket 15 as #784 was abandoned: its first Approval Request answered `rejected`, green reworked, and a second request
// open. `responses` is what the fake harness answers from, which a case may change before a later Run.
async function answeredOnce(t: TestContext) {
  const responses: Record<string, unknown> = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 2, action: 'green' })]: goldenRun.greenWrites({
      'lib/add.mjs': `// Reworked.\n${goldenRun.RIGHT_ADD}`,
    }),
  };
  const fixture = await stoppedTicket.waitingForApproval(t, undefined, {
    responses: responses as golden.GoldenOptions['responses'],
  });
  fixture.gh.humanAddsLabel(approvalFlow.REJECTED_LABEL, approvalFlow.OWNER);
  await run.runTarget(fixture.options);
  const { cursor, approvalRequest } = executionReads.loadTicket(fixture);
  assert.deepEqual([cursor.vertex, cursor.visit], ['approve', 2], 'the second request is open');
  assert.ok(approvalRequest);
  return { fixture, responses };
}

const workOptions = (fixture: runFixture.RunFixture) => ({
  ticket: golden.TICKET,
  commonDir: fixture.commonDir,
  cwd: fixture.mainRoot,
  labelPrefix: 'gg',
  gh: fixture.options.deps.gh,
  locks,
  clock: fixture.clock,
});

// The Decisions the record holds, by Visit of approve.
const decisions = (fixture: runFixture.RunFixture) =>
  executionReads
    .loadTicket(fixture)
    .outputs.filter(({ action }) => action === 'ask')
    .map(({ visit, value }) => [visit, value.decision?.outcome]);

// The restored Execution waits at the request it was abandoned at, with its first answer settled, and the answer to
// that request ends it, with no Agent called.
async function assertGoesOn(fixture: runFixture.RunFixture) {
  const calls = fixture.harness.calls.length;
  await run.runTarget(fixture.options);
  const { cursor } = executionReads.loadTicket(fixture);
  assert.deepEqual([cursor.vertex, cursor.visit], ['approve', 2], 'gg run waits at the same Visit');
  assert.deepEqual(decisions(fixture), [[1, 'rejected']], 'the first answer is still settled');
  fixture.gh.humanAddsLabel(approvalFlow.APPROVED_LABEL, approvalFlow.OWNER);
  const [result] = await run.runTarget(fixture.options);
  assert.equal(result?.outcome, 'ready-for-qa', String(result?.error));
  assert.equal(fixture.harness.calls.length, calls, 'no Agent is called');
}

test('a Ticket abandoned at an Approval Request goes on from it after gg work restore', async (t) => {
  const { fixture } = await answeredOnce(t);
  const saved = fixture.loadRow();
  await work.abandon(workOptions(fixture));
  await work.restore(workOptions(fixture));
  assert.equal(fixture.loadRow(), saved, 'the record is current again');
  await assertGoesOn(fixture);
});

test('a Ticket restored over a newer Execution that stopped goes on from its Approval Request', async (t) => {
  const { fixture, responses } = await answeredOnce(t);
  const saved = fixture.loadRow();
  await work.abandon(workOptions(fixture));
  delete responses[RED];
  const [newer] = await run.runTarget(fixture.options);
  assert.equal(newer?.fault, true, 'the newer Execution faults in red');
  await work.restore(workOptions(fixture));
  assert.equal(fixture.loadRow(), saved, 'the first record is current again');
  await assertGoesOn(fixture);
});
