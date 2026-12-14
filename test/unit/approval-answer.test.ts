// The reply check gg work approve runs before it posts (#710): which of a request's ids a reply leaves out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as approvalAnswer from '../../lib/approval-answer.ts';

// #710 Q1 A: an id is named in any case, not inside a longer id, with a letter after it allowed, at least once. An id
// the request lacks is no matter (D6 A). The owner's own reply styles are among them.
const REPLIES: { reply: string; ids: string[]; missing: string[] }[] = [
  { reply: 'R1 fix; R2 keep it; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [] },
  { reply: 'r1 fix, r2 keep it, a1 leave', ids: ['R1', 'R2', 'A1'], missing: [] },
  { reply: 'q3a q4a q5a q6a', ids: ['Q3', 'Q4', 'Q5', 'Q6'], missing: [] },
  { reply: 'q1 a q2 a', ids: ['Q1', 'Q2'], missing: [] },
  { reply: 'Q1A Q2B', ids: ['Q1', 'Q2'], missing: [] },
  { reply: 'R1 fix; R2 same as R1; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [] },
  { reply: 'R1 fix; R2 keep; A1 bump sha256 to v2', ids: ['R1', 'R2', 'A1'], missing: [] },
  { reply: 'R1 fix; R2 keep it', ids: ['R1', 'R2', 'A1'], missing: ['A1'] },
  { reply: 'R10 fix', ids: ['R1', 'R10'], missing: ['R1'] },
  { reply: 'XR1 fix; R2 keep', ids: ['R1', 'R2'], missing: ['R1'] },
  { reply: 'R1 fix; R2 keep; R9 fix; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [] },
  { reply: 'R1 fix; R3 fix', ids: ['R1', 'R2'], missing: ['R2'] },
  { reply: '', ids: ['R1', 'R1'], missing: ['R1'] },
  { reply: '', ids: ['R1', 'r1'], missing: ['R1'] },
];

test('a reply names an id in any case, not inside a longer id, at least once, each missing id listed once', () => {
  assert.deepEqual(
    REPLIES.map(({ reply, ids }) => ({ reply, missing: approvalAnswer.replyCheck(reply, ids) })),
    REPLIES.map(({ reply, missing }) => ({ reply, missing })),
  );
});
