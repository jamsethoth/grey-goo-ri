import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as abandonableTicket from '../support/abandonable-ticket.ts';

const { TICKET } = abandonableTicket;
const AWAIT = 'gg:await:owner-questions';

// #545 was abandoned while it waited at a Vertex for a Decision, and its Await Label stayed behind (#690): the
// Approval Request it stands for lives in the row abandon deletes.
test('gg work abandon of a Ticket waiting for a Decision removes its Await Label and names it', async (t) => {
  const work = await import('../../lib/work.ts');
  const record = await import('../../lib/record.ts');
  const { commonDir, worktree, fake, options } = abandonableTicket.seed(t);
  fake.labels.add(AWAIT);
  const text = await work.abandon(options);
  assert.equal(record.load(commonDir, 'ticket', TICKET), null, 'the row is deleted');
  assert.deepEqual([...fake.labels], [], 'no Await Label is left without an Execution behind it');
  assert.equal(
    text,
    'gg work abandon deleted Execution Record ticket-7 of Flow gone and removed the gg:state:in-progress, ' +
      `${AWAIT} labels; its Events, its worktree ${worktree} and its branch ticket/7-add are kept. ` +
      'gg run 7 --flow <name> starts a new Execution on that branch.\n',
  );
});

// An Await Label left with no record behind it says a request stands that does not, so a failed removal keeps the row,
// as a failed State Label removal does.
test('gg work abandon keeps the record when its Await Label cannot be removed', async (t) => {
  const work = await import('../../lib/work.ts');
  const record = await import('../../lib/record.ts');
  const { commonDir, fake, options } = abandonableTicket.seed(t);
  fake.labels.add(AWAIT);
  const removesAwait = (args: string[]) => args[0] === 'issue' && args[1] === 'edit' && args.includes(AWAIT);
  fake.fail({ matches: removesAwait, status: 502 });
  await assert.rejects(work.abandon(options), /label update .* failed: .*; Execution Record ticket-7 is kept$/);
  assert.ok(record.load(commonDir, 'ticket', TICKET), 'the record is kept');
  assert.ok(fake.labels.has(AWAIT), 'the Await Label is kept');
});
