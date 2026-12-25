// A hold comment's fenced list, past the comment limit, keeps its first and last whole lines, and the line between them
// says how much it left out and where the whole comment is (#694 Q1, Q2, #774 D4 A).
import assert from 'node:assert/strict';

// The lines of a comment's fenced detail, the last text it fences: a list of left files comes before it.
export function fencedLines(body: string): string[] {
  const fenced = [...body.matchAll(/^(`{3,})\n([\s\S]*?)\n\1$/gm)].at(-1);
  assert.ok(fenced, `a fenced detail: ${body}`);
  return fenced[2]!.split('\n');
}

// Those of a list its comment cut, the line between its ends up to its counts: where the comment is kept follows them.
export const cutLines = (body: string): string[] =>
  fencedLines(body).map((line) => line.replace(/^(\[\.\.\. .*? left out): .* \.\.\.\]$/, '$1'));
