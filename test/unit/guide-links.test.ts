import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as guideLinks from '../../scripts/guide-links.ts';

// The reading guide's link script (#786, Q2 A). The diff is git's own, of a change that edits, adds, deletes and
// renames a file, adds a binary one, and adds, removes and edits tests.
const DIFF = readFileSync(new URL('../fixtures/guide-links/pr.diff', import.meta.url), 'utf8');
const PR = 'https://github.com/example/calc/pull/12';

// GitHub's anchor for a file is the SHA-256 of its path, here as sha256sum gives it.
const LINKS = {
  '.gitignore': `${PR}/files#diff-bc37d034bad564583790a46f19d807abfe519c5671395fd494d8cce506c42947`,
  'docs/images/logo.png': `${PR}/files#diff-bd6783299ba7a8ec01f40b52bcbf1762e4078dcee42e5ec97491a27371f68403`,
  'docs/notes.md': `${PR}/files#diff-327ffd98a1f7c7084535515e3190e95b48a5b718f63232916279e113f507af2a`,
  'lib/add.ts': `${PR}/files#diff-3b39b54118c2032bd7c0e0d4954b1cadcd336760a388daea3a11535a902d92f7`,
  'lib/sum.ts': `${PR}/files#diff-a69d247afd2da3b9026680ef11460b124412d0b23e888426d5150099a27b102d`,
  'lib/total.ts': `${PR}/files#diff-0faf9ea74daf5fe9fe6839267937844761110c0802895cab4993abca3a825371`,
  'test/add.test.ts': `${PR}/files#diff-774fb40397b275d3883fc580c8453ecabb3a2e0a928483008e37823677698590`,
  'test/total.test.ts': `${PR}/files#diff-abb9bd1256bf655f400e902f664066aaa9a6c1e33917d9b213d073b6ae51748b`,
};
const ADD = LINKS['lib/add.ts'];

// The PR's body as the Flow writes it: the guide on top, `Closes`, then today's body folded (Q1 A).
const bodyWith = (guide: string, folded = 'The rest.') =>
  `## Reading guide\n\n${guide}\n\nCloses #7\n\n<details><summary>More</summary>\n\n${folded}\n\n</details>\n`;

const ghWith = (body: string) => (args: string[]) =>
  Promise.resolve(args[1] === 'diff' ? DIFF : JSON.stringify({ url: PR, body }));
const checked = (body: string) => guideLinks.main(['check'], ghWith(body));

test('list gives every changed file its link and the lines the diff shows on each side', async () => {
  assert.deepEqual(await guideLinks.main(['list'], ghWith('')), {
    code: 0,
    lines: [
      `.gitignore ${LINKS['.gitignore']} R 1-2; L 1`,
      `docs/images/logo.png ${LINKS['docs/images/logo.png']}`,
      `docs/notes.md ${LINKS['docs/notes.md']} R 1-3; L 1-4`,
      `lib/add.ts ${ADD} R 1-4, 13-16; L 1-4, 13-15`,
      `lib/sum.ts ${LINKS['lib/sum.ts']} L 1-2`,
      `lib/total.ts ${LINKS['lib/total.ts']}`,
      `test/add.test.ts ${LINKS['test/add.test.ts']} R 1-16`,
      `test/total.test.ts ${LINKS['test/total.test.ts']} R 1-7; L 1-11`,
    ],
  });
});

const GOOD_GUIDE = `CI [run 9](https://github.com/example/calc/actions/runs/9) passed.
| # | Where | Why |
| --- | --- | --- |
| 1 | [lib/add.ts:16](${ADD}R16), [\`add.ts:1\`](${ADD}L1) | The new constant |
| 2 | [keeps the caller's order](${LINKS['test/add.test.ts']}R10) | Its test |

- [logo.png](${LINKS['docs/images/logo.png']}) and [\`lib/total.ts\`](${LINKS['lib/total.ts']}) have no lines to read.`;
const PASSED = { code: 0, lines: ["passed: the reading guide's links hold"] };

test('a guide whose every link names a place in the diff passes', async () => {
  assert.deepEqual(await checked(bodyWith(GOOD_GUIDE)), PASSED);
});

// Every file or test the guide names is a link into the PR's diff (Done when, line 2): one case for each name the diff
// gives, a file by its path and by each shorter end of it, and each test whose name the diff shows, whether added,
// removed or kept.
const endsOf = (path: string) => path.split('/').map((_, i, parts) => parts.slice(i).join('/'));
const FILES = Object.keys(LINKS).flatMap(endsOf);
const TESTS = [
  'two numbers are added',
  "keeps the caller's order",
  'an empty list adds to zero',
  'the total of nothing throws',
  'the total of one value is that value',
];
for (const name of new Set([...FILES, ...TESTS]))
  test(`a guide that names ${name} with no link fails, naming it`, async () => {
    assert.deepEqual(await checked(bodyWith(`${GOOD_GUIDE}\n- Skim \`${name}\`.`)), {
      code: 1,
      lines: [`${name}: named with no link into the diff`],
    });
  });

for (const { fault, link, line } of [
  {
    fault: 'to a file the PR does not change',
    link: `[the rule](${PR}/files#diff-${'0'.repeat(64)}R1)`,
    line: '[the rule]: the link names no file of the diff',
  },
  {
    fault: 'to a line the diff does not show',
    link: `[lib/add.ts:9](${ADD}R9)`,
    line: '[lib/add.ts:9]: the diff shows no line R9 of lib/add.ts',
  },
  {
    fault: 'to the line after the last one the diff shows',
    link: `[the end](${LINKS['test/total.test.ts']}R8)`,
    line: '[the end]: the diff shows no line R8 of test/total.test.ts',
  },
  {
    fault: 'to a line only the other side has',
    link: `[lib/sum.ts:1](${LINKS['lib/sum.ts']}R1)`,
    line: '[lib/sum.ts:1]: the diff shows no line R1 of lib/sum.ts',
  },
  {
    fault: 'whose text names another file',
    link: `[lib/sum.ts](${ADD})`,
    line: '[lib/sum.ts]: the link goes to lib/add.ts',
  },
  {
    fault: 'whose text names another line',
    link: `[\`add.ts:15\`](${ADD}R16)`,
    line: '[`add.ts:15`]: the link goes to lib/add.ts:16',
  },
  {
    fault: 'whose text names a line the link leaves out',
    link: `[lib/add.ts:16](${ADD})`,
    line: '[lib/add.ts:16]: the link goes to lib/add.ts',
  },
  {
    fault: "from a changed file's name to a page outside the diff",
    link: '[lib/add.ts](https://github.com/example/calc/blob/main/lib/add.ts)',
    line: 'lib/add.ts: named with no link into the diff',
  },
])
  test(`a link ${fault} fails the guide, saying so`, async () => {
    assert.deepEqual(await checked(bodyWith(`${GOOD_GUIDE}\n- Read ${link}.`)), { code: 1, lines: [line] });
  });

// The writer gets one send-back (Q2 A), so a check that stopped at its first fault would leave the rest unfixed.
test('every fault of a guide is listed at once, each name once', async () => {
  const guide = `Read [lib/add.ts:9](${ADD}R9), [lib/sum.ts](${ADD}), then notes.md. Skim .gitignore and notes.md.`;
  const { lines } = await checked(bodyWith(guide));
  assert.deepEqual(lines.toSorted(), [
    '.gitignore: named with no link into the diff',
    '[lib/add.ts:9]: the diff shows no line R9 of lib/add.ts',
    '[lib/sum.ts]: the link goes to lib/add.ts',
    'notes.md: named with no link into the diff',
  ]);
});

test("an unchanged file whose name ends like a changed file's needs no link", async () => {
  const guide = `${GOOD_GUIDE}\n- Unchanged: \`lib/padd.ts\`, \`old/add.ts\`, \`lib/add.ts.txt\`.`;
  assert.deepEqual(await checked(bodyWith(guide)), PASSED);
});

test('the body folded below the guide is not checked', async () => {
  assert.deepEqual(await checked(bodyWith(GOOD_GUIDE, `lib/add.ts, and [a bad link](${ADD}R99)`)), PASSED);
});

test('a fold inside the guide is checked as the rest of it is', async () => {
  assert.deepEqual(await checked(bodyWith('<details><summary>Skim</summary>\n\nlib/add.ts\n\n</details>')), {
    code: 1,
    lines: ['lib/add.ts: named with no link into the diff'],
  });
});

test('a PR body with no reading guide fails the check', async () => {
  assert.deepEqual(await checked('Closes #7\n\n## Summary\nAdds numbers.\n'), {
    code: 1,
    lines: ['the PR body has no reading guide'],
  });
});

// The check's output reaches the PR's body (Q3 A), so a failed read prints its reason and no stack.
test('a gh call that fails ends on one line that says why', async () => {
  const refused = () => Promise.reject(new Error('HTTP 406: the diff is too large\n  more'));
  assert.deepEqual(await guideLinks.main(['list'], refused), {
    code: 1,
    lines: ['failed: HTTP 406: the diff is too large'],
  });
});

test('an argument other than list or check is a usage error', async () => {
  assert.deepEqual(await guideLinks.main(['lsit'], ghWith('')), { code: 2, lines: [guideLinks.USAGE] });
});
