// A hold comment's fenced list, past the comment limit, keeps its first whole lines and ends with one line saying how
// many it left out and where the whole list is (#694 Q1, Q2).
import assert from 'node:assert/strict';

// The lines of a comment's fenced detail.
export function fencedLines(body: string): string[] {
  const fenced = body.match(/^(`{3,})\n([\s\S]*?)\n\1$/m);
  assert.ok(fenced, `a fenced detail: ${body}`);
  return fenced[2]!.split('\n');
}
