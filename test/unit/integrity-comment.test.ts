import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as eventRead from '../../lib/event-read.ts';
import type * as events from '../../lib/events.ts';
import * as integrityComment from '../../lib/integrity-comment.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import * as support from '../support/execution-context.ts';
import * as surfaceWords from '../support/surface-words.ts';

const IDENTITY = { vertex: 'reviewer', visit: 1, action: 'review', recovery: 0 };
const RECORD = { commonDir: '/repo/.git', execution: 'execution-1', worktree: '/repo' };

test("a refused Event row is passed over, and the deciding Action's violations still make the detail (#670)", () => {
  const deciding = {
    type: 'action',
    ...IDENTITY,
    attempt: 1,
    integrityViolations: [{ worktree: '/repo', surface: 'protected', before: null, after: ['AGENTS.md'] }],
  } as unknown as events.ReadEvent;
  const database = {
    executionEvents: (
      _commonDir: string,
      _execution: string,
      onRefused?: (err: eventRead.EventCorruptError) => void,
    ) => {
      // As eventRead.checkedRows does: a refused row throws unless the reader passes a handler.
      const refused = new eventRead.EventCorruptError(7, 'action', 'unreadable JSON', '{');
      if (!onRefused) throw refused;
      onRefused(refused);
      return [deciding];
    },
  };

  const detail = integrityComment.violationsDetail({ record: RECORD, database }, IDENTITY, 1);

  assert.equal(detail, `${surfaceWords.SURFACE_WORDS.protected}: AGENTS.md`);
});

const committedTests = (count: number) =>
  Array.from({ length: count }, (_, index) => `test/unit/file-${String(index).padStart(4, '0')}.test.ts`);

// The needs-human comment a Terminal posts for an Integrity Violation whose deciding Action's Event records the paths.
async function violationComment(t: TestContext, paths: string[]): Promise<string> {
  const { context, executionRecord, fakeGh } = await support.executionContext(t);
  const rule = { table: 'fixed' as const, row: 'integrity-violation' };
  executionRecord.terminalReason = {
    decidedBy: { hold: null },
    outcome: 'integrity-violation',
    rule,
    text: 'Stopped.',
  };
  const deciding = {
    type: 'action',
    ...IDENTITY,
    attempt: 1,
    integrityViolations: [{ worktree: '/repo', surface: 'committed tests', before: null, after: paths }],
  } as unknown as events.ReadEvent;
  const database = { executionEvents: () => [deciding] };
  const detail = integrityComment.violationsDetail({ record: RECORD, database }, IDENTITY, 1);
  await terminalReport.report(context, 'needs-human', { outcome: 'integrity-violation', detail });
  return fakeGh.comments[0].body;
}

test("a long Integrity Violation's comment names its first and last file (#670)", async (t) => {
  const paths = committedTests(120);
  const body = await violationComment(t, paths);
  assert.ok(body.includes(paths[0]!), 'the first file');
  assert.ok(body.includes(paths.at(-1)!), 'the last file');
});

test('an Integrity Violation past the comment limit keeps its first files and says how many more (#670)', async (t) => {
  const paths = committedTests(2000);
  const body = await violationComment(t, paths);
  assert.ok(body.includes(paths[0]!), 'the first file');
  assert.ok(!body.includes(paths.at(-1)!), 'not the last file');
  assert.match(body, /and \d+ more; the Action's Event keeps the whole list/);
});
