import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, matchesGlob, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as runSuite from '../../scripts/run-suite.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const launcherUrl = new URL('../../scripts/run-suite.ts', import.meta.url);
// The machine's own cap, as the launcher computes it; the cases assert the rest of the command line literally.
const concurrency = `--test-concurrency=${Math.min(12, Math.max(1, availableParallelism() - 1))}`;
// ADR 0018: Prettier, ESLint and tsc run as node plus each package's own bin script, before the tests, in every stage.
const checks = [
  ['node_modules/prettier/bin/prettier.cjs', '--check', '.'],
  ['node_modules/eslint/bin/eslint.js', '.'],
  ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
];
// Each test step gives every case the one case timeout (#600, D5 A).
const caseLimit = ['--test-timeout=900000'];

test('the full stage runs node --test over the whole suite in the repo root, at most twelve files at once', () => {
  const suite = runSuite.suiteCommand({}, []);
  assert.equal(suite.command, process.execPath);
  assert.deepEqual(suite.steps.at(-1), [...caseLimit, '--test', concurrency]);
  assert.equal(resolve(suite.cwd), resolve(root));
});

test('the full stage runs the format check, lint and the type check before the tests', () => {
  assert.deepEqual(runSuite.suiteCommand({}, []).steps, [...checks, [...caseLimit, '--test', concurrency]]);
});

test('the fast stage runs the format check, lint and the type check before the tests', () => {
  assert.deepEqual(runSuite.suiteCommand({}, ['fast']).steps, [
    ...checks,
    [...caseLimit, '--test', concurrency, 'test/unit/**/*.test.{mjs,ts}'],
  ]);
});

test('the fast stage runs only test/unit and the contract suites it is given', () => {
  const suite = runSuite.suiteCommand({}, ['fast', 'sqlite', 'git']);
  assert.deepEqual(suite.steps.at(-1), [
    ...caseLimit,
    '--test',
    concurrency,
    'test/unit/**/*.test.{mjs,ts}',
    'test/contract/sqlite/**/*.test.{mjs,ts}',
    'test/contract/git/**/*.test.{mjs,ts}',
  ]);
  assert.equal(resolve(suite.cwd), resolve(root));
});

test('the fast stage with no boundary runs only test/unit', () => {
  assert.deepEqual(runSuite.suiteCommand({}, ['fast']).steps.at(-1), [
    ...caseLimit,
    '--test',
    concurrency,
    'test/unit/**/*.test.{mjs,ts}',
  ]);
});

test('the check stage runs the format check, lint and the type check and no tests', () => {
  assert.deepEqual(runSuite.suiteCommand({}, ['check']).steps, checks);
});

test('the full stage takes a census', () => {
  assert.equal(runSuite.suiteCommand({}, []).census, true);
});

test('the fast stage takes a census', () => {
  assert.equal(runSuite.suiteCommand({}, ['fast']).census, true);
});

test('the check stage takes no census: it runs no tests', () => {
  assert.equal(runSuite.suiteCommand({}, ['check']).census, undefined);
});

// test/unit/ may not reach process boundaries, and a forced exit could lose the one process's report (#290).
test('the coverage stage takes no census', () => {
  assert.equal(runSuite.suiteCommand({}, ['coverage']).census, undefined);
});

test('every stage that runs tests takes a temp census, and the check stage does not', () => {
  assert.equal(runSuite.suiteCommand({}, []).tempCensus, true);
  assert.equal(runSuite.suiteCommand({}, ['fast']).tempCensus, true);
  assert.equal(runSuite.suiteCommand({}, ['coverage']).tempCensus, true);
  assert.equal(runSuite.suiteCommand({}, ['check']).tempCensus, undefined);
});

test('a temp census of an empty directory passes, says nothing was left and removes it', (t) => {
  const directory = tempDirectory.tempDirectory(t, 'gg-temp-census-');
  assert.deepEqual(runSuite.tempCensus(directory), { failed: false, report: 'temp census: nothing left' });
  assert.equal(existsSync(directory), false);
});

test('a temp census fails naming each entry left, then removes the directory', (t) => {
  const directory = tempDirectory.tempDirectory(t, 'gg-temp-census-');
  mkdirSync(join(directory, 'sample-left'));
  writeFileSync(join(directory, 'sample-left', 'inner.txt'), '');
  writeFileSync(join(directory, 'left.txt'), '');
  assert.deepEqual(runSuite.tempCensus(directory), {
    failed: true,
    report:
      'temp census: this stage left 2 in its temp directory, now removed; a case removes what it makes:\n' +
      '  left.txt\n  sample-left/',
  });
  assert.equal(existsSync(directory), false);
});

// node keeps its compile cache there on purpose when a step enables it, as Prettier, ESLint and tsc do.
test("a temp census passes over node's compile cache", (t) => {
  const directory = tempDirectory.tempDirectory(t, 'gg-temp-census-');
  mkdirSync(join(directory, 'node-compile-cache'));
  assert.deepEqual(runSuite.tempCensus(directory), { failed: false, report: 'temp census: nothing left' });
  assert.equal(existsSync(directory), false);
});

test("a temp census fails naming a file left under the compile cache's name, which is a directory", (t) => {
  const directory = tempDirectory.tempDirectory(t, 'gg-temp-census-');
  writeFileSync(join(directory, 'node-compile-cache'), '');
  assert.deepEqual(runSuite.tempCensus(directory), {
    failed: true,
    report:
      'temp census: this stage left 1 in its temp directory, now removed; a case removes what it makes:\n' +
      '  node-compile-cache',
  });
});

// ADR 0016, amended: a unit test imports the launcher, so what it loads of lib/ is loaded on demand.
test('the launcher loads from lib/ only the job calls and their two imports, and only on demand', async () => {
  const source = await readFile(launcherUrl, 'utf8');
  const loaded = new Set([...source.matchAll(/import\('\.\.\/lib\/([^']+)'\)/g)].map((match) => match[1]));
  assert.deepEqual([...loaded].sort(), ['command-cleanup.ts', 'containment.ts']);
  assert.doesNotMatch(source, /^import (?!type )[^;]*\.\.\/lib\//m);
  // What each loaded module loads at run time is loaded too; a Set's loop visits what it adds.
  for (const name of loaded) {
    const text = await readFile(new URL(`../../lib/${name}`, import.meta.url), 'utf8');
    for (const match of text.matchAll(/^(?:import|export) (?!type )[^;]*from '\.\/([^']+)'/gm)) loaded.add(match[1]);
  }
  assert.deepEqual([...loaded].sort(), ['command-cleanup.ts', 'containment.ts', 'process-list.ts']);
});

test('the check stage takes no boundary names', () => {
  assert.throws(() => runSuite.suiteCommand({}, ['check', 'git']), {
    name: 'SuiteUsageError',
    message: /^usage: node scripts\/run-suite\.ts \[fast \[boundary \.\.\.\]\]\n\s+node scripts\/run-suite\.ts check\n/,
  });
});

test('the coverage stage runs test/unit in one process over lib/ outside its boundaries, with no checks', () => {
  const suite = runSuite.suiteCommand({}, ['coverage']);
  assert.deepEqual(suite.steps, [
    [
      ...caseLimit,
      '--test',
      '--test-isolation=none',
      '--experimental-test-coverage',
      '--test-coverage-include-all',
      '--test-coverage-include=lib/**',
      '--test-coverage-exclude=lib/exec.ts',
      '--test-coverage-exclude=lib/git.ts',
      '--test-coverage-exclude=lib/git-temp-index.ts',
      '--test-coverage-exclude=lib/git-default-branch.ts',
      '--test-coverage-exclude=lib/git-removal.ts',
      '--test-coverage-exclude=lib/git-rescue.ts',
      '--test-coverage-exclude=lib/git-status.ts',
      '--test-coverage-exclude=lib/process-tree.ts',
      '--test-coverage-exclude=lib/job-watcher.ts',
      '--test-coverage-exclude=lib/snapshot-worker.ts',
      '--test-coverage-exclude=lib/containment.ts',
      '--test-coverage-exclude=lib/process-list.ts',
      '--test-coverage-exclude=lib/containment-gate.ts',
      '--test-coverage-exclude=lib/command-shim.ts',
      '--test-coverage-exclude=lib/launch-clock.ts',
      '--test-coverage-exclude=lib/containment-probe.ts',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=lcov',
      '--test-reporter-destination=coverage/lcov.info',
      'test/unit/**/*.test.{mjs,ts}',
    ],
  ]);
  assert.equal(suite.coverage, true);
});

test('coverage totals sum every file of an lcov report, floored to two places', () => {
  const lcov = [
    'SF:lib/a.ts',
    'FNF:2',
    'FNH:2',
    'BRF:4',
    'BRH:1',
    'LH:2',
    'LF:3',
    'end_of_record',
    'SF:lib/b.mjs',
    'FNF:1',
    'FNH:0',
    'LH:0',
    'LF:3',
    'end_of_record',
    '',
  ].join('\r\n');
  assert.deepEqual(runSuite.coverageTotals(lcov), { lines: 33.33, functions: 66.66 });
});

test('coverage below the floor is reported, figure by figure', () => {
  assert.deepEqual(runSuite.belowFloor({ lines: 98.99, functions: 98.5 }, { lines: 99, functions: 98.5 }), [
    'lines 98.99 < 99',
  ]);
});

test('coverage at or above the floor holds', () => {
  assert.deepEqual(runSuite.belowFloor({ lines: 99, functions: 99.2 }, { lines: 99, functions: 98.5 }), []);
});

// ADR 0016: anything outside the closed set stops the launcher before it runs anything.
const refused: [string, string[]][] = [
  ['a node flag in place of the stage', ['--import=x']],
  ['a stage other than fast', ['full']],
  ['a flag after fast', ['fast', '--test-name-pattern=x']],
  ['a path after fast', ['fast', '../lib']],
  ['a glob after fast', ['fast', '*']],
  ['an unknown boundary', ['fast', 'nope']],
  ['a boundary in the wrong case', ['fast', 'GIT']],
  ['a file under test/contract that is not a directory', ['fast', 'git/git.test.mjs']],
  ['an argument after coverage', ['coverage', 'update']],
  ['a flag after coverage', ['coverage', '--test-name-pattern=x']],
  ['an argument after changed', ['changed', 'main']],
  ['a path after changed', ['changed', 'test/e2e/run-suite.test.ts']],
  ['a flag after changed', ['changed', '--test-name-pattern=x']],
];
for (const [what, argv] of refused) {
  test(`the launcher refuses ${what}`, () => {
    assert.throws(() => runSuite.suiteCommand({}, argv), {
      name: 'SuiteUsageError',
      message: /^usage: node scripts\/run-suite\.ts \[fast \[boundary \.\.\.\]\]/,
    });
  });
}

const UNIT = 'test/unit/**/*.test.{mjs,ts}';
// What the changed stage may be given, by kind: each kept path is a test file of a size directory, each dropped one is
// not. A deleted kept path is dropped too.
const keptPaths = [
  'test/unit/run-suite.test.ts',
  'test/unit/sample/nested.test.ts',
  'test/contract/git/git.test.ts',
  'test/contract/sqlite/sqlite.contract.test.ts',
  'test/e2e/run-suite.test.ts',
  'test/e2e/run.branches.test.ts',
];
const droppedPaths = [
  'test/support/temp-directory.ts',
  'test/support/sample.test.ts',
  'test/fixtures/example/gg.json',
  'test/fixtures/sample.test.ts',
  'test/unit/layout.ts',
  'test/unit.test.ts',
  'test/e2e/sample.test.ts.snap',
  'test/contract/git/sample.json',
  'lib/run.ts',
  'lib/sample.test.ts',
  'scripts/run-suite.ts',
  'docs/testing.md',
  'AGENTS.md',
];

for (const path of keptPaths) {
  test(`the changed stage runs ${path} when it changed, with test/unit`, () => {
    assert.deepEqual(
      runSuite.changedTests([path], () => true),
      [UNIT, path],
    );
  });

  test(`the changed stage leaves out ${path} when it was deleted, and still runs test/unit`, () => {
    assert.deepEqual(
      runSuite.changedTests([path], () => false),
      [UNIT],
    );
  });
}

for (const path of droppedPaths) {
  test(`the changed stage selects nothing for ${path}, which is not a test file, and still runs test/unit`, () => {
    assert.deepEqual(
      runSuite.changedTests([path], () => true),
      [UNIT],
    );
  });
}

test('the changed stage with nothing changed runs test/unit alone', () => {
  assert.deepEqual(
    runSuite.changedTests([], () => true),
    [UNIT],
  );
});

test('the changed stage keeps each changed test file of a mixed change and drops the rest', () => {
  const deleted = 'test/e2e/run.branches.test.ts';
  const paths = [
    'lib/run.ts',
    'test/contract/git/git.test.ts',
    deleted,
    'test/e2e/run-suite.test.ts',
    'test/support/x.ts',
  ];
  assert.deepEqual(
    runSuite.changedTests(paths, (path) => path !== deleted),
    [UNIT, 'test/contract/git/git.test.ts', 'test/e2e/run-suite.test.ts'],
  );
});

test('the usage names the changed stage', () => {
  assert.match(new runSuite.SuiteUsageError().message, /^\s+node scripts\/run-suite\.ts changed$/m);
});

test("docs/testing.md's stages table lists the changed stage", async () => {
  const testing = await readFile(new URL('../../docs/testing.md', import.meta.url), 'utf8');
  assert.match(testing, /^\|.*`node scripts\/run-suite\.ts changed`.*\|$/m);
});

test('every list of the stages that take a census names the changed stage', async () => {
  const lists: { file: string; list: string }[] = [];
  for (const file of ['docs/testing.md', 'docs/layout.md', 'AGENTS.md']) {
    const text = await readFile(new URL(`../../${file}`, import.meta.url), 'utf8');
    for (const match of text.matchAll(/\bfull(?:,| and) fast\b[^.|]*?stages?\b/g))
      lists.push({ file, list: match[0].replace(/\s+/g, ' ') });
  }
  assert.ok(
    lists.some(({ file }) => file === 'docs/layout.md'),
    "the launcher's row in docs/layout.md is read",
  );
  assert.deepEqual(
    lists.filter(({ list }) => !list.includes('changed')),
    [],
  );
});

test('ADR 0016 has an amendment for #579 naming the changed stage', async () => {
  const adr = await readFile(
    new URL('../../docs/adr/0016-the-suite-launcher-takes-a-stage-from-a-closed-set.md', import.meta.url),
    'utf8',
  );
  const amendments = adr.split(/\r?\n\r?\n/).filter((paragraph) => paragraph.startsWith('Amended'));
  assert.ok(
    amendments.some((paragraph) => paragraph.includes('#579') && paragraph.includes('`changed`')),
    'no Amended paragraph names #579 and `changed`',
  );
});

test('the codex rule names the changed stage in its justification and examples', async () => {
  const text = await readFile(new URL('../../.codex/rules/test.rules', import.meta.url), 'utf8');
  assert.match(/justification\s*=\s*"([^"]*)"/.exec(text)?.[1] ?? '', /\bchanged\b/);
  assert.match(/\bmatch\s*=\s*\[([^\]]*)\]/.exec(text)?.[1] ?? '', /"node scripts\/run-suite\.ts changed"/);
});

test('suiteCommand drops NODE_OPTIONS, NODE_PATH and npm_config_* and keeps the rest', () => {
  const { env } = runSuite.suiteCommand(
    { NODE_OPTIONS: '--import=x', NODE_PATH: 'p', npm_config_node_options: '--import=x', KEEP: '1' },
    [],
  );
  assert.deepEqual(env, { KEEP: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
});

test("suiteCommand gives git an empty global config and no system config, in place of the caller's", () => {
  const { env } = runSuite.suiteCommand({ git_config_global: 'C:/Users/dev/.gitconfig', Git_Config_NoSystem: '0' }, []);
  assert.deepEqual(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
});

test('the launcher is not a default node --test file', async () => {
  await readFile(launcherUrl);
  const patterns = [
    '**/*.test.{cjs,mjs,js,cts,mts,ts}',
    '**/*-test.{cjs,mjs,js,cts,mts,ts}',
    '**/*_test.{cjs,mjs,js,cts,mts,ts}',
    '**/test-*.{cjs,mjs,js,cts,mts,ts}',
    '**/test.{cjs,mjs,js,cts,mts,ts}',
    '**/test/**/*.{cjs,mjs,js,cts,mts,ts}',
  ];
  assert.deepEqual(
    patterns.filter((pattern) => matchesGlob('scripts/run-suite.ts', pattern)),
    [],
  );
});

test('the codex rule allows only node scripts/run-suite.ts and has no BOM', async () => {
  const bytes = await readFile(new URL('../../.codex/rules/test.rules', import.meta.url));
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.toString('utf8');
  assert.equal(text.match(/prefix_rule\(/g)?.length, 1);
  assert.match(text, /pattern\s*=\s*\[\s*"node"\s*,\s*"scripts\/run-suite\.ts"\s*\]/);
  assert.match(text, /decision\s*=\s*"allow"/);
});

test('npm test is the launcher', async () => {
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(pkg.scripts.test, 'node scripts/run-suite.ts');
  const agents = await readFile(new URL('../../AGENTS.md', import.meta.url), 'utf8');
  assert.match(agents, /^- test: `node scripts\/run-suite\.ts`/m);
  const layout = await readFile(new URL('../../docs/layout.md', import.meta.url), 'utf8');
  assert.match(layout, /^\| `scripts\/run-suite\.ts` \|/m, 'docs/layout.md lists scripts/run-suite.ts');
});
