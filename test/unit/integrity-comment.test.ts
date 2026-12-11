import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as eventRead from '../../lib/event-read.ts';
import type * as events from '../../lib/events.ts';
import * as integrityComment from '../../lib/integrity-comment.ts';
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
      onRefused?.(new eventRead.EventCorruptError(7, 'action', 'unreadable JSON', '{'));
      return [deciding];
    },
  };

  const detail = integrityComment.violationsDetail({ record: RECORD, database }, IDENTITY, 1);

  assert.equal(detail, `${surfaceWords.SURFACE_WORDS.protected}: AGENTS.md`);
});
