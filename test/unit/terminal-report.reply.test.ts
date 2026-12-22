// A Decision's reply in its end comment: posted whole up to 60,000 characters, counted after redaction, and past that
// cut to its first whole lines (#499).
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as labels from '../../lib/labels.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import type * as visit from '../../lib/visit.ts';
import * as support from '../support/execution-context.ts';

// A Decision's reply as its end's stop carries it: the label line, then the reply's lines, each 999 characters.
const REPLY_LABEL = 'Reply from the-owner:';
const replyLines = (count: number) =>
  Array.from({ length: count }, (_, index) => `${String(index).padStart(3, '0')} ${'x'.repeat(995)}`);
const MORE_IN_COMMENTS = `the approver's comments on #${support.TICKET} after gg's request hold them all`;

type Redact = (text: string) => string;
const fenced = (text: string) => `\`\`\`\n${text}\n\`\`\``;
// Enough of a comment to see what it kept, without printing 60,000 characters.
const ends = (body: string) => `${body.slice(0, 200)} ... ${body.slice(-1200)}`;

// The comment of a stop at needs-human with `detail`, reported for a Decision's Terminal Reason or for `rule`.
async function detailComment(
  t: TestContext,
  detail: string,
  { rule = { table: 'fixed', row: 'decision' }, redact }: { rule?: visit.RuleIdentity | null; redact?: Redact } = {},
) {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  executionRecord.terminalReason = {
    decidedBy: { vertex: 'approve', visit: 1, action: 'ask', recovery: 0 },
    outcome: 'rejected',
    rule,
    text: 'The Decision at approve was rejected.',
  };
  if (redact) Object.assign(context, { publicText: redact });
  await terminalReport.report(context, labels.NEEDS_HUMAN, { outcome: 'rejected', detail });
  return fakeGh.comments[0]!.body;
}

test("a Decision's end comment posts a reply of up to 60,000 characters whole, every line (#499)", async (t) => {
  const detail = [REPLY_LABEL, ...replyLines(59), 'y'.repeat(978)].join('\n');
  assert.equal(detail.length, 60_000);
  const body = await detailComment(t, detail);
  assert.ok(body.includes(fenced(detail)), ends(body));
});

test("a Decision's reply is measured against 60,000 characters after redaction (#499)", async (t) => {
  const directory = '/a/very/long/local/directory';
  // Raw, the label and 59 lines are 60,732 characters; redacted, 59,493.
  const detail = [REPLY_LABEL, ...replyLines(59).map((line) => `${directory}/${line}`)].join('\n');
  const redacted = detail.replaceAll(directory, '[local]');
  assert.deepEqual([detail.length > 60_000, redacted.length <= 60_000], [true, true]);
  const body = await detailComment(t, detail, { redact: (text) => text.replaceAll(directory, '[local]') });
  assert.ok(body.includes(fenced(redacted)), ends(body));
});

// The label line is first, so the head-kept cut always keeps it.
test('a reply past 60,000 characters keeps its first whole lines and says where the rest are (#499)', async (t) => {
  const detail = [REPLY_LABEL, ...replyLines(70)].join('\n');
  const body = await detailComment(t, detail);
  // The label and 59 lines are 59,021 characters, and one more line would pass 59,800.
  const kept = [REPLY_LABEL, ...replyLines(59), `and 11 more lines; ${MORE_IN_COMMENTS}`].join('\n');
  assert.ok(body.includes(fenced(kept)), ends(body));

  const oneLine = await detailComment(t, `${'x'.repeat(70_000)}\nits second line`);
  assert.ok(
    oneLine.includes(fenced(`${'x'.repeat(59_700)}...\nand 1 more lines; ${MORE_IN_COMMENTS}`)),
    'a first line too long to fit keeps its first 59,700 characters',
  );

  // Every other detail keeps the cut to its last 3,000 characters.
  const other = await detailComment(t, detail, { rule: { table: 'failed', row: 1 } });
  assert.ok(other.includes(fenced(replyLines(70).slice(-3).join('\n'))), other.slice(-3200));
});
