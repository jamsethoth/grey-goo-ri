import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as guideLinks from '../../scripts/guide-links.ts';

// The reading guide's link script (#786).
const PR = 'https://github.com/example/calc/pull/12';

// GitHub's anchor for a file is the SHA-256 of its path, here as sha256sum gives it. git quotes the last path, and
// `gh pr diff --name-only` cuts the one before it at ` b/`.
const LINKS = {
  '.gitignore': `${PR}/files#diff-bc37d034bad564583790a46f19d807abfe519c5671395fd494d8cce506c42947`,
  'lib/add.ts': `${PR}/files#diff-3b39b54118c2032bd7c0e0d4954b1cadcd336760a388daea3a11535a902d92f7`,
  'docs/c b/c.md': `${PR}/files#diff-15b2965ad00816fd19418ebb4b8833cfffdbcb0c1f9cf3411a82f44b3b4d22cd`,
  'docs/résumé.md': `${PR}/files#diff-4ececb43af72e899057d578d52f8741470f65c2e553427bec1361d49dd7b3777`,
};

// gh's answers: the PR, and its changed files in the pages given, as `--slurp` prints them.
const ghWith =
  (...pages: string[][]) =>
  (args: string[]) => {
    if (args[0] === 'pr') return Promise.resolve(JSON.stringify({ url: PR, number: 12 }));
    assert.ok(
      args.includes('--paginate') && args.includes('--slurp') && args.at(-1)?.includes('/pulls/12/files'),
      args.join(' '),
    );
    return Promise.resolve(JSON.stringify(pages.map((page) => page.map((filename) => ({ filename })))));
  };

test('list gives each changed file, on every page, the line that makes its name in brackets a link', async () => {
  const [first = '', ...rest] = Object.keys(LINKS);
  assert.deepEqual(await guideLinks.main(['list'], ghWith([first], rest)), {
    code: 0,
    lines: Object.entries(LINKS).map(([path, link]) => `[\`${path}\`]: ${link}`),
  });
});

test('list leaves out a path that holds a square bracket, whose line would end the list for Markdown', async () => {
  assert.deepEqual(await guideLinks.main(['list'], ghWith(['app/[id].ts', 'a].ts', '[b.ts', 'lib/add.ts'])), {
    code: 0,
    lines: [`[\`lib/add.ts\`]: ${LINKS['lib/add.ts']}`],
  });
});

test('a gh call that fails ends on one line that says why', async () => {
  const refused = () => Promise.reject(new Error('HTTP 406: the diff is too large\n  more'));
  assert.deepEqual(await guideLinks.main(['list'], refused), {
    code: 1,
    lines: ['failed: HTTP 406: the diff is too large'],
  });
});

test('an argument other than list is a usage error', async () => {
  assert.deepEqual(await guideLinks.main(['lsit'], ghWith([])), { code: 2, lines: [guideLinks.USAGE] });
});
