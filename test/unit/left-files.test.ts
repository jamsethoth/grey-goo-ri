import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as keptText from '../support/kept-text.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const BODY = '### gg: needs-human\n\nIt stopped.';

// The lines of a stop at needs-human's comment whose worktree git reads as holding `paths`.
const leftLines = async (t: TestContext, paths: { untracked: string[]; changed: string[] }): Promise<string[]> =>
  (await leftComment(t, paths)).body.split('\n');

// That comment, and what the file it names keeps, in the Run directory of `run`.
async function leftComment(t: TestContext, paths: { untracked: string[]; changed: string[] }) {
  const leftFiles = await import('../../lib/left-files.ts');
  const commonDir = tempDirectory.tempDirectory(t, 'gg-left-files-');
  const context = {
    git: { statusPaths: async () => paths },
    publicText: (text: string) => text,
    log: () => undefined,
    record: { commonDir },
    run: 'run-1',
  };
  const body = await leftFiles.withLeftFiles(context, { name: 'needs-human', worktree: '/repo', ticket: 15 }, BODY);
  return { body, kept: keptText.keptText(body, commonDir) };
}

// CommonMark strips one space from each end of a code span whose text starts and ends with one.
test('a left path that starts and ends with a space is named whole in its code span (#687)', async (t) => {
  const lines = await leftLines(t, { untracked: [' both spaces '], changed: [' changed both '] });
  assert.ok(lines.includes('- `  both spaces  `, untracked'), lines.join('\n'));
  assert.ok(lines.includes('- `  changed both  `, changed and not committed'), lines.join('\n'));
});

// CommonMark turns a line ending in a code span into a space, so the name's next line could start a new block.
test('a left path holding a line ending is named on one line, quoted as git quotes it (#687)', async (t) => {
  const lines = await leftLines(t, { untracked: ['x\n# injected heading'], changed: ['a\r\nb.txt'] });
  assert.ok(lines.includes('- `"x\\n# injected heading"`, untracked'), lines.join('\n'));
  assert.ok(lines.includes('- `"a\\r\\nb.txt"`, changed and not committed'), lines.join('\n'));
  assert.deepEqual(
    lines.filter((line) => line.startsWith('#')),
    ['### gg: needs-human'],
    "the one heading is the comment's own",
  );
});

test('a left path holding a double quote and a backtick is quoted inside one code span (#687)', async (t) => {
  const lines = await leftLines(t, { untracked: ['say "hi"`.txt'], changed: [] });
  assert.ok(lines.includes('- `` "say \\"hi\\"`.txt" ``, untracked'), lines.join('\n'));
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a list of left files past 3,000 characters names its first whole lines and says how many more there are (#774)', async (t) => {
  const untracked = Array.from({ length: 6000 }, (_, index) => `build/file-${String(index).padStart(4, '0')}.txt`);
  const lines = await leftLines(t, { untracked, changed: [] });
  const list = lines.slice(lines.indexOf('- `build/file-0000.txt`, untracked'), lines.lastIndexOf(''));
  const named = list.filter((line) => /^- `build\/file-\d{4}\.txt`, untracked$/.test(line));
  assert.ok(list.join('\n').length <= 3000, `the list is ${list.join('\n').length} characters`);
  assert.ok(named.length >= 60, `${named.length} files are named`);
  assert.ok(
    list.at(-1)!.startsWith(`and ${6000 - named.length} more`),
    `${named.length} files named, then: ${list.at(-1)}`,
  );
});

// git allows such a path on Linux. A code span cut open would run on to the next backtick in the comment.
for (const [holding, path] of [
  ['no backtick', 'deep/'.repeat(1000)],
  ['a backtick', `has\`tick/${'deep/'.repeat(1000)}`],
] as const)
  test(`a left path past 3,000 characters, holding ${holding}, is cut inside a closed code span (#774)`, async (t) => {
    const { body, kept } = await leftComment(t, { untracked: [`${path}a.txt`], changed: [] });
    const line = body.split('\n').find((text) => text.startsWith('- '))!;
    assert.ok(line.length <= 3000, `its line is ${line.length} characters`);
    assert.ok(line.includes(path.slice(0, 1000)), `the start of the path is named: ${line.slice(0, 100)}`);
    assert.match(line, /^- (`+)(?!`).*(?<!`)\1(?!`)/, `its code span is closed: ${line.slice(-100)}`);
    assert.ok(kept.includes(`${path}a.txt`), 'the file it names keeps the path whole');
  });
