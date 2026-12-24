// A request too long for its comment: gg run prints it whole, and the comment names the file that keeps it (#774 Q3 A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as decisionReply from '../support/decision-reply.ts';
import * as keptText from '../support/kept-text.ts';
import * as ownerBatchFlow from '../support/owner-batch-flow.ts';

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg run prints whole a batch whose comment was cut, and the comment names the file that keeps it (#774)', async (t) => {
  const text = decisionReply.numberedLines(3000).join('\n');
  const fixture = ownerBatchFlow.ticketRun(t, ownerBatchFlow.reviewed(1, { items: [{ id: 'R1', text }] }));
  const { result, printed } = await ownerBatchFlow.ran(fixture);
  assert.equal(result?.outcome, 'pending', JSON.stringify(result));
  assert.ok(printed.includes(text), 'the batch is printed whole');
  const [batch, ...others] = ownerBatchFlow.batches(fixture);
  assert.deepEqual(others, [], 'one batch is posted');
  const bytes = Buffer.byteLength(batch!);
  assert.ok(bytes <= 262_144, `the batch is posted at ${bytes} bytes`);
  assert.ok(keptText.keptText(batch!, fixture.commonDir).includes(text), 'the file it names keeps the batch whole');
});
