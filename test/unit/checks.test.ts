import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as checks from '../../lib/checks.ts';
import * as exampleSource from '../support/example-source.ts';
import { fakeGit } from '../support/fake-git.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/runner-output/${name}`, import.meta.url), 'utf8');

test('red check: a timed-out run is rejected even if it printed the test name', () => {
  const red = checks.redCheck({ code: null, timedOut: true, output: 'not ok - rejects bad input' }, [
    'rejects bad input',
  ]);
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /timed out/i);
});

test('red check: runner-not-found is rejected', () => {
  const red = checks.redCheck(
    { code: 127, output: 'rejects bad input\n[gg: could not start command (win32 error 2)]\n' },
    ['rejects bad input'],
  );
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /could not start|not found/i);
});

test('red check: nonzero exit without the reported test names is rejected', () => {
  const red = checks.redCheck({ code: 1, output: 'SyntaxError: unexpected token' }, ['rejects bad input']);
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /rejects bad input/);
});

test('red check: nonzero exit naming a reported failing test is accepted', () => {
  assert.deepEqual(checks.redCheck({ code: 1, output: 'not ok 1 - rejects bad input' }, ['rejects bad input']), {
    ok: true,
  });
});

test('red check requires the named test to be failing where the runner reports per-test status', () => {
  const accepted = checks.redCheck({ code: 1, output: fixture('node-spec.txt') }, ['rejects bad input']);
  assert.equal(accepted.ok, true);
  assert.ok(!accepted.foundByNameOnly);
  // The name appears in the output, but the runner reports that test passing; only an unrelated test failed.
  const red = checks.redCheck({ code: 1, output: fixture('node-spec-counterexample.txt') }, ['rejects bad input']);
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /rejects bad input/);
  assert.match(red.reason ?? '', /pass/i);
});

test('red check reads coloured node:test spec output', () => {
  // As printed by node --test with FORCE_COLOR=1.
  const output =
    '\x1b[32m✔ rejects bad input \x1b[90m(0.93ms)\x1b[39m\x1b[39m\n' +
    '\x1b[31m✖ old unrelated test \x1b[90m(1.55ms)\x1b[39m\x1b[39m\n';
  const red = checks.redCheck({ code: 1, output }, ['rejects bad input']);
  assert.equal(red.ok, false);
  assert.ok(!red.foundByNameOnly);
  assert.match(red.reason ?? '', /pass/i);
  assert.deepEqual(checks.redCheck({ code: 1, output }, ['old unrelated test']), { ok: true });
});

test('red check matches a full pytest identifier', () => {
  assert.deepEqual(
    checks.redCheck({ code: 1, output: fixture('pytest.txt') }, ['tests/test_parse.py::test_rejects_bad_input']),
    { ok: true },
  );
  assert.equal(
    checks.redCheck({ code: 1, output: fixture('pytest.txt') }, ['tests/test_parse.py::test_accepts_good_input']).ok,
    false,
  );
});

// tap-directives.txt is as printed by node --test --test-reporter=tap: only "old unrelated test" causes the nonzero
// exit.
test('red check rejects a test that TAP reports as TODO', () => {
  const red = checks.redCheck({ code: 1, output: fixture('tap-directives.txt') }, ['new test']);
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /TODO or SKIP/);
});

test('red check rejects a test that TAP reports as SKIP', () => {
  const red = checks.redCheck({ code: 1, output: fixture('tap-directives.txt') }, ['skipped one']);
  assert.equal(red.ok, false);
  assert.match(red.reason ?? '', /TODO or SKIP/);
});

test('red check takes a lone TAP TODO line as per-test status, not grounds for the substring fallback', () => {
  const lone = checks.redCheck({ code: 1, output: 'not ok 1 - new test # TODO\n' }, ['new test']);
  assert.equal(lone.ok, false);
  assert.ok(!lone.foundByNameOnly);
});

test('red check decodes an escaped hash in a failing TAP test name', () => {
  assert.deepEqual(checks.redCheck({ code: 1, output: fixture('tap-directives.txt') }, ['rejects issue #123']), {
    ok: true,
  });
});

test('red check decodes an escaped backslash and hash in a passing TAP test name', () => {
  const passing = checks.redCheck({ code: 1, output: fixture('tap-directives.txt') }, [
    'passes with \\ backslash and # hash',
  ]);
  assert.equal(passing.ok, false);
  assert.match(passing.reason ?? '', /pass/i);
});

test('red check keeps a genuine TAP failure whatever order a same-named TODO or SKIP appears in', () => {
  const tap = (...lines: string[]) => lines.join('\n') + '\n';
  const failThenTodo = tap('not ok 1 - dup', 'not ok 2 - dup # TODO', 'ok 3 - dup # SKIP');
  const todoThenFail = tap('not ok 1 - dup # TODO', 'ok 2 - dup # SKIP', 'not ok 3 - dup');
  assert.deepEqual(checks.redCheck({ code: 1, output: failThenTodo }, ['dup']), { ok: true });
  assert.deepEqual(checks.redCheck({ code: 1, output: todoThenFail }, ['dup']), { ok: true });
  const onlyExcused = checks.redCheck({ code: 1, output: tap('not ok 1 - dup # TODO', 'ok 2 - dup # SKIP') }, ['dup']);
  assert.equal(onlyExcused.ok, false);
  assert.match(onlyExcused.reason ?? '', /TODO or SKIP/);
});

test('red check falls back to the substring rule and marks it found by name only', () => {
  const red = checks.redCheck({ code: 1, output: fixture('no-status.txt') }, ['rejects bad input']);
  assert.equal(red.ok, true);
  assert.equal(red.foundByNameOnly, true);
});

// Default jest output for several files: no ✓ or ✕ lines, one `● suite › test` heading per failure.
test('red check reads a jest failure heading by test name or suite path', () => {
  const output = fixture('jest-multi.txt');
  assert.deepEqual(checks.redCheck({ code: 1, output }, ['rejects bad input']), { ok: true });
  assert.deepEqual(checks.redCheck({ code: 1, output }, ['parse › rejects bad input']), { ok: true });
});

test('red check does not take a jest test named inside a failure message or console block as red evidence', () => {
  const passing = checks.redCheck({ code: 1, output: fixture('jest-multi.txt') }, ['removes item']);
  assert.equal(passing.ok, false);
  assert.ok(!passing.foundByNameOnly, 'headings are per-test status, so the substring rule does not apply');
});

test('red check reads a jest suite named Console and excludes only the bare Console heading', () => {
  const consoleSuite =
    '  ● Console › logs on failure\n\n    expect(received).toBe(true)\n\n  ● Console\n\n    console.log\n      hello\n';
  assert.deepEqual(checks.redCheck({ code: 1, output: consoleSuite }, ['logs on failure']), { ok: true });
  const quiet = checks.redCheck({ code: 1, output: consoleSuite }, ['hello']);
  assert.equal(quiet.ok, false);
  assert.ok(!quiet.foundByNameOnly);
});

const FAILURE_LINES = [
  ['tap.txt', 'rejects bad input', 'accepts good input'],
  ['jest.txt', 'rejects bad input', 'accepts good input'],
  ['pytest.txt', 'test_rejects_bad_input', 'test_accepts_good_input'],
];
for (const [file, failing, passing] of FAILURE_LINES) {
  test(`red check reads ${file} failure lines`, () => {
    assert.deepEqual(
      checks.redCheck({ code: 1, output: fixture(file) }, [failing]),
      { ok: true },
      `${file} is a recognised format`,
    );
    assert.equal(
      checks.redCheck({ code: 1, output: fixture(file) }, [passing]).ok,
      false,
      'a passing test is not red evidence',
    );
  });
}

test('red check reports a passing named test before an excused one', () => {
  const passed = {
    ok: false,
    failure: 'passed',
    reason: 'The runner reports a as passing, so it is not evidence of a failing test.',
  };
  assert.deepEqual(checks.redCheck({ code: 1, output: 'ok 1 - a\nnot ok 2 - b # TODO\n' }, ['a', 'b']), passed);
  // Whichever is named or printed first.
  assert.deepEqual(checks.redCheck({ code: 1, output: 'not ok 1 - b # TODO\nok 2 - a\n' }, ['b', 'a']), passed);
});

test('findings hash ignores whitespace, order and line numbers', () => {
  const findings = [
    { severity: 'major', file: 'lib/a.mjs', issue: 'Off by one at lib/a.mjs:12 in the loop', fix: 'x' },
    { severity: 'minor', file: 'lib/b.mjs', issue: 'Unused   variable on line 40', fix: 'y' },
    { severity: 'blocker', file: 'lib/c.mjs', issue: 'Throws at L7', fix: 'z' },
  ];
  const reordered = [
    { severity: 'blocker', file: 'lib/c.mjs', issue: '  Throws   at L99 ', fix: 'other' },
    { severity: 'major', file: 'lib/a.mjs', issue: 'Off by one at lib/a.mjs:345\n in the loop', fix: 'x' },
    { severity: 'minor', file: 'lib/b.mjs', issue: 'Unused variable on line 3', fix: 'y' },
  ];
  const hash = checks.findingsHash(findings);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(checks.findingsHash(reordered), hash);
});

test('findings hash changes with severity', () => {
  const findingsOf = (severity: string) => [{ severity, file: 'lib/a.mjs', issue: 'Off by one', fix: 'x' }];
  assert.notEqual(checks.findingsHash(findingsOf('major')), checks.findingsHash(findingsOf('minor')));
});

// The `repeat` Check's comparison (#334): what this Visit lists against what earlier Visits listed. The Findings Hash
// it gives is that of the items that count.
const finding = (kind: string, severity: string, issue: string) => ({
  class: kind,
  severity,
  file: 'lib/a.mjs',
  issue,
});
const TEXT = ['file', 'severity', 'issue'];

test('match any fails when one item repeats an earlier item', () => {
  const earlier = {
    hashes: [],
    items: [finding('params', 'major', 'add takes no b'), finding('naming', 'major', 'x says nothing')],
  };
  const returning = [finding('tests', 'major', 'no test of zero'), finding('params', 'major', 'sum takes no b')];
  assert.deepEqual(checks.repeatCheck({ fields: ['class'], match: 'any' }, returning, earlier), {
    passed: false,
    findingsHash: checks.findingsHash(returning, ['class']),
  });
  const unrelated = [finding('tests', 'major', 'no test of zero'), finding('docs', 'major', 'the README is stale')];
  assert.deepEqual(checks.repeatCheck({ fields: ['class'], match: 'any' }, unrelated, earlier), {
    passed: true,
    findingsHash: checks.findingsHash(unrelated, ['class']),
  });
});

test('match all fails only when no item is new', () => {
  const naming = finding('naming', 'minor', 'x says nothing');
  const spacing = finding('style', 'minor', 'two blank lines');
  const typo = finding('docs', 'minor', 'a typo');
  // The two known items come from different earlier Visits, and a third is not listed again.
  const earlier = { hashes: [], items: [naming, typo, spacing] };
  assert.deepEqual(checks.repeatCheck({ fields: TEXT, match: 'all' }, [spacing, naming], earlier), {
    passed: false,
    findingsHash: checks.findingsHash([spacing, naming], TEXT),
  });
  const withNew = [spacing, naming, finding('naming', 'minor', 'y says nothing')];
  assert.deepEqual(checks.repeatCheck({ fields: TEXT, match: 'all' }, withNew, earlier), {
    passed: true,
    findingsHash: checks.findingsHash(withNew, TEXT),
  });
});

test('match all passes an empty list', () => {
  const earlier = { hashes: [checks.findingsHash([], TEXT)], items: [finding('naming', 'minor', 'x says nothing')] };
  assert.deepEqual(checks.repeatCheck({ fields: TEXT, match: 'all' }, [], earlier), {
    passed: true,
    findingsHash: checks.findingsHash([], TEXT),
  });
});

test('no match key keeps list matching', () => {
  const list = [finding('naming', 'minor', 'x says nothing')];
  const findingsHash = checks.findingsHash(list, TEXT);
  // A recorded hash decides, whatever single items came back.
  assert.deepEqual(checks.repeatCheck({ fields: TEXT }, list, { hashes: ['other', findingsHash], items: [] }), {
    passed: false,
    findingsHash,
  });
  assert.deepEqual(checks.repeatCheck({ fields: TEXT }, list, { hashes: ['other'], items: list }), {
    passed: true,
    findingsHash,
  });
});

test('match list compares as no match key does', () => {
  const list = [finding('naming', 'minor', 'x says nothing')];
  const findingsHash = checks.findingsHash(list, TEXT);
  assert.deepEqual(checks.repeatCheck({ fields: TEXT, match: 'list' }, list, { hashes: [findingsHash], items: [] }), {
    passed: false,
    findingsHash,
  });
  assert.deepEqual(checks.repeatCheck({ fields: TEXT, match: 'list' }, list, { hashes: ['other'], items: list }), {
    passed: true,
    findingsHash,
  });
});

test('a repeated item is the same whatever its whitespace and line numbers', () => {
  const list = [finding('naming', 'minor', 'x  says nothing\n at lib/a.mjs:12')];
  const earlier = { hashes: [], items: [finding('naming', 'minor', 'x says nothing at lib/a.mjs:40')] };
  assert.equal(checks.repeatCheck({ fields: TEXT, match: 'any' }, list, earlier).passed, false);
  assert.equal(checks.repeatCheck({ fields: TEXT, match: 'all' }, list, earlier).passed, false);
});

test('items whose fields differ are not the same though the fields join to one text', () => {
  const list = [{ file: 'a|b', issue: 'c' }];
  const earlier = { hashes: [], items: [{ file: 'a', issue: 'b|c' }] };
  assert.deepEqual(checks.repeatCheck({ fields: ['file', 'issue'], match: 'any' }, list, earlier), {
    passed: true,
    findingsHash: checks.findingsHash(list, ['file', 'issue']),
  });
});

// Q2 A of #334: a minor an earlier review reported does not count as a kind of fault that came back.
const SERIOUS = { severity: ['blocker', 'major'] };

test('where leaves an item out of match any, in this list and in the earlier ones', () => {
  const condition = { fields: ['class'], match: 'any' as const, where: SERIOUS };
  const major = finding('params', 'major', 'add takes no b');
  const minor = finding('naming', 'minor', 'x says nothing');
  const other = finding('tests', 'major', 'no test of zero');
  const passed = { passed: true, findingsHash: checks.findingsHash([other], ['class']) };
  assert.deepEqual(
    checks.repeatCheck(condition, [minor, other], { hashes: [], items: [major, minor] }),
    passed,
    'a minor carried beside a new major',
  );
  assert.deepEqual(
    checks.repeatCheck(condition, [finding('naming', 'major', 'y says nothing')], { hashes: [], items: [minor] }),
    { passed: true, findingsHash: checks.findingsHash([{ class: 'naming' }], ['class']) },
    'a major of a kind only a minor had',
  );
  assert.deepEqual(
    checks.repeatCheck(condition, [minor, finding('params', 'blocker', 'sum takes no b')], {
      hashes: [],
      items: [major, minor],
    }),
    { passed: false, findingsHash: checks.findingsHash([major], ['class']) },
    'a blocker of a kind an earlier major had',
  );
});

test('match all with where asks only whether the items where takes are all known', () => {
  const condition = { fields: TEXT, match: 'all' as const, where: SERIOUS };
  const major = finding('params', 'major', 'add takes no b');
  const minor = finding('naming', 'minor', 'x says nothing');
  assert.deepEqual(
    checks.repeatCheck(condition, [major, minor], { hashes: [], items: [major] }),
    { passed: false, findingsHash: checks.findingsHash([major], TEXT) },
    'a new minor where leaves out',
  );
  assert.deepEqual(
    checks.repeatCheck(condition, [minor], { hashes: [], items: [major, minor] }),
    { passed: true, findingsHash: checks.findingsHash([], TEXT) },
    'where takes no item, so the list counts as empty',
  );
});

test('list matching with where hashes only the items where takes', () => {
  const major = finding('params', 'major', 'add takes no b');
  const minor = finding('naming', 'minor', 'x says nothing');
  const findingsHash = checks.findingsHash([major], TEXT);
  assert.deepEqual(
    checks.repeatCheck({ fields: TEXT, where: SERIOUS }, [major, minor], { hashes: [findingsHash], items: [] }),
    { passed: false, findingsHash },
  );
});

const review = {
  claim: 'ok',
  summary: '',
  definitionOfDoneMet: true,
  redGreenEvidenceOk: true,
  findings: [{ severity: 'minor', file: 'a', issue: 'nit', fix: '' }],
  diagnosis: '',
};

// The shipped review's review-pass Check (P5d).
const REVIEW_PASS = {
  allOf: [
    { field: 'definitionOfDoneMet', is: true },
    { field: 'redGreenEvidenceOk', is: true },
    { none: 'findings', where: { severity: ['blocker', 'major'] } },
  ],
};

test('review-pass passes a review with definitionOfDoneMet, redGreenEvidenceOk and only a minor finding', () => {
  assert.deepEqual(checks.responseCheck(review, REVIEW_PASS), { passed: true, reasons: [] });
});

const REVIEW_FAILS = [
  [
    'a major finding',
    { ...review, findings: [{ severity: 'major', file: 'a', issue: 'bug', fix: '' }] },
    'findings has 1 of 1 items where severity is blocker or major; expected none',
  ],
  [
    'a blocker finding',
    { ...review, findings: [{ severity: 'blocker', file: 'a', issue: 'bug', fix: '' }] },
    'findings has 1 of 1 items where severity is blocker or major; expected none',
  ],
  [
    'definitionOfDoneMet false',
    { ...review, definitionOfDoneMet: false },
    'definitionOfDoneMet is false, expected true',
  ],
  ['redGreenEvidenceOk false', { ...review, redGreenEvidenceOk: false }, 'redGreenEvidenceOk is false, expected true'],
];
for (const [name, response, reason] of REVIEW_FAILS) {
  test(`review-pass fails a review with ${name}`, () => {
    assert.deepEqual(checks.responseCheck(response, REVIEW_PASS), { passed: false, reasons: [reason] });
  });
}

test('green check reports a timeout as failed', async () => {
  const calls: [string, { cwd: string; timeoutMs: number }][] = [];
  const runShell = async (command: string, options: { cwd: string; timeoutMs: number }) => {
    calls.push([command, options]);
    return { code: null, timedOut: true, output: 'still running' };
  };
  const green = await checks.greenCheck('npm test', 'C:/repo', { runShell });
  assert.equal(green.timedOut, true);
  assert.equal(green.passed, false);
  assert.equal(green.code, null);
  assert.equal(green.output, 'still running');
  assert.equal(typeof green.durationMs, 'number');
  assert.deepEqual(calls, [['npm test', { cwd: 'C:/repo', timeoutMs: 30 * 60_000 }]]);
});

test('Check evidence keeps output under the bound whole, raw paths included', () => {
  const raw = `at run (${homedir()}\\test.mjs:3:4)\n`;
  assert.equal(checks.checkEvidence('npm test', { output: raw }).output, raw);
  const output = 'x'.repeat(5000) + '\nend';
  assert.deepEqual(checks.checkEvidence('npm test', { output }), { command: 'npm test', output });
});

// The bound is 65,536 characters: a 100-character first line fits beside the last one, a 101-character one does not.
const LAST = 'b'.repeat(65_435);
const BOUNDED = [
  ['keeps a first line that fits', 'a'.repeat(100) + '\n' + LAST, 'a'.repeat(100) + '\n' + LAST],
  ['drops a first line that does not fit', 'a'.repeat(101) + '\n' + LAST, LAST],
];
for (const [name, output, expected] of BOUNDED) {
  test(`Check evidence is bounded on a line boundary: it ${name}`, () => {
    assert.equal(checks.checkEvidence('npm test', { output }).output, expected);
  });
}

const EXACT = '/home/alice/private.txt' + ' '.repeat(65_520);
const OVERLONG = [
  ['a single overlong line', EXACT, `[${EXACT.length} characters of output omitted]`],
  ['an overlong line with a newline', 'x'.repeat(70_000) + '\n', '[70001 characters of output omitted]'],
  ['an overlong line between short ones', 'a\n' + 'x'.repeat(70_000) + '\nend', 'end'],
];
for (const [name, output, expected] of OVERLONG) {
  test(`Check evidence never keeps part of an overlong line: ${name}`, () => {
    assert.equal(checks.checkEvidence('npm test', { output }).output, expected);
  });
}

test('test immutability covers a declared test path outside the default globs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gg-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakeGit();
  const { mainRoot, base } = fake.init(root, { files: { 'spec/cart.mjs': 'a\n', 'lib/cart.mjs': 'x\n' } });
  writeFileSync(join(mainRoot, 'spec', 'cart.mjs'), 'a weakened\n');
  writeFileSync(join(mainRoot, 'lib', 'cart.mjs'), 'x changed\n');

  assert.deepEqual(await checks.testImmutability(mainRoot, base, { globs: ['spec/**'], git: fake.git }), {
    ok: false,
    changed: ['spec/cart.mjs'],
  });
  assert.deepEqual(await checks.testImmutability(mainRoot, base, { globs: exampleSource.TEST_GLOBS, git: fake.git }), {
    ok: true,
    changed: [],
  });
});

test('a test path glob ignores ASCII case only, as git icase pathspecs do', () => {
  const isTest = checks.testPathMatcher(['**/test/**', 'spec/É*']);
  assert.equal(isTest('lib/test/x.mjs'), true);
  assert.equal(isTest('lib/Test/x.mjs'), true);
  assert.equal(isTest('SPEC/É.mjs'), true);
  assert.equal(isTest('spec/é.mjs'), false);
});

test('a test path glob without a wildcard matches that path and what is under it, as a git pathspec does', () => {
  const isTest = checks.testPathMatcher(['spec', 'scripts/run-suite.mjs']);
  assert.equal(isTest('spec/unit/a.mjs'), true);
  assert.equal(isTest('scripts/run-suite.mjs'), true);
  assert.equal(isTest('specs/b.mjs'), false);
  assert.equal(isTest('scripts/run-suite.mjs.bak'), false);
});

test('a test path glob matches a path holding a newline, as git does', () => {
  assert.equal(checks.testPathMatcher(['spec/**'])('spec/a\nb.mjs'), true);
  assert.equal(checks.testPathMatcher(['**/*.test.*'])('x\ny/c.test.mjs'), true);
  assert.equal(checks.testPathMatcher(['**/f/**'])('d\ne/f/g.mjs'), true);
  assert.equal(checks.testPathMatcher(['spec'])('spec/a\nb.mjs'), true);
});

test('the fake git reads a ? in a glob as the test path matcher does, literally', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gg-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakeGit();
  const { mainRoot } = fake.init(root);
  writeFileSync(join(mainRoot, 'abc.mjs'), 'x\n');

  assert.equal(checks.testPathMatcher(['a?c.mjs'])('abc.mjs'), false);
  assert.deepEqual(await fake.git.untrackedPaths(mainRoot, { include: 'all', within: { globs: ['a?c.mjs'] } }), []);
});

test('a response Check with allOf names each failed condition', () => {
  const response = {
    definitionOfDoneMet: false,
    redGreenEvidenceOk: true,
    findings: [
      { severity: 'blocker', file: 'lib/a.mjs', issue: 'Throws', fix: '' },
      { severity: 'minor', file: 'lib/b.mjs', issue: 'Naming', fix: '' },
      { severity: 'major', file: 'lib/c.mjs', issue: 'Off by one', fix: '' },
    ],
  };
  const result = checks.responseCheck(response, {
    allOf: [
      { field: 'definitionOfDoneMet', is: true },
      { field: 'redGreenEvidenceOk', is: true },
      { none: 'findings', where: { severity: ['blocker', 'major'] } },
    ],
  });
  assert.deepEqual(result, {
    passed: false,
    reasons: [
      'definitionOfDoneMet is false, expected true',
      'findings has 2 of 3 items where severity is blocker or major; expected none',
    ],
  });
});

test('a response condition without where names its list alone', () => {
  const result = checks.responseCheck({ findings: [] }, { any: 'findings' });
  assert.deepEqual(result, { passed: false, reasons: ['findings has 0 of 0 items; expected at least one'] });
});

test('a count condition without a comparison fails, naming it', () => {
  const result = checks.responseCheck({ findings: [] }, { count: 'findings', where: {} });
  assert.deepEqual(result, { passed: false, reasons: ['the count of findings names no comparison'] });
});

test('an all condition fails when only some items match where', () => {
  const findings = [
    { severity: 'major', file: 'b', issue: 'bug', fix: '' },
    { severity: 'minor', file: 'a', issue: 'nit', fix: '' },
  ];
  const result = checks.responseCheck({ findings }, { all: 'findings', where: { severity: 'minor' } });
  assert.deepEqual(result, {
    passed: false,
    reasons: ['findings has 1 of 2 items where severity is minor; expected all'],
  });
});

// Each blocker or major marked for the owner needs a question that names its id (#802).
const FIX_ASKED = {
  none: 'findings',
  where: { severity: ['blocker', 'major'], ownerDecides: true },
  unnamedIn: { list: 'forOwner', field: 'findings' },
};
const MARKED = [
  { id: 'R1', severity: 'major', ownerDecides: true },
  { id: 'R2', severity: 'blocker', ownerDecides: true },
  { id: 'R3', severity: 'major', ownerDecides: true },
];

test('markedIds gives each item a none condition with unnamedIn matches by where, asked about or not', () => {
  const response = {
    findings: [...MARKED, { id: 'R4', severity: 'minor', ownerDecides: true }],
    risks: [{ id: 'K1', open: true }],
    forOwner: [{ findings: ['R1'] }],
  };
  const { none: list, where, unnamedIn } = FIX_ASKED;
  assert.deepEqual(
    {
      none: checks.markedIds(response, FIX_ASKED),
      allOf: checks.markedIds(response, {
        allOf: [FIX_ASKED, { none: 'risks', where: { open: true }, unnamedIn }, { field: 'claim', is: 'ok' }],
      }),
      'nothing matched': checks.markedIds({ findings: [], forOwner: [] }, FIX_ASKED),
      'no unnamedIn': checks.markedIds(response, { none: list, where }),
      any: checks.markedIds(response, { any: list, where, unnamedIn }),
      all: checks.markedIds(response, { all: list, where, unnamedIn }),
      count: checks.markedIds(response, { count: list, where, unnamedIn, '=': 0 }),
    },
    {
      none: ['R1', 'R2', 'R3'],
      allOf: ['R1', 'R2', 'R3', 'K1'],
      'nothing matched': [],
      'no unnamedIn': [],
      any: [],
      all: [],
      count: [],
    },
  );
});

// The ways a sent-back response can drop the mark of `id` (#813).
const DROPS: Record<string, (id: string) => object[]> = {
  'mark set to false': (id) => MARKED.map((item) => (item.id === id ? { ...item, ownerDecides: false } : item)),
  'severity lowered': (id) => MARKED.map((item) => (item.id === id ? { ...item, severity: 'minor' } : item)),
  'left out': (id) => MARKED.filter((item) => item.id !== id),
  'given a new id': (id) => MARKED.map((item) => (item.id === id ? { ...item, id: 'R9' } : item)),
};
const MARKED_IDS = MARKED.map(({ id }) => id);

test('a response fails for each id marked in one sent back that it no longer marks, asked about or not', () => {
  const forOwner = [{ findings: [...MARKED_IDS, 'R9'] }];
  const reasons = Object.fromEntries(
    Object.entries(DROPS).map(([way, findings]) => [
      way,
      MARKED_IDS.map((id) => checks.responseCheck({ findings: findings(id), forOwner }, FIX_ASKED, MARKED_IDS).reasons),
    ]),
  );
  const eachDropped = [
    ['a response sent back in this Visit marked R1, and this one no longer does'],
    ['a response sent back in this Visit marked R2, and this one no longer does'],
    ['a response sent back in this Visit marked R3, and this one no longer does'],
  ];
  assert.deepEqual(reasons, {
    'mark set to false': eachDropped,
    'severity lowered': eachDropped,
    'left out': eachDropped,
    'given a new id': eachDropped,
  });
});

test('a response that drops two marks and leaves the third unasked fails for both faults', () => {
  const findings = [MARKED[0], { ...MARKED[1], ownerDecides: false }];
  assert.deepEqual(checks.responseCheck({ findings, forOwner: [] }, FIX_ASKED, MARKED_IDS), {
    passed: false,
    reasons: [
      'findings has 1 of 2 items where severity is blocker or major and ownerDecides is true ' +
        'that no forOwner item names in findings (R1); expected none',
      'a response sent back in this Visit marked R2, R3, and this one no longer does',
    ],
  });
});

test('under allOf an id marked in a response sent back fails only once no condition marks it', () => {
  const { unnamedIn } = FIX_ASKED;
  const bothLists = { allOf: [FIX_ASKED, { none: 'risks', where: { open: true }, unnamedIn }] };
  const forOwner = [{ findings: ['R1', 'K1'] }];
  const reasonsWith = (open: boolean) =>
    checks.responseCheck({ findings: [MARKED[0]], risks: [{ id: 'K1', open }], forOwner }, bothLists, ['R1', 'K1'])
      .reasons;
  assert.deepEqual(
    { 'both kept': reasonsWith(true), 'one dropped': reasonsWith(false) },
    {
      'both kept': [],
      'one dropped': ['a response sent back in this Visit marked K1, and this one no longer does'],
    },
  );
});

test('unnamedIn fails a marked finding beside a question that names it only in its evidence', () => {
  const response = {
    findings: [{ id: 'R1', severity: 'major', ownerDecides: true }],
    forOwner: [{ id: 'R2', findings: [], evidence: 'R1: the write is lost' }],
  };
  assert.deepEqual(checks.responseCheck(response, FIX_ASKED), {
    passed: false,
    reasons: [
      'findings has 1 of 1 items where severity is blocker or major and ownerDecides is true ' +
        'that no forOwner item names in findings (R1); expected none',
    ],
  });
});

test('unnamedIn names every marked finding when the response asks no question', () => {
  assert.deepEqual(checks.responseCheck({ findings: MARKED, forOwner: [] }, FIX_ASKED), {
    passed: false,
    reasons: [
      'findings has 3 of 3 items where severity is blocker or major and ownerDecides is true ' +
        'that no forOwner item names in findings (R1, R2, R3); expected none',
    ],
  });
});

test('unnamedIn finds the one marked finding left unasked, whichever it is', () => {
  const leftUnasked = MARKED.map(({ id: unasked }) => {
    const forOwner = MARKED.filter(({ id }) => id !== unasked).map(({ id }) => ({ findings: [id] }));
    return checks.responseCheck({ findings: MARKED, forOwner }, FIX_ASKED).reasons;
  });
  const reason = (id: string) =>
    'findings has 1 of 3 items where severity is blocker or major and ownerDecides is true ' +
    `that no forOwner item names in findings (${id}); expected none`;
  assert.deepEqual(leftUnasked, [[reason('R1')], [reason('R2')], [reason('R3')]]);
});

test('unnamedIn passes when one question names several marked findings and another the rest', () => {
  const forOwner = [{ findings: ['R1', 'R3'] }, { findings: ['R2'] }];
  assert.deepEqual(checks.responseCheck({ findings: MARKED, forOwner }, FIX_ASKED), { passed: true, reasons: [] });
});

test('unnamedIn asks nothing of a finding where leaves out', () => {
  const response = {
    findings: [
      { id: 'R1', severity: 'major', ownerDecides: true },
      { id: 'R2', severity: 'minor', ownerDecides: true },
      { id: 'R3', severity: 'major', ownerDecides: false },
    ],
    forOwner: [{ findings: ['R1'] }],
  };
  assert.deepEqual(checks.responseCheck(response, FIX_ASKED), { passed: true, reasons: [] });
});

test('unnamedIn counts the unnamed items alone in every form of a list condition', () => {
  const response = { items: [{ id: 'I1' }, { id: 'I2' }], questions: [{ about: ['I2'] }] };
  const unnamedIn = { list: 'questions', field: 'about' };
  const held = {
    none: checks.responseCheck(response, { none: 'items', unnamedIn }).passed,
    any: checks.responseCheck(response, { any: 'items', unnamedIn }).passed,
    all: checks.responseCheck(response, { all: 'items', unnamedIn }).passed,
    'count = 1': checks.responseCheck(response, { count: 'items', '=': 1, unnamedIn }).passed,
  };
  assert.deepEqual(held, { none: false, any: true, all: false, 'count = 1': true });
});
