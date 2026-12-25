// A request too long for its comment: gg run prints it whole, and the comment names the file that keeps it (#774 Q3 A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as decisionReply from '../support/decision-reply.ts';
import * as golden from '../support/golden.ts';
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

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg run prints whole a request whose template fences a long text, which its comment cuts (#774 D4 A)', async (t) => {
  const text = decisionReply.numberedLines(60).join('\n');
  const fixture = ownerBatchFlow.ticketRun(t, ownerBatchFlow.reviewed(1, { items: [{ id: 'R1', text }] }));
  (fixture.options.config.files as unknown as Record<string, Record<string, unknown>>).repository!['batch.md'] =
    golden.sourceFile('### The batch\n{{#inputs.items}}\n\n```\n{{text}}\n```\n{{/inputs.items}}\n\n{{marker}}\n');
  const { result, printed } = await ownerBatchFlow.ran(fixture);
  assert.equal(result?.outcome, 'pending', JSON.stringify(result));
  assert.ok(printed.includes(text), 'the request is printed whole');
  const [batch] = ownerBatchFlow.batches(fixture);
  assert.ok(!batch!.includes(text), 'its comment cuts the text');
  assert.ok(keptText.keptText(batch!, fixture.commonDir).includes(text), 'the file it names keeps the text whole');
});

// gg ends the first line of its own fence with a hidden character in the comment it saves, and an Agent can write one.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg run prints a request, posts it and keeps it without the character gg signs its fences with (#774 D6 A)', async (t) => {
  const sign = '\u2063';
  const text = decisionReply.numberedLines(60).join('\n');
  const items = [{ id: 'R1', text: `${sign}${text}` }];
  const fixture = ownerBatchFlow.ticketRun(t, ownerBatchFlow.reviewed(1, { items }));
  (fixture.options.config.files as unknown as Record<string, Record<string, unknown>>).repository!['batch.md'] =
    golden.sourceFile('### The batch\n{{#inputs.items}}\n\n```\n{{text}}\n```\n{{/inputs.items}}\n\n{{marker}}\n');
  const { printed } = await ownerBatchFlow.ran(fixture);
  const [batch] = ownerBatchFlow.batches(fixture);
  const texts = { printed, posted: batch!, kept: keptText.keptText(batch!, fixture.commonDir) };
  assert.ok(printed.includes(text) && texts.kept.includes(text), 'the request is printed and kept whole');
  assert.deepEqual(
    Object.entries(texts).flatMap(([name, given]) => (given.includes(sign) ? [name] : [])),
    [],
  );
});
