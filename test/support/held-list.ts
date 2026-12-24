// A hold comment's fenced list, past the comment limit, keeps its first whole lines and ends with one line saying how
// many it left out and where the whole list is (#694 Q1, Q2).
import assert from 'node:assert/strict';

// The lines of a comment's fenced detail.
export function fencedLines(body: string): string[] {
  const fenced = body.match(/^(`{3,})\n([\s\S]*?)\n\1$/m);
  assert.ok(fenced, `a fenced detail: ${body}`);
  return fenced[2]!.split('\n');
}

// Those of a list its comment cut, the last line up to its count: where the whole list is kept follows it.
export const cutLines = (body: string): string[] =>
  fencedLines(body).map((line, index, { length }) =>
    index === length - 1 ? line.replace(/^(and \d+ more)\b.*/, '$1') : line,
  );
