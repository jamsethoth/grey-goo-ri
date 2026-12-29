import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as record from '../../lib/record.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import * as caseDatabase from '../support/case-database.ts';

const { TICKET } = abandonableTicket;
const AWAIT = 'gg:await:owner-questions';

// #545 was abandoned while it waited at a Vertex for a Decision, and its Await Label stayed behind (#690): the
// Approval Request it stands for lives in the record abandon sets aside.
test('gg work abandon of a Ticket waiting for a Decision removes its Await Label and names it', async (t) => {
  const { commonDir, worktree, fake, options } = abandonableTicket.seed(t);
  fake.labels.add(AWAIT);
  const text = await work.abandon(options);
  assert.equal(record.load(commonDir, 'ticket', TICKET), null, 'the Ticket has no current record');
  assert.deepEqual([...fake.labels], [], 'no Await Label is left without an Execution behind it');
  assert.equal(
    text,
    'gg work abandon marked as abandoned Execution Record ticket-7 of Flow gone and removed the ' +
      `gg:state:in-progress, ${AWAIT} labels; the record, its Events, its worktree ${worktree} and its branch ` +
      'ticket/7-add are kept. gg run 7 --flow <name> starts a new Execution on that branch; gg work restore 7 brings ' +
      'this record back.\n',
  );
});

// A Ticket keeps one abandoned record (#818, Q3 A), so the person learns that this abandon cost them the earlier one.
test('gg work abandon of a second Execution replaces the abandoned record and says so', async (t) => {
  const { commonDir, options } = abandonableTicket.seed(t);
  const seeded = record.load(commonDir, 'ticket', TICKET)!;
  await work.abandon(options);
  record.save({ ...seeded, execution: '7.newer' });
  const newer = caseDatabase.savedJson(commonDir, 'ticket', TICKET);
  const text = await work.abandon(options);
  assert.equal(caseDatabase.savedJson(commonDir, 'abandoned', TICKET), newer, 'the newer record is the one kept');
  assert.ok(
    text.endsWith(
      " gg work restore 7 brings this record back. It replaces the Ticket's earlier abandoned record, which is gone.\n",
    ),
    text,
  );
});

test('gg work abandon of a Ticket already abandoned says it has no record and keeps the abandoned one', async (t) => {
  const { commonDir, options } = abandonableTicket.seed(t);
  const saved = caseDatabase.savedJson(commonDir, 'ticket', TICKET);
  await work.abandon(options);
  await assert.rejects(work.abandon(options), { message: 'Ticket 7 has no Execution Record to abandon' });
  assert.equal(caseDatabase.savedJson(commonDir, 'abandoned', TICKET), saved);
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
