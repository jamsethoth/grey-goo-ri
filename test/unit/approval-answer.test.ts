// The reply check gg work approve runs before it posts (#710): which of a request's ids a reply leaves out, and which
// ids it names that the request lacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as approvalAnswer from '../../lib/approval-answer.ts';

// #710 Q1 A: an id is named in any case, not inside a longer id, with a letter after it allowed, at least once; an
// unknown id is a known id's letters with a number the request lacks. The owner's own reply styles are among them.
const REPLIES: { reply: string; ids: string[]; missing: string[]; unknown: string[] }[] = [
  { reply: 'R1 fix; R2 keep it; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [], unknown: [] },
  { reply: 'r1 fix, r2 keep it, a1 leave', ids: ['R1', 'R2', 'A1'], missing: [], unknown: [] },
  { reply: 'q3a q4a q5a q6a', ids: ['Q3', 'Q4', 'Q5', 'Q6'], missing: [], unknown: [] },
  { reply: 'q1 a q2 a', ids: ['Q1', 'Q2'], missing: [], unknown: [] },
  { reply: 'Q1A Q2B', ids: ['Q1', 'Q2'], missing: [], unknown: [] },
  { reply: 'R1 fix; R2 same as R1; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [], unknown: [] },
  { reply: 'R1 fix; R2 keep; A1 bump sha256 to v2', ids: ['R1', 'R2', 'A1'], missing: [], unknown: [] },
  { reply: 'R1 fix; R2 keep it', ids: ['R1', 'R2', 'A1'], missing: ['A1'], unknown: [] },
  { reply: 'R10 fix', ids: ['R1', 'R10'], missing: ['R1'], unknown: [] },
  { reply: 'XR1 fix; R2 keep', ids: ['R1', 'R2'], missing: ['R1'], unknown: [] },
  { reply: 'R1 fix; R2 keep; R9 fix; A1 leave', ids: ['R1', 'R2', 'A1'], missing: [], unknown: ['R9'] },
  { reply: 'R1 fix; R3 fix', ids: ['R1', 'R2'], missing: ['R2'], unknown: ['R3'] },
];

test('a reply names an id in any case, not inside a longer id, at least once, and no id the request lacks', () => {
  assert.deepEqual(
    REPLIES.map(({ reply, ids }) => ({ reply, ...approvalAnswer.replyCheck(reply, ids) })),
    REPLIES.map(({ reply, missing, unknown }) => ({ reply, missing, unknown })),
  );
});
