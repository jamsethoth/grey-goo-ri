import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as eventRead from '../../lib/event-read.ts';
import type * as events from '../../lib/events.ts';
import * as integrityComment from '../../lib/integrity-comment.ts';
import * as record from '../../lib/record.ts';
import * as terminal from '../../lib/terminal.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import * as support from '../support/execution-context.ts';
import * as keptText from '../support/kept-text.ts';
import * as surfaceWords from '../support/surface-words.ts';

const IDENTITY = { vertex: 'reviewer', visit: 1, action: 'review', recovery: 0 };
const RECORD = { commonDir: '/repo/.git', execution: 'execution-1', ticket: 15, worktree: '/repo' };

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

  const logged: string[] = [];

  const detail = integrityComment.violationsDetail(
    { record: RECORD, database, log: (line) => logged.push(line) },
    IDENTITY,
    1,
  );

  assert.equal(detail, `${surfaceWords.SURFACE_WORDS.protected}: AGENTS.md`);
  const refused = new eventRead.EventCorruptError(7, 'action', 'unreadable JSON', '{');
  assert.deepEqual(logged, [`#15 integrity violation: skipped ${refused.message}`]);
});

const committedTests = (count: number) =>
  Array.from({ length: count }, (_, index) => `test/unit/file-${String(index).padStart(4, '0')}.test.ts`);

const violationDetail = (paths: string[], surface = 'committed tests') => {
  const deciding = {
    type: 'action',
    ...IDENTITY,
    attempt: 1,
    integrityViolations: [{ worktree: '/repo', surface, before: null, after: paths }],
  } as unknown as events.ReadEvent;
  const database = { executionEvents: () => [deciding] };
  return integrityComment.violationsDetail({ record: RECORD, database, log: () => undefined }, IDENTITY, 1);
};

test('a surface gg has no words for keeps its code name, in the reason and the list (#670)', () => {
  assert.equal(integrityComment.surfacesText(['head', 'bogus']), `${surfaceWords.SURFACE_WORDS.head} and bogus`);
  assert.equal(violationDetail(['x.ts'], 'bogus'), 'bogus: x.ts');
});

// The detail is fenced, one file a line, so a line ending in a path would split its line in two.
test('a violated path holding a line ending keeps its one line, quoted as git quotes it (#687)', () => {
  const detail = violationDetail(['a\nb.test.ts', 'say "hi".ts', 'plain.ts'], 'protected');
  assert.deepEqual(detail?.split('\n'), [
    `${surfaceWords.SURFACE_WORDS.protected}: "a\\nb.test.ts"`,
    `${surfaceWords.SURFACE_WORDS.protected}: "say \\"hi\\".ts"`,
    `${surfaceWords.SURFACE_WORDS.protected}: plain.ts`,
  ]);
});

const violationReason = {
  decidedBy: { hold: null },
  outcome: 'integrity-violation',
  rule: { table: 'fixed' as const, row: 'integrity-violation' },
  text: 'Stopped.',
};

// Each comment that carries an Integrity Violation's list: the stop's own, and the fault's when that stop's comment
// fails to post (lib/terminal.ts fault carries the stop's detail). Each with what the file it names keeps.
const CARRIERS = {
  stop: async (t: TestContext, paths: string[]) => {
    const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
    executionRecord.terminalReason = violationReason;
    await terminalReport.report(context, 'needs-human', {
      outcome: 'integrity-violation',
      detail: violationDetail(paths),
    });
    const { body } = fakeGh.comments[0];
    return { body, kept: keptText.keptText(body, commonDir) };
  },
  fault: async (t: TestContext, paths: string[]) => {
    const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
    executionRecord.cursor = record.terminalCursor('needs-human');
    executionRecord.terminalReason = violationReason;
    executionRecord.terminalStop = terminalReport.declaredStop({
      outcome: 'integrity-violation',
      detail: violationDetail(paths),
    });
    await terminal.fault(context, new Error('comment post failed'));
    const { body } = fakeGh.comments[0];
    return { body, kept: keptText.keptText(body, commonDir) };
  },
};

// The stop's comment for an Integrity Violation whose deciding Action's Event records the paths.
const violationComment = CARRIERS.stop;

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a first file whose line alone passes the comment limit keeps its line's head, then the next file (#670)", async (t) => {
  const first = `${'deep/'.repeat(600)}a.ts`;
  const line = `${surfaceWords.SURFACE_WORDS['committed tests']}: ${first}`;
  const { body, kept } = await violationComment(t, [first, 'AGENTS.md']);
  assert.ok(body.includes(`\n${line.slice(0, 1460)}\n[... `), body);
  assert.match(body, /\n[^\n]*: AGENTS\.md\n```/);
  assert.ok(kept.includes(first) && kept.includes('AGENTS.md'), 'the file it names keeps both files (#774)');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("every comment that carries a long Integrity Violation's list names its first and last files and counts the rest (#670)", async (t) => {
  const paths = committedTests(120);
  for (const [carrier, comment] of Object.entries(CARRIERS)) {
    const { body, kept } = await comment(t, paths);
    assert.ok(body.includes(paths[0]!), `${carrier}: the first file`);
    assert.ok(body.includes(paths.at(-1)!), `${carrier}: the last file`);
    assert.ok(!body.includes(paths[60]!), `${carrier}: not one in the middle`);
    assert.ok(body.includes('\n[... 58 lines, '), `${carrier}: ${body}`);
    assert.ok(kept.includes(paths[60]!), `${carrier}: the file it names keeps the whole list (#774)`);
  }
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('an Integrity Violation past the comment limit keeps its first and last files and counts the rest (#670)', async (t) => {
  const paths = committedTests(2000);
  const { body, kept } = await violationComment(t, paths);
  assert.ok(body.includes(paths[0]!), 'the first file');
  assert.ok(body.includes(paths.at(-1)!), 'the last file');
  assert.ok(!body.includes(paths[1000]!), 'not one in the middle');
  assert.match(body, /\n\[\.\.\. 1938 lines, /);
  assert.ok(kept.includes(paths[1000]!), 'the file it names keeps the whole list (#774)');
});
