import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fence from '../../lib/fence.ts';
import * as leftFiles from '../../lib/left-files.ts';

const BODY = '### gg: needs-human\n\nIt stopped.';

// The lines of a stop at needs-human's comment whose worktree git reads as holding `paths`, less gg's sign.
async function leftLines(paths: { untracked: string[]; changed: string[] }): Promise<string[]> {
  const context = {
    git: { statusPaths: async () => paths },
    publicText: (text: string) => text,
    log: () => undefined,
  };
  const body = await leftFiles.withLeftFiles(context, { name: 'needs-human', worktree: '/repo', ticket: 15 }, BODY);
  return fence.unsigned(body).split('\n');
}

test('a left path that starts and ends with a space is named whole in the fenced list (#687)', async () => {
  const lines = await leftLines({ untracked: [' both spaces '], changed: [' changed both '] });
  assert.ok(lines.includes(' both spaces , untracked'), lines.join('\n'));
  assert.ok(lines.includes(' changed both , changed and not committed'), lines.join('\n'));
});

// The list has one file a line, so a line ending in a name would split its line in two.
test('a left path holding a line ending is named on one line, quoted as git quotes it (#687)', async () => {
  const lines = await leftLines({ untracked: ['x\n# injected heading'], changed: ['a\r\nb.txt'] });
  assert.ok(lines.includes('"x\\n# injected heading", untracked'), lines.join('\n'));
  assert.ok(lines.includes('"a\\r\\nb.txt", changed and not committed'), lines.join('\n'));
  assert.deepEqual(
    lines.filter((line) => line.startsWith('#')),
    ['### gg: needs-human'],
    "the one heading is the comment's own",
  );
});

test('a left path holding a double quote and a run of backticks is quoted in a longer fence (#687)', async () => {
  const lines = await leftLines({ untracked: ['say "hi"```.txt'], changed: [] });
  const line = lines.indexOf('"say \\"hi\\"```.txt", untracked');
  assert.deepEqual([lines[line - 1], lines[line + 1]], ['````', '````'], lines.join('\n'));
});

// lib/comment-text.ts cuts the list as the comment is posted, and counts what it leaves out.
test('a long list of left files, and a long path in one, are given whole in one fence (#774 D4 A)', async () => {
  const untracked = Array.from({ length: 6000 }, (_, index) => `build/file-${index}.txt`);
  const long = `${'deep/'.repeat(1000)}a.txt`;
  const lines = await leftLines({ untracked: [...untracked, long], changed: [] });
  assert.deepEqual(lines.slice(lines.indexOf('```') + 1, lines.lastIndexOf('```')), [
    ...untracked.map((path) => `${path}, untracked`),
    `${long}, untracked`,
  ]);
});
