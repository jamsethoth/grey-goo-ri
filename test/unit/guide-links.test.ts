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

test('a guide of blanks fails as a missing one does', async () => {
  assert.deepEqual(await checked(bodyWith(' \n\t\n ')), { code: 1, lines: ['the PR body has no reading guide'] });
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

// git's own diff of what a path or a test's title can look like: paths git quotes, one that holds ` b/`, a renamed one,
// and each form a test's title takes in a call.
const NAMES_DIFF = readFileSync(new URL('../fixtures/guide-links/names.diff', import.meta.url), 'utf8');
const ghWithNames = (body: string) => (args: string[]) =>
  Promise.resolve(args[1] === 'diff' ? NAMES_DIFF : JSON.stringify({ url: PR, body }));
const ODD_PATHS = {
  'docs/c b/c.md': `${PR}/files#diff-15b2965ad00816fd19418ebb4b8833cfffdbcb0c1f9cf3411a82f44b3b4d22cd`,
  'docs/résumé.md': `${PR}/files#diff-4ececb43af72e899057d578d52f8741470f65c2e553427bec1361d49dd7b3777`,
  'docs/say "hi"\t\\.md': `${PR}/files#diff-f50876c92f05ec8bcbac8ec57dba0fb89b2ad0f774c805555bd0109a02d098b2`,
};
const THE = `${PR}/files#diff-8497efbf506b9c091dd026664e52ae187035d3a8b6b442130bea0f817318c830`;

test('list gives a quoted path, one that holds " b/" and a renamed one as the PR has them', async () => {
  const { lines } = await guideLinks.main(['list'], ghWithNames(''));
  assert.deepEqual(lines.slice(0, 4), [
    ...Object.entries(ODD_PATHS).map(([path, link]) => `${path} ${link} R 1; L 1`),
    `docs/thé.md ${THE}`,
  ]);
});

for (const [name, link] of [...Object.entries(ODD_PATHS), ['docs/thé.md', THE], ['docs/café.md', THE]] as const)
  test(`a guide passes when it links ${JSON.stringify(name)}, and fails when it only names it`, async () => {
    const linked = await guideLinks.main(['check'], ghWithNames(bodyWith(`Read [${name}](${link}).`)));
    assert.deepEqual(linked, PASSED);
    assert.deepEqual(await guideLinks.main(['check'], ghWithNames(bodyWith(`Read ${name} first.`))), {
      code: 1,
      lines: [`${name}: named with no link into the diff`],
    });
  });

test("a renamed file's old name takes the link of its new one", async () => {
  assert.deepEqual(await checked(bodyWith('Skim lib/count.ts.')), {
    code: 1,
    lines: ['lib/count.ts: named with no link into the diff'],
  });
  assert.deepEqual(await checked(bodyWith(`Skim [lib/count.ts](${LINKS['lib/total.ts']}).`)), PASSED);
});

for (const { form, named, title = named } of [
  { form: 'shows only after its hunk, at @@,', named: 'a test git names above its hunk' },
  {
    form: 'git cuts short after @@',
    named: 'a title longer than the eighty bytes that git gives of the line above a hunk is cut',
    title: 'a title longer than the eighty bytes that git gives of the line above a hu…',
  },
  { form: 'is on the line after its call', named: 'a title on the line after its call' },
  { form: 'is in a qualified and awaited call', named: 'a qualified and awaited call' },
  { form: 'is in a call with a modifier', named: 'a call with a modifier' },
  { form: 'holds an escaped quote', named: "a title with the caller's quote" },
  { form: 'is joined of two strings', named: 'a title joined of two strings', title: 'a title joined of …' },
])
  test(`a guide that names a test whose title ${form} fails with no link`, async () => {
    assert.deepEqual(await guideLinks.main(['check'], ghWithNames(bodyWith(`Skim "${named}".`))), {
      code: 1,
      lines: [`${title}: named with no link into the diff`],
    });
  });

test("a title that holds a value names nothing, so a guide's prose may match it (D2 A)", async () => {
  const guide = 'A request is refused with a reason. The rest of it is ok to skim.';
  assert.deepEqual(await guideLinks.main(['check'], ghWithNames(bodyWith(guide))), PASSED);
});

// The diff of one hunk in the file given: new lines, under the line git names after `@@`.
const added = (lines: string, above = '') => `@@ -1,0 +1 @@ ${above}\n+${lines.replaceAll('\n', '\n+')}\n`;
const ghWithHunk = (path: string, hunk: string, body: string) => (args: string[]) =>
  Promise.resolve(
    args[1] === 'diff'
      ? `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}`
      : JSON.stringify({ url: PR, body }),
  );

// With the forms in names.diff above, each way to write a title as a plain string (D2 A).
for (const { form, line, named, title = named } of [
  { form: 'in double quotes', line: 'test("adds twice", () => {});', named: 'adds twice' },
  { form: 'in backticks with no value', line: 'it(`adds twice`, () => {});', named: 'adds twice' },
  { form: 'with no function', line: "test.todo('adds twice');", named: 'adds twice' },
  { form: 'with an escaped backslash', line: "test('adds a \\\\ twice', () => {});", named: 'adds a \\ twice' },
  {
    form: 'joined past the last line shown',
    line: "test(\n  'adds two numbers ' +",
    named: 'adds two numbers twice',
    title: 'adds two numbers …',
  },
  {
    form: 'after a loop on its line',
    line: "for (const n of [1, 2]) test('adds twice', () => {});",
    named: 'adds twice',
  },
  { form: 'after an assignment', line: "const ended = t.test('adds twice', () => {});", named: 'adds twice' },
  { form: 'as a quoted ${name}', line: "test('${name}', () => {});", named: '${name}' },
])
  test(`a guide that names a test whose title is written ${form} fails with no link`, async () => {
    const gh = ghWithHunk('test/x.test.ts', added(line), bodyWith(`Skim "${named}".`));
    assert.deepEqual(await guideLinks.main(['check'], gh), {
      code: 1,
      lines: [`${title}: named with no link into the diff`],
    });
  });

for (const { what, path, hunk, guide } of [
  {
    what: "a RegExp's test call",
    path: 'lib/x.ts',
    hunk: added("if (/a/.test('the rest')) end();"),
    guide: 'Skim the rest.',
  },
  {
    what: 'a title git cuts after its first letters',
    path: 'test/x.test.ts',
    hunk: added('One', "for (const { a, b } of [{ a: 'one', b: 'two' }, { a: 'four', b: 'six' }]) test('th"),
    guide: 'Skim the rest.',
  },
  {
    what: 'a title joined to a variable',
    path: 'test/x.test.ts',
    hunk: added("test('the rest of the ' +\n  name, () => {});"),
    guide: 'Skim the rest of the diff.',
  },
  {
    what: 'a changed file named like a template',
    path: 'docs/${name}.md',
    hunk: added('One'),
    guide: 'Not docs/notes.md.',
  },
])
  test(`${what} gives the guide's own words no name to link`, async () => {
    assert.deepEqual(await guideLinks.main(['check'], ghWithHunk(path, hunk, bodyWith(guide))), PASSED);
  });

// The guide stands above the line that closes the ticket and the folded body, so what it leaves open hides both, and
// GitHub acts on a closing word wherever it stands in the body.
const HIDES = 'the guide holds a code block or HTML, which can hide the rest of the PR body';
const closes = (words: string) => `"${words}": GitHub would close that issue on merge`;
for (const { held, guide, lines } of [
  { held: 'a code fence', guide: 'Run:\n\n```\nnpm test', lines: [HIDES] },
  { held: 'a code fence in a list', guide: '- Run:\n  1. ~~~sh\n     npm test', lines: [HIDES] },
  { held: 'an HTML comment', guide: 'Read on. <!-- the rest', lines: [HIDES] },
  { held: 'an HTML block that runs to its own end', guide: '<pre>\nnpm test', lines: [HIDES] },
  {
    held: 'a line that closes another issue, above a fold and an unlinked name',
    guide: 'Closes #999\n\n<details><summary>Skim</summary>\n\nlib/add.ts\n\n</details>',
    lines: [closes('Closes #999'), 'lib/add.ts: named with no link into the diff'],
  },
  { held: 'a closing word mid-sentence', guide: 'This fixes #357 too.', lines: [closes('fixes #357')] },
  {
    held: "a closing word before another repository's issue",
    guide: 'It resolved: example/other#7.',
    lines: [closes('resolved: example/other#7')],
  },
  {
    held: "a closing word before an issue's address",
    guide: 'Fix https://github.com/example/calc/issues/8 next.',
    lines: [closes('Fix https://github.com/example/calc/issues/8')],
  },
])
  test(`a guide that holds ${held} fails, saying so`, async () => {
    assert.deepEqual(await checked(bodyWith(guide)), { code: 1, lines });
  });

test("a guide may name other issues, and close the ticket's own", async () => {
  assert.deepEqual(await checked(bodyWith('Closes #7, which left the prefix #8 and #9 open.')), PASSED);
});
