import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, getPriority, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as runSuite from '../../scripts/run-suite.ts';
import * as gitShell from '../support/git-shell.ts';
import * as processProbe from '../support/process-probe.ts';
import * as options from '../support/shell-case-options.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const launcher = fileURLToPath(new URL('../../scripts/run-suite.ts', import.meta.url));
// A synchronous spawn blocks the event loop, so no case timeout can fire while it runs: each carries this bound.
const SPAWN_TIMEOUT_MS = 120_000;

test('the launcher exits 2 with its usage and runs nothing for an argument outside its closed set', () => {
  const result = spawnSync(process.execPath, [launcher, 'fast', '--import=x'], {
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage: node scripts\/run-suite\.ts \[fast \[boundary \.\.\.\]\]/);
});

test('the launcher exits 2 with its usage and runs nothing for an argument after check', (t) => {
  const copy = launcherCopy(t);
  const result = copy.run(['check', 'git']);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(
    result.stderr,
    /^usage: node scripts\/run-suite\.ts \[fast \[boundary \.\.\.\]\]\n\s+node scripts\/run-suite\.ts check\n/,
  );
  assert.equal(copy.steps(), '');
});

// A copy of the launcher in a temp repo whose Prettier, ESLint and tsc bin scripts are fakes that log their step and
// exit with the code a case gives; its one test file logs `tests`. Each step appends to steps.log, so the log is what
// ran, in order. A copy that `leaves` a process has it named in leak.pid: first in, first out, so that process is ended
// and the copy removed before tempDirectory's own removal. The retries are for here alone: a process just ended holds
// its working directory for a moment, while anywhere else an EPERM on removal is a case's own mistake showing.
function launcherCopy(t: TestContext, { prettier = 0, eslint = 0, tsc = 0, installed = true, leaves = false } = {}) {
  let copyRoot = '';
  if (leaves)
    t.after(() => {
      if (!copyRoot) return; // no copy was made, so a leak.pid in the working directory is not this case's
      processProbe.endProcessIn(join(copyRoot, 'leak.pid'));
      rmSync(copyRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    });
  const root = tempDirectory.tempDirectory(t, 'gg-run-suite-');
  copyRoot = root;
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'test', 'contract'), { recursive: true });
  mkdirSync(join(root, 'test', 'unit'));
  mkdirSync(join(root, 'test', 'support'));
  mkdirSync(join(root, 'lib'));
  copyFileSync(launcher, join(root, 'scripts', 'run-suite.ts'));
  copyFileSync(join(dirname(launcher), 'temp-census.ts'), join(root, 'scripts', 'temp-census.ts'));
  for (const name of ['containment.ts', 'command-cleanup.ts', 'process-list.ts'])
    copyFileSync(fileURLToPath(new URL(`../../lib/${name}`, import.meta.url)), join(root, 'lib', name));
  // Each test step loads the case timeout guard, which reads the shared timeout.
  for (const name of ['case-timeout-guard.ts', 'case-timeout.ts'])
    copyFileSync(fileURLToPath(new URL(`../support/${name}`, import.meta.url)), join(root, 'test', 'support', name));
  const step = (name: string, code: number) =>
    `require('node:fs').appendFileSync('steps.log', '${name}\\n'); process.exit(${code});\n`;
  if (installed) {
    mkdirSync(join(root, 'node_modules', 'prettier', 'bin'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'eslint', 'bin'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'typescript', 'bin'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), step('prettier', prettier));
    writeFileSync(join(root, 'node_modules', 'eslint', 'bin', 'eslint.js'), step('eslint', eslint));
    writeFileSync(join(root, 'node_modules', 'typescript', 'bin', 'tsc'), step('tsc', tsc));
  }
  writeFileSync(
    join(root, 'test', 'unit', 'steps.test.mjs'),
    "import { appendFileSync } from 'node:fs';\nappendFileSync('steps.log', 'tests\\n');\n",
  );
  // The runner running this file sets NODE_TEST_CONTEXT, which would make the copy's own node --test run no file.
  const { NODE_TEST_CONTEXT: _runnerContext, ...env } = process.env;
  const run = (argv: string[], nodeFlags: string[] = [], given: Record<string, string> = {}) =>
    spawnSync(process.execPath, [...nodeFlags, join(root, 'scripts', 'run-suite.ts'), ...argv], {
      encoding: 'utf8',
      timeout: SPAWN_TIMEOUT_MS,
      env: { ...env, ...given },
    });
  const steps = () => (existsSync(join(root, 'steps.log')) ? readFileSync(join(root, 'steps.log'), 'utf8') : '');
  return { root, run, steps };
}

// A copy whose one test leaves a detached process running, holding no pipe, so nothing but a census shows it: it writes
// the process's pid to leak.pid, and the process's command line carries a mark to find it by. Ended when the case ends,
// for a stage that left it running. A failing copy's test also fails.
function leakyCopy(t: TestContext, { fails = false } = {}) {
  const copy = launcherCopy(t, { leaves: true });
  const pidFile = join(copy.root, 'leak.pid');
  writeFileSync(
    join(copy.root, 'test', 'unit', 'leak.test.mjs'),
    `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
test('leaves a process running', () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000) // sample-leftover-café'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  writeFileSync('leak.pid', String(child.pid));
  if (${fails}) throw new Error('fails on purpose');
});
`,
  );
  return { ...copy, pidFile };
}

// One process runs every test file, so a test calling process.exit(0) ends the whole stage with exit 0 and no report.
// What an earlier run left must not pass for this run's report (#285).
function endedEarly(t: TestContext) {
  const copy = launcherCopy(t);
  writeFileSync(join(copy.root, 'test', 'unit', 'early.test.mjs'), 'process.exit(0);\n');
  mkdirSync(join(copy.root, 'coverage'));
  writeFileSync(join(copy.root, 'coverage', 'lcov.info'), 'SF:lib/a.ts\nFNF:1\nFNH:1\nLF:1\nLH:1\nend_of_record\n');
  return copy;
}

// A temp directory of the copy's own, as every platform's node finds it, so what a stage leaves in it is the stage's
// alone. Node's test runner keeps its coverage in a node-coverage-* directory there and removes it only in its own
// teardown, which a process.exit skips (#377).
function ownTemp(root: string) {
  const temp = join(root, 'tmp');
  mkdirSync(temp);
  return { temp, env: { TEMP: temp, TMP: temp, TMPDIR: temp } };
}

test("a coverage stage whose test ends the process early fails, and does not read an earlier run's report", (t) => {
  const copy = endedEarly(t);
  const result = copy.run(['coverage']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /measured no lines/);
});

test('a coverage stage whose test ends the process early leaves nothing in the temp directory', (t) => {
  const copy = endedEarly(t);
  const { temp, env } = ownTemp(copy.root);
  assert.equal(copy.run(['coverage'], [], env).status, 1);
  assert.deepEqual(readdirSync(temp), []);
});

test('a coverage stage that measures no lines fails, and leaves nothing in the temp directory', (t) => {
  const copy = launcherCopy(t);
  const { temp, env } = ownTemp(copy.root);
  rmSync(join(copy.root, 'lib'), { recursive: true }); // nothing to measure
  const result = copy.run(['coverage'], [], env);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /measured no lines/);
  assert.deepEqual(readdirSync(temp), []);
});

// A copy whose one test makes a temp directory and never removes it, as a case that skips its cleanup does.
function untidyCopy(t: TestContext) {
  const copy = launcherCopy(t);
  writeFileSync(
    join(copy.root, 'test', 'unit', 'untidy.test.mjs'),
    `import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
mkdtempSync(join(tmpdir(), 'sample-left-'));
`,
  );
  return copy;
}

test('a coverage stage fails when a case leaves a temp directory, names it and removes it', (t) => {
  const copy = untidyCopy(t);
  // One module its test covers whole, so the coverage figures pass and only the temp census can fail the stage.
  rmSync(join(copy.root, 'lib'), { recursive: true });
  mkdirSync(join(copy.root, 'lib'));
  writeFileSync(join(copy.root, 'lib', 'one.ts'), 'export const one = () => 1;\n');
  writeFileSync(join(copy.root, 'test', 'unit', 'one.test.mjs'), "import { one } from '../../lib/one.ts';\none();\n");
  const { temp, env } = ownTemp(copy.root);
  const result = copy.run(['coverage'], [], env);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^ {2}sample-left-\w{6}\/$/m);
  assert.deepEqual(readdirSync(temp), []);
});

test('the check stage runs the format check, lint and the type check in that order, no tests, and exits 0', (t) => {
  const copy = launcherCopy(t);
  const result = copy.run(['check']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(copy.steps(), 'prettier\neslint\ntsc\n');
});

test('a failing lint step stops the check stage with its exit code before the type check', (t) => {
  const copy = launcherCopy(t, { eslint: 3 });
  assert.equal(copy.run(['check']).status, 3);
  assert.equal(copy.steps(), 'prettier\neslint\n');
});

test('the check stage takes no census and says nothing of one', (t) => {
  const result = launcherCopy(t).run(['check']);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /census/);
});

test('the process a census names is ended, and none is left after the stage', options.WIN_CASE, async (t) => {
  const copy = leakyCopy(t);
  assert.equal(copy.run(['fast']).status, 1);
  const pid = processProbe.pidIn(copy.pidFile);
  assert.ok(pid > 0, 'the sample case never started its process');
  await processProbe.waitFor(() => !processProbe.alive(pid), t.signal); // one left running fails at the case timeout
});

test(
  'a stage whose tests fail still names what they left running, and exits with their code',
  options.WIN_CASE,
  (t) => {
    const copy = leakyCopy(t, { fails: true });
    const result = copy.run(['fast']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /fails on purpose/);
    assert.match(result.stderr, /sample-leftover/);
  },
);

// The stage's first step is a process in the job too, and its exit code, unlike the test runner's, is not the census's.
test('a first step that fails and leaves a process keeps its code, and the census names it', options.WIN_CASE, (t) => {
  const copy = launcherCopy(t, { leaves: true });
  const pidFile = join(copy.root, 'leak.pid');
  writeFileSync(
    join(copy.root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'),
    `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], {
  detached: true,
  stdio: 'ignore',
});
require('node:fs').writeFileSync('leak.pid', String(child.pid));
process.exit(4);
`,
  );
  const result = copy.run(['fast']);
  assert.equal(result.status, 4, result.stderr);
  assert.ok(result.stderr.includes(`pid ${processProbe.pidIn(pidFile)}: `), result.stderr);
});

// A developer's global core.fsmonitor=true starts git's daemon in each repository a test runs `git status` in (#300).
// Outside a repository git has no local config, so what it lists is everything it read.
test("a stage's tests run git with no global or system config, whatever the caller's", (t) => {
  const copy = launcherCopy(t);
  const developerConfig = join(copy.root, 'developer.gitconfig');
  writeFileSync(developerConfig, '[core]\n\tfsmonitor = true\n');
  writeFileSync(
    join(copy.root, 'test', 'unit', 'git-config.test.mjs'),
    `import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
writeFileSync('git-config.log', execFileSync('git', ['config', '--list', '--show-scope'], { encoding: 'utf8' }));
`,
  );
  const result = copy.run(['fast'], [], { GIT_CONFIG_GLOBAL: developerConfig });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(copy.root, 'git-config.log'), 'utf8'), '');
});

// The suite running this case is already at the idle class, which the copy would inherit, so the copy starts from
// normal priority: only a launcher that sets the class passes. Windows lets a process raise itself back to normal;
// elsewhere that takes privilege.
test("a stage's tests run at the idle class, whatever the caller's priority", options.WIN_CASE, (t) => {
  const copy = launcherCopy(t);
  writeFileSync(
    join(copy.root, 'test', 'unit', 'priority.test.mjs'),
    "import { writeFileSync } from 'node:fs';\nimport { getPriority } from 'node:os';\n" +
      "writeFileSync('priority.log', String(getPriority()));\n",
  );
  const caller = getPriority();
  t.after(() => setPriority(caller));
  setPriority(constants.priority.PRIORITY_NORMAL);
  const result = copy.run(['fast']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(copy.root, 'priority.log'), 'utf8'), String(constants.priority.PRIORITY_LOW));
});

// Run with node:ffi off, so it says the same on every platform: off Windows there is no boundary at all.
test('a stage with no boundary says the census did not run, and passes on its tests alone', (t) => {
  const result = launcherCopy(t).run(['fast'], ['--no-experimental-ffi']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^census did not run: /m);
});

for (const [stage, argv] of [
  ['full', []],
  ['fast', ['fast']],
] as [string, string[]][]) {
  test(`the ${stage} stage fails when a case leaves a process running, and names it`, options.WIN_CASE, (t) => {
    const copy = leakyCopy(t);
    const result = copy.run(argv);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^ℹ fail 0$/m);
    assert.ok(
      result.stderr.includes(`pid ${processProbe.pidIn(copy.pidFile)}: `),
      `the leftover's pid is not named: ${result.stderr}`,
    );
    assert.match(result.stderr, /setTimeout\(\(\) => \{\}, 600000\) \/\/ sample-leftover-café/);
  });

  test(`the ${stage} stage that leaves nothing says its census found nothing`, options.WIN_CASE, (t) => {
    const result = launcherCopy(t).run(argv);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /^census: no process left$/m);
  });

  test(`the ${stage} stage fails when a case leaves a temp directory, names it and removes it`, (t) => {
    const copy = untidyCopy(t);
    const { temp, env } = ownTemp(copy.root);
    const result = copy.run(argv, [], env);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^ℹ fail 0$/m);
    assert.match(result.stderr, /^ {2}sample-left-\w{6}\/$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  test(`the ${stage} stage that leaves nothing says its temp census found nothing`, (t) => {
    const copy = launcherCopy(t);
    const { temp, env } = ownTemp(copy.root);
    const result = copy.run(argv, [], env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /^temp census: nothing left$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
  test(`the ${stage} stage runs the format check, lint, the type check and the tests in that order and exits 0`, (t) => {
    const copy = launcherCopy(t);
    const result = copy.run(argv);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(copy.steps(), 'prettier\neslint\ntsc\ntests\n');
  });

  // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
  test(`a failing format check stops the ${stage} stage with its exit code before lint, the type check and the tests`, (t) => {
    const copy = launcherCopy(t, { prettier: 4 });
    assert.equal(copy.run(argv).status, 4);
    assert.equal(copy.steps(), 'prettier\n');
  });

  test(`a failing lint step stops the ${stage} stage with its exit code before the type check and the tests`, (t) => {
    const copy = launcherCopy(t, { eslint: 3 });
    assert.equal(copy.run(argv).status, 3);
    assert.equal(copy.steps(), 'prettier\neslint\n');
  });

  test(`a failing type check stops the ${stage} stage with its exit code before the tests`, (t) => {
    const copy = launcherCopy(t, { tsc: 2 });
    assert.equal(copy.run(argv).status, 2);
    assert.equal(copy.steps(), 'prettier\neslint\ntsc\n');
  });

  test(`the ${stage} stage without node_modules says to run npm ci and runs nothing`, (t) => {
    const copy = launcherCopy(t, { installed: false });
    const result = copy.run(argv);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      // eslint-disable-next-line @stylistic/max-len -- the expected message stays whole, so grep finds it
      /node_modules\/prettier\/bin\/prettier\.cjs and node_modules\/eslint\/bin\/eslint\.js and node_modules\/typescript\/bin\/tsc not found: run npm ci first/,
    );
    assert.equal(copy.steps(), '');
  });
}

// A test file whose one case carries `name`, so the stage's output shows whether it ran.
function sampleTest(root: string, path: string, name: string) {
  mkdirSync(join(root, dirname(path)), { recursive: true });
  writeFileSync(join(root, path), `import { test } from 'node:test';\ntest('${name}', () => {});\n`);
}

// A launcher copy that is a git repository: `test/e2e/` holds the committed test files `committed` names, `base` is
// the commit origin/<baseBranch> points at, and HEAD is a ticket branch off it. With `origin` false there is no
// remote-tracking ref at all.
function gitCopy(t: TestContext, { baseBranch = 'main', committed = [] as string[], origin = true } = {}) {
  const copy = launcherCopy(t);
  gitShell.sh(copy.root, 'init', '-q', '-b', baseBranch);
  gitShell.sh(copy.root, 'config', 'user.name', 't');
  gitShell.sh(copy.root, 'config', 'user.email', 't@t');
  for (const name of committed) sampleTest(copy.root, `test/e2e/${name}.test.ts`, `sample ${name} e2e case`);
  gitShell.sh(copy.root, 'add', '-A');
  gitShell.sh(copy.root, 'commit', '-q', '-m', 'base');
  if (origin) gitShell.sh(copy.root, 'update-ref', `refs/remotes/origin/${baseBranch}`, 'HEAD');
  gitShell.sh(copy.root, 'checkout', '-q', '-b', 'ticket');
  return copy;
}

const commit = (root: string) => {
  gitShell.sh(root, 'add', '-A');
  gitShell.sh(root, 'commit', '-q', '-m', 'ticket');
};

test('the changed stage runs test/unit and each changed test file: committed, staged, unstaged or untracked', (t) => {
  const copy = gitCopy(t, { committed: ['modified', 'edited', 'deleted', 'unchanged'] });
  sampleTest(copy.root, 'test/e2e/modified.test.ts', 'sample committed e2e case');
  commit(copy.root);
  sampleTest(copy.root, 'test/contract/sample/staged.test.ts', 'sample staged contract case');
  gitShell.sh(copy.root, 'add', 'test/contract/sample/staged.test.ts');
  sampleTest(copy.root, 'test/e2e/edited.test.ts', 'sample unstaged e2e case');
  sampleTest(copy.root, 'test/e2e/added.test.ts', 'sample untracked e2e case');
  rmSync(join(copy.root, 'test', 'e2e', 'deleted.test.ts'));
  const result = copy.run(['changed']);
  assert.equal(result.status, 0, result.stderr);
  for (const name of ['committed e2e', 'staged contract', 'unstaged e2e', 'untracked e2e'])
    assert.match(result.stdout, new RegExp(`sample ${name} case`));
  assert.doesNotMatch(result.stdout, /sample unchanged e2e case/);
  assert.equal(copy.steps(), 'prettier\neslint\ntsc\ntests\n');
  assert.match(result.stderr, /^temp census: nothing left$/m);
});

test('the changed stage with no test file changed runs test/unit alone', (t) => {
  const copy = gitCopy(t, { committed: ['unchanged'] });
  writeFileSync(join(copy.root, 'lib', 'sample.ts'), 'export const sample = 1;\n');
  sampleTest(copy.root, 'test/support/sample.test.ts', 'sample support case');
  commit(copy.root);
  const result = copy.run(['changed']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(copy.steps(), 'prettier\neslint\ntsc\ntests\n');
  assert.doesNotMatch(result.stdout, /sample (unchanged e2e|support) case/);
});

test("the changed stage compares with origin/<baseBranch> from the repository's gg.json", (t) => {
  const copy = gitCopy(t, { baseBranch: 'trunk' });
  gitShell.sh(copy.root, 'checkout', '-q', 'trunk');
  sampleTest(copy.root, 'test/e2e/trunk.test.ts', 'sample trunk e2e case');
  mkdirSync(join(copy.root, '.agents', 'gg'), { recursive: true });
  writeFileSync(join(copy.root, '.agents', 'gg', 'gg.json'), '{ "baseBranch": "trunk" }\n');
  commit(copy.root);
  // origin/main stays at the commit before the trunk test file, so a stage that compared with main would run it.
  gitShell.sh(copy.root, 'update-ref', 'refs/remotes/origin/main', 'refs/remotes/origin/trunk');
  gitShell.sh(copy.root, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  gitShell.sh(copy.root, 'checkout', '-q', 'ticket');
  gitShell.sh(copy.root, 'merge', '-q', '--ff-only', 'trunk');
  sampleTest(copy.root, 'test/e2e/added.test.ts', 'sample untracked e2e case');
  const result = copy.run(['changed']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /sample untracked e2e case/);
  assert.doesNotMatch(result.stdout, /sample trunk e2e case/);
});

test('the changed stage with no origin/<baseBranch> fails naming the ref and runs nothing', (t) => {
  const copy = gitCopy(t, { origin: false });
  const result = copy.run(['changed']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /origin\/main/);
  assert.equal(copy.steps(), '');
});

for (const [problem, text, reason] of [
  ['is not JSON', '{ "baseBranch": "main", }', 'is not JSON'],
  ['is a directory', null, 'is not JSON: EISDIR'],
  ['is not an object', '[]', 'must be a JSON object'],
  ['holds a baseBranch that is not a string', '{ "baseBranch": 5 }', 'baseBranch must be a string'],
] as const) {
  test(`the changed stage whose gg.json ${problem} fails naming the file and runs nothing`, (t) => {
    const copy = gitCopy(t);
    const file = join(copy.root, '.agents', 'gg', 'gg.json');
    mkdirSync(text === null ? file : dirname(file), { recursive: true });
    if (text !== null) writeFileSync(file, text);
    const result = copy.run(['changed']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /^changed: .*gg\.json/);
    assert.ok(result.stderr.includes(reason), result.stderr);
    assert.equal(copy.steps(), '');
  });
}

// Windows refuses to remove a directory a live process works in; elsewhere the removal succeeds. The child opens its
// working directory as it starts up, after the spawn event, so the census waits for the child's own word that it runs.
test('a temp census that cannot remove the directory still names each entry left', options.WIN_CASE, async (t) => {
  const directory = tempDirectory.tempDirectory(t, 'gg-temp-census-');
  writeFileSync(join(directory, 'one.txt'), '');
  mkdirSync(join(directory, 'held'));
  const holder = spawn(process.execPath, ['-e', "process.stdout.write('running'); setTimeout(() => {}, 600000)"], {
    cwd: join(directory, 'held'),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => holder.kill());
  // At the case's timeout too, before the after hooks: removing the directory throws while the holder works in it.
  t.signal.addEventListener('abort', () => holder.kill());
  await once(holder.stdout, 'data');
  const { failed, report } = runSuite.tempCensus(directory);
  holder.kill();
  await once(holder, 'exit');
  assert.equal(failed, true);
  assert.match(report, /not read or not removed: .+\n {2}held\/\n {2}one\.txt$/);
});
