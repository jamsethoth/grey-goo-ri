// A Decision's end as its report finds it: a record whose Terminal Reason a Decision decided, and the comment its
// stop's detail, the approver's reply, is posted in (#499).
import type { TestContext } from 'node:test';
import * as labels from '../../lib/labels.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import type * as visit from '../../lib/visit.ts';
import * as executionContext from './execution-context.ts';

// The label line a reply's detail starts with, under the approver's login.
export const REPLY_LABEL = 'Reply from the-owner:';
// The 995 characters that follow a numbered line's number and space.
export const FILL = 'x'.repeat(995);
// `count` lines of a reply, each 999 characters: its number from 000, a space, then FILL.
export const numberedLines = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${String(index).padStart(3, '0')} ${FILL}`);

// The comment of a stop at needs-human with `detail`, reported for a Decision's Terminal Reason or for `rule`, its
// public text redacted by `redact` when given.
export async function detailComment(
  t: TestContext,
  detail: string,
  {
    rule = { table: 'fixed', row: 'decision' },
    redact,
  }: { rule?: visit.RuleIdentity | null; redact?: (text: string) => string } = {},
): Promise<string> {
  const { context, executionRecord, fakeGh } = await executionContext.executionContext(t);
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
