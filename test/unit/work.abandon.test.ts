import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as record from '../../lib/record.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as corruptRecords from '../support/corrupt-records.ts';

const { TICKET } = abandonableTicket;
const AWAIT = 'gg:await:owner-questions';

// #545 was abandoned while it waited at a Vertex for a Decision, and its Await Label stayed behind (#690): the
// Approval Request it stands for lives in the record abandon sets aside.
test('gg work abandon of a Ticket waiting for a Decision removes its Await Label and names it', async (t) => {
  const { commonDir, worktree, fake, options } = abandonableTicket.seed(t);
  fake.labels.add(AWAIT);
  const { execution } = record.load(commonDir, 'ticket', TICKET)!;
  const text = await work.abandon(options);
  assert.equal(record.load(commonDir, 'ticket', TICKET), null, 'the Ticket has no current record');
  assert.deepEqual([...fake.labels], [], 'no Await Label is left without an Execution behind it');
  assert.equal(
    text,
    'gg work abandon marked as abandoned Execution Record ticket-7 of Flow gone and removed the ' +
      `gg:state:in-progress, ${AWAIT} labels; the record, its Events, its worktree ${worktree} and its branch ` +
      'ticket/7-add are kept. gg run 7 --flow <name> starts a new Execution on that branch; gg work ' +
      `restore 7 ${execution} brings this record back.\n`,
  );
});

// A Ticket keeps every abandoned record (#818, Q3 C), and each text gives the command that brings that one back.
test('gg work abandon of a second and a third Execution keeps each record and names its restore command', async (t) => {
  const { commonDir, options } = abandonableTicket.seed(t);
  const seeded = record.load(commonDir, 'ticket', TICKET)!;
  const saved: Record<string, unknown> = {};
  for (const execution of [seeded.execution, '7.second', '7.third']) {
    record.save({ ...seeded, execution });
    saved[execution] = caseDatabase.savedJson(commonDir, 'ticket', TICKET);
    const text = await work.abandon(options);
    assert.deepEqual(caseDatabase.abandonedJson(commonDir, TICKET), saved, `${execution} is kept beside the earlier`);
    assert.ok(text.endsWith(`; gg work restore 7 ${execution} brings this record back.\n`), text);
  }
});

// gg cannot read the id of a record it cannot read, so a Ticket has one place for such a record (#818, Q3 C). The
// person learns that this abandon cost them the earlier one.
test('gg work abandon of a second record gg cannot read replaces the first alone and says so', async (t) => {
  const [first, second] = corruptRecords.CORRUPTIONS;
  const { commonDir, options } = abandonableTicket.seed(t);
  const seeded = record.load(commonDir, 'ticket', TICKET)!;
  const current = () => caseDatabase.savedJson(commonDir, 'ticket', TICKET);
  const readable = current();
  await work.abandon(options);
  record.save({ ...seeded, execution: '7.second' });
  corruptRecords.plant(commonDir, TICKET, first!);
  const text = await work.abandon(options);
  assert.ok(text.endsWith('; gg work restore 7 7.corrupt brings this record back once gg can read it.\n'), text);
  record.save({ ...seeded, execution: '7.third' });
  corruptRecords.plant(commonDir, TICKET, second!);
  const last = current();
  const replacing = await work.abandon(options);
  assert.deepEqual(caseDatabase.abandonedJson(commonDir, TICKET), {
    [seeded.execution]: readable,
    '7.corrupt': last,
  });
  assert.ok(
    replacing.endsWith(
      '; gg work restore 7 7.corrupt brings this record back once gg can read it. ' +
        "The record just marked abandoned replaces the Ticket's earlier one kept as 7.corrupt, which is gone.\n",
    ),
    replacing,
  );
});

test('gg work abandon of a Ticket already abandoned says it has no record and keeps the abandoned one', async (t) => {
  const { commonDir, options } = abandonableTicket.seed(t);
  const { execution } = record.load(commonDir, 'ticket', TICKET)!;
  const saved = caseDatabase.savedJson(commonDir, 'ticket', TICKET);
  await work.abandon(options);
  await assert.rejects(work.abandon(options), { message: 'Ticket 7 has no Execution Record to abandon' });
  assert.deepEqual(caseDatabase.abandonedJson(commonDir, TICKET), { [execution]: saved });
});

// An Await Label left with no record behind it says a request stands that does not, so a failed removal keeps the row,
// as a failed State Label removal does.
test('gg work abandon keeps the record when its Await Label cannot be removed', async (t) => {
  const { commonDir, fake, options } = abandonableTicket.seed(t);
  fake.labels.add(AWAIT);
  const removesAwait = (args: string[]) => args[0] === 'issue' && args[1] === 'edit' && args.includes(AWAIT);
  fake.fail({ matches: removesAwait, status: 502 });
  await assert.rejects(work.abandon(options), /label update .* failed: .*; Execution Record ticket-7 is kept$/);
  assert.ok(record.load(commonDir, 'ticket', TICKET), 'the record is kept');
  assert.ok(fake.labels.has(AWAIT), 'the Await Label is kept');
});
