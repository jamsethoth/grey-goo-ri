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

const rowsOf = (commonDir: string, ticket = TICKET) => ({
  current: caseDatabase.savedJson(commonDir, 'ticket', ticket),
  abandoned: caseDatabase.savedJson(commonDir, 'abandoned', ticket),
});

// Ticket 7 with its seeded Execution abandoned and, with `newer`, a newer one current and labelled in progress. A
// corruption given is planted in that record's row.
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
  caseDatabase.keepAsAbandoned(commonDir, TICKET);
  if (newer) record.save({ ...executionRecord, execution: NEWER });
  else fake.labels.delete(IN_PROGRESS);
  if (newerAs) corruptRecords.plant(commonDir, TICKET, newerAs);
  return { ...seeded, first: executionRecord.execution, rows: rowsOf(commonDir) };
}

test('gg work restore brings back the abandoned record as it was and says how to go on', async (t) => {
  const { commonDir, fake, options, first, rows } = abandonedTicket(t);
  fake.labels.add('bug');
  const text = await work.restore(options);
  assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned, abandoned: undefined });
  assert.deepEqual([...fake.labels], ['bug'], "the Ticket's labels stay as they are");
  assert.equal(
    text,
    `gg work restore brought back Execution ${first} of Flow gone, active at red. gg run 7 --flow gone continues it.\n`,
  );
});

// #818, Q3 A: the newer record is not lost, so a person who restored by mistake restores again.
test('gg work restore swaps the abandoned record with a newer one, and a second restore swaps them back', async (t) => {
  const { commonDir, fake, options, first, rows } = abandonedTicket(t, { newer: true });
  const text = await work.restore(options);
  assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned, abandoned: rows.current });
  assert.deepEqual([...fake.labels], [], "the newer Execution's State Label goes");
  assert.equal(
    text,
    `gg work restore marked as abandoned Execution ${NEWER} and removed the ${IN_PROGRESS} label; it brought back ` +
      `Execution ${first} of Flow gone, active at red. gg run 7 --flow gone continues it; gg work restore 7 swaps ` +
      'the two again.\n',
  );
  const again = await work.restore(options);
  assert.deepEqual(rowsOf(commonDir), rows);
  assert.ok(
    again.startsWith(`gg work restore marked as abandoned Execution ${first}; it brought back Execution ${NEWER} `),
    again,
  );
});

// Restore reads only the record it brings back (#818, Q4 A).
test('gg work restore swaps the abandoned record with a current one gg cannot read', async (t) => {
  for (const newerAs of corruptRecords.CORRUPTIONS) {
    const { commonDir, options, first, rows } = abandonedTicket(t, { newer: true, newerAs });
    const text = await work.restore(options).catch(String);
    assert.equal(
      text,
      `gg work restore marked as abandoned the current Execution Record, which could not be read ` +
        `(${newerAs.reason}), and removed the ${IN_PROGRESS} label; it brought back Execution ${first} of Flow gone, ` +
        'active at red. gg run 7 --flow gone continues it; gg work restore 7 swaps ' +
        'the two again once gg can read the abandoned one.\n',
      newerAs.name,
    );
    assert.deepEqual(rowsOf(commonDir), { current: rows.abandoned, abandoned: rows.current }, newerAs.name);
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
  await work.restore(options);
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits on the clock between its reads, and no longer');
  assert.deepEqual(rowsOf(ticket.commonDir), { current: ticket.rows.abandoned, abandoned: ticket.rows.current });
});

test('gg work restore keeps both records when GitHub still shows a removed label at the end of the wait', async (t) => {
  const ticket = abandonedTicket(t, { newer: true });
  const { watched, options } = outOfDate(ticket, Infinity);
  await assert.rejects(work.restore(options), {
    message:
      `GitHub still shows ${IN_PROGRESS} on #7, 7 s after gg removed it: GitHub's answer is out of date, or someone ` +
      'set the label again; Ticket 7 is not restored. Run gg work restore again to retry.',
  });
  assert.deepEqual(watched.waits, [1000, 2000, 4000]);
  assert.deepEqual(rowsOf(ticket.commonDir), ticket.rows);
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
