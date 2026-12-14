// A hold comment's fenced list, past the comment limit, keeps its first whole lines and ends with one line saying how
// many it left out and where the whole list is (#694 Q1, Q2).
import assert from 'node:assert/strict';

export const MORE = /^and (\d+) more; git status in the worktree lists them all$/;

// The lines of a comment's fenced detail.
export function fencedLines(body: string): string[] {
  const fenced = body.match(/^(`{3,})\n([\s\S]*?)\n\1$/m);
  assert.ok(fenced, `a fenced detail: ${body}`);
  return fenced[2]!.split('\n');
}

// The comment keeps the head of `lines`, whole, and counts every line it left out.
export function assertHeadKept(body: string, lines: string[]) {
  const shown = fencedLines(body);
  const closing = shown.pop()!;
  const more = closing.match(MORE);
  assert.ok(more, `the last line says how many more: ${closing}`);
  assert.ok(shown.length > 0, 'it keeps some lines');
  assert.deepEqual(shown, lines.slice(0, shown.length), 'the first whole lines, in order');
  assert.equal(Number(more[1]), lines.length - shown.length, 'every line left out is counted');
}
