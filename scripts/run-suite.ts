// The one command Codex may run outside its sandbox (ADR 0010). It takes a stage from a closed set (ADR 0016) and drops
// every environment variable that could make node load other code, and gives its steps' git no global or system
// config. The full, fast and changed stages run in a job it holds, and fail when a test leaves a process in it, and
// every stage that runs tests fails when one leaves something in its temp directory (docs/testing.md).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, constants, getPriority, setPriority, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type * as commandCleanup from '../lib/command-cleanup.ts';
import type * as containment from '../lib/containment.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const USAGE = `usage: node scripts/run-suite.ts [fast [boundary ...]]
       node scripts/run-suite.ts check
       node scripts/run-suite.ts coverage
       node scripts/run-suite.ts changed
  no arguments: the full suite
  fast: test/unit/, plus test/contract/<boundary>/ for each boundary named
  check: the format check, lint and the type check, no tests
  coverage: test/unit/ with line and function coverage of lib/, held at or above a fixed floor
  changed: test/unit/, plus each test file the branch changed since its merge base with origin/<baseBranch>`;
// ADR 0018: each runs as node plus the package's own bin script, never through a shell or an npm .cmd shim. The format
// check runs first, so lint judges formatted code.
const CHECKS = [
  ['node_modules/prettier/bin/prettier.cjs', '--check', '.'],
  ['node_modules/eslint/bin/eslint.js', '.'],
  ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
];
const UNIT = 'test/unit/**/*.test.{mjs,ts}';
const TEST_FILE = /^test\/(unit|contract|e2e)\/.+\.test\.ts$/;
const LCOV = 'coverage/lcov.info';
// The least line and function coverage of lib/ the coverage stage accepts, in percent. A fixed floor, raised by hand:
// a figure recorded per change made every two open PRs conflict on it (ADR 0016, amended 2026-11-11).
export const COVERAGE_FLOOR = { lines: 99, functions: 98.5 };
// test/unit/ may not reach the process boundaries (test/unit/layout.test.ts), so their lines are not unit-testable;
// lib/process-tree.ts, lib/containment.ts and its gate are reached only through lib/exec.ts and this launcher's census,
// lib/command-shim.ts, lib/launch-clock.ts, lib/job-watcher.ts and lib/containment-probe.ts only through lib/exec.ts,
// and lib/git-temp-index.ts and lib/git-default-branch.ts only through lib/git.ts. Their contract suites cover them;
// the decisions are in lib/command-cleanup.ts, which is measured.
const NOT_UNIT = [
  'lib/exec.ts',
  'lib/git.ts',
  'lib/git-temp-index.ts',
  'lib/git-default-branch.ts',
  'lib/process-tree.ts',
  'lib/job-watcher.ts',
  'lib/snapshot-worker.ts',
  'lib/containment.ts',
  'lib/containment-gate.ts',
  'lib/command-shim.ts',
  'lib/launch-clock.ts',
  'lib/containment-probe.ts',
];
// A test's git reads no global or system config, so the developer's own cannot change what it does: a global
// commit.gpgsign=true failed each commit a test made, and core.fsmonitor=true starts a daemon in each repository
// (grey-goo-ri issue #300). Git for Windows reads /dev/null as its null device and refuses node's os.devNull.
const GIT_CONFIG = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

// Its message is the whole usage text. lib/options.ts has its own UsageError, which this launcher does not load: of
// lib/ it loads only the job calls and their one import (ADR 0010, ADR 0016).
export class SuiteUsageError extends Error {
  constructor() {
    super(USAGE);
    this.name = 'SuiteUsageError';
  }
}

// What the launcher runs: node, in the repository root, with this environment, once per step in order. `coverage` is
// set for the coverage stage, whose figures are held to the floor. `census` is set for a stage whose tests
// run in a job: the coverage stage's one process has no boundaries to leave anything behind, and check runs no tests.
// `tempCensus` is set for every stage that runs tests, whose steps run with a temp directory of the launcher's.
export interface SuiteCommand {
  command: string;
  cwd: string;
  env: Record<string, string | undefined>;
  steps: string[][];
  coverage?: true;
  census?: true;
  tempCensus?: true;
}

// The changed stage cannot work out its paths, from gg.json or git, so it runs nothing. Its message names the file or
// the command, and so the base ref.
class ChangedStageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangedStageError';
  }
}

// git's stdout, under the caller's own git config, unlike the steps: the config that checked the worktree out decides
// what reads as changed, and without a system core.autocrlf=true every file git rewrote with CRLF would.
function gitOutput(args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0)
    throw new ChangedStageError(`changed: git ${args.join(' ')} failed: ${result.stderr || result.error?.message}`);
  return result.stdout;
}

// Every path the branch changed since its merge base with origin/<baseBranch>: committed, staged and unstaged from one
// diff against it, untracked from ls-files. With no renames, a moved file reads as its new path and its old one.
function changedPaths(): string[] {
  const settings = join(root, '.agents', 'gg', 'gg.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(existsSync(settings) ? readFileSync(settings, 'utf8') : '{}');
  } catch (err) {
    throw new ChangedStageError(`changed: ${settings} is not JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new ChangedStageError(`changed: ${settings}: a gg.json must be a JSON object`);
  // main only when the key is missing: a mistyped one would compare with the wrong base and say nothing.
  const baseBranch = 'baseBranch' in parsed ? parsed.baseBranch : 'main';
  if (typeof baseBranch !== 'string') throw new ChangedStageError(`changed: ${settings}: baseBranch must be a string`);
  return [
    gitOutput(['diff', '--name-only', '--no-renames', '-z', '--merge-base', `origin/${baseBranch}`]),
    gitOutput(['ls-files', '--others', '--exclude-standard', '-z']),
  ].flatMap((paths) => paths.split('\0').filter(Boolean));
}

// No arguments is the full stage. `fast` is test/unit/ plus the named contract suites, whose paths are built from the
// directory names on disk, never from the argument text. `changed` is test/unit/ plus the test files git names, each
// under test/, so none reads as a node flag. `check` runs no tests, so it gives null.
function stage(argv: string[]): string[] | null {
  if (argv.length === 0) return [];
  if (argv[0] === 'check') {
    if (argv.length > 1) throw new SuiteUsageError();
    return null;
  }
  if (argv[0] === 'changed') {
    if (argv.length > 1) throw new SuiteUsageError();
    return changedTests(changedPaths(), (path) => existsSync(join(root, path)));
  }
  if (argv[0] !== 'fast') throw new SuiteUsageError();
  const boundaries = readdirSync(join(root, 'test', 'contract'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return [
    UNIT,
    ...argv.slice(1).map((arg) => {
      const name = boundaries.find((boundary) => boundary === arg);
      if (!name) throw new SuiteUsageError();
      return `test/contract/${name}/**/*.test.{mjs,ts}`;
    }),
  ];
}

// The files the changed stage hands node: test/unit/, then each changed path that is a test file under test/unit/,
// test/contract/ or test/e2e/ and still `exists`. A deleted file is left out, and any other path selects nothing.
export function changedTests(paths: string[], exists: (path: string) => boolean): string[] {
  return [UNIT, ...paths.filter((path) => TEST_FILE.test(path) && exists(path))];
}

export function suiteCommand(env: Record<string, string | undefined>, argv: string[]): SuiteCommand {
  const kept = Object.entries(env).filter(([key]) => {
    const upper = key.toUpperCase(); // Windows environment keys are case-insensitive
    return (
      !['NODE_OPTIONS', 'NODE_PATH', ...Object.keys(GIT_CONFIG)].includes(upper) && !upper.startsWith('NPM_CONFIG_')
    );
  });
  // Saturating the machine slows every test: on a 20-core machine the suite took 680 s at 2 files at once, 440 s at 4,
  // 345 s at 8 and 339 s at 12 (grey-goo-ri issue #143), against 652 s at the default 19 (grey-goo-ri PR #141). Small
  // CI runners keep their default of one fewer than their cores.
  const concurrency = Math.min(12, Math.max(1, availableParallelism() - 1));
  const base = { command: process.execPath, cwd: root, env: { ...Object.fromEntries(kept), ...GIT_CONFIG } };
  // The check job and the suite stages already run CHECKS, so the coverage stage runs only the measured tests.
  if (argv[0] === 'coverage') {
    if (argv.length > 1) throw new SuiteUsageError();
    // One process, so no merge: node merges each process's coverage in directory order, and a line's count can depend
    // on that order, so the same tree could pass or fail (grey-goo-ri issue #285, ADR 0016).
    const test = ['--test', '--test-isolation=none', '--experimental-test-coverage'];
    // include-all counts a module no test loads, so a new untested file lowers the figures instead of hiding.
    const scope = ['--test-coverage-include-all', '--test-coverage-include=lib/**'];
    const reporters = ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov'];
    const steps = [
      [
        ...test,
        ...scope,
        ...NOT_UNIT.map((path) => `--test-coverage-exclude=${path}`),
        ...reporters,
        `--test-reporter-destination=${LCOV}`,
        UNIT,
      ],
    ];
    return { ...base, steps, coverage: true, tempCensus: true };
  }
  const files = stage(argv);
  if (!files) return { ...base, steps: CHECKS };
  const steps = [...CHECKS, ['--test', `--test-concurrency=${concurrency}`, ...files]];
  return { ...base, steps, census: true, tempCensus: true };
}

// The summed line and function totals of an lcov report as percentages, floored to two places. Branches are printed but
// not held (ADR 0016).
export function coverageTotals(lcov: string): Record<'lines' | 'functions', number> {
  const sum = { LF: 0, LH: 0, FNF: 0, FNH: 0 };
  for (const [, key, count] of lcov.matchAll(/^(LF|LH|FNF|FNH):(\d+)\r?$/gm))
    sum[key as keyof typeof sum] += Number(count);
  const percent = (hit: number, found: number) => (found ? Math.floor((10000 * hit) / found) / 100 : 100);
  return { lines: percent(sum.LH, sum.LF), functions: percent(sum.FNH, sum.FNF) };
}

// Each figure below its floor, as `metric now < floor`.
export function belowFloor(current: Record<string, number>, floor: Record<string, number> = COVERAGE_FLOOR): string[] {
  return Object.entries(floor)
    .filter(([metric, least]) => current[metric] < least)
    .map(([metric, least]) => `${metric} ${current[metric]} < ${least}`);
}

function holdCoverage(): number {
  const report = existsSync(join(root, LCOV)) ? readFileSync(join(root, LCOV), 'utf8') : '';
  if (!/^LF:[1-9]/m.test(report)) {
    console.error(`coverage measured no lines: a unit test ended the process early, or lib/ has nothing to measure.`);
    return 1;
  }
  const current = coverageTotals(report);
  const fell = belowFloor(current);
  if (fell.length) {
    console.error(`coverage fell below the floor (${fell.join(', ')}). Add unit tests.`);
    return 1;
  }
  console.log(`coverage held at ${JSON.stringify(current)}, floor ${JSON.stringify(COVERAGE_FLOOR)}`);
  return 0;
}

// On demand: test/unit/ imports this file and may not load a process boundary (ADR 0016).
const boundary = () => import('../lib/containment.ts');

// How long a process has to go from the listing once its file has exited, and to end once it is killed.
const SETTLING_MS = 5000;
const ENDING_MS = 10_000;

// What a stage's job holds that is still running; throws when the job cannot be read.
export type Strays = () => commandCleanup.ProcessEntry[];

// Puts this process in a new job before it starts anything, so all a stage starts is in the job, with no gate to open,
// and gives what the job holds, or the reason there is no job. Whatever is in the job ends with this process, by
// kill-on-close. A child that asks to break away fails to start (ADR 0030).
export async function holdStage(given?: containment.Kernel32 | null): Promise<Strays | string> {
  const { createJob, openKernel32, processes } = await boundary();
  const { strayProcesses } = await import('../lib/command-cleanup.ts');
  const kernel32 = given === undefined ? openKernel32() : given;
  if (!kernel32) return 'no process boundary here: it takes Windows and node:ffi (Linux: grey-goo-ri issue #289)';
  try {
    const job = createJob(kernel32, process.pid);
    return () => strayProcesses(job.members(), processes(kernel32), process.pid);
  } catch (err) {
    return (err as Error).message;
  }
}

// The listing, once it is empty or `ms` have passed; each listing with something in it goes to `each`.
async function untilGone(strays: Strays, ms: number, each: (left: commandCleanup.ProcessEntry[]) => void = () => {}) {
  const deadline = Date.now() + ms;
  for (;;) {
    const left = strays();
    if (!left.length || Date.now() > deadline) return left;
    each(left);
    await sleep(50);
  }
}

// Each process's command line by pid, which a snapshot does not give. Only a stage with something to name pays for
// PowerShell, and a read that fails leaves the snapshot's exe name to name it by.
function commandLines(system32: string, pids: number[]) {
  const filter = pids.map((pid) => `ProcessId=${pid}`).join(' OR ');
  const each = '"$($_.ProcessId) $($_.CommandLine)"';
  const utf8 = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)';
  const { stdout } = spawnSync(
    `${system32}\\WindowsPowerShell\\v1.0\\powershell.exe`,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `${utf8}; Get-CimInstance Win32_Process -Filter '${filter}' | % { ${each} }`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 },
  );
  const rows = (stdout ?? '').split(/\r?\n/).map((line) => /^(\d+) (.+)$/.exec(line));
  return new Map(rows.filter((row) => row !== null).map((row) => [Number(row[1]), row[2]]));
}

// At the idle class beside normal-priority work, an ending process can wait past SETTLING_MS for the CPU its exit needs
// (#594). pid 0 is this process. A refusal leaves it where it was: off Windows, raising from nice 10 needs privilege.
function toNormal({ pid }: { pid: number }) {
  try {
    setPriority(pid, constants.priority.PRIORITY_NORMAL);
  } catch {}
}

function endProcess({ pid }: commandCleanup.ProcessEntry) {
  try {
    process.kill(pid);
  } catch {} // already gone, or refused: the next listing says which
}

// What a stage left running, named, then ended. A job that cannot be read says so and never reads as clean.
export async function census(strays: Strays): Promise<{ failed: boolean; report: string }> {
  try {
    toNormal({ pid: 0 });
    const left = await untilGone(strays, SETTLING_MS, (listed) => listed.forEach(toNormal));
    if (!left.length) return { failed: false, report: 'census: no process left' };
    const lines = commandLines(
      (await boundary()).SYSTEM32,
      left.map(({ pid }) => pid),
    );
    const named = left.map(({ pid, exe }) => `  pid ${pid}: ${lines.get(pid) ?? exe}`);
    const kept = await untilGone(strays, ENDING_MS, (running) => running.forEach(endProcess)).catch(() => left);
    const unconfirmed = kept.length
      ? `\n  not confirmed ended, so they end as this launcher exits: ${kept.map(({ pid }) => pid).join(', ')}`
      : '';
    const report = `census: this stage left ${left.length} running, now ended; a case ends what it starts:`;
    return { failed: true, report: `${report}\n${named.join('\n')}${unconfirmed}` };
  } catch (err) {
    return { failed: false, report: `census did not run: ${(err as Error).message}` };
  }
}

// What a stage left in its private temp directory, named, then removed with the directory. node keeps its compile cache
// there on purpose when a step enables it, as Prettier, ESLint and tsc do.
export function tempCensus(directory: string): { failed: boolean; report: string } {
  let left: string[] = [];
  try {
    left = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => !(entry.name === 'node-compile-cache' && entry.isDirectory()))
      .map((entry) => `  ${entry.name}${entry.isDirectory() ? '/' : ''}`)
      .sort();
    // A process the census just ended can hold its files for a moment on Windows.
    rmSync(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    if (!left.length) return { failed: false, report: 'temp census: nothing left' };
    const report = `temp census: this stage left ${left.length} in its temp directory, now removed;`;
    return { failed: true, report: `${report} a case removes what it makes:\n${left.join('\n')}` };
  } catch (err) {
    const named = left.length ? `\n${left.join('\n')}` : '';
    const report = `temp census: ${directory} not read or not removed: ${(err as Error).message}`;
    return { failed: true, report: `${report}${named}` };
  }
}

const self = fileURLToPath(import.meta.url);
const entry = process.argv[1] && resolve(process.argv[1]);
if (entry && (process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self)) {
  // Its steps inherit the class, so a stage yields the machine; it never raises them, and only its census runs at
  // normal (docs/testing.md, Priority).
  const { priority } = constants;
  const yielding = process.platform === 'win32' ? priority.PRIORITY_LOW : priority.PRIORITY_BELOW_NORMAL;
  try {
    if (getPriority() < yielding) setPriority(yielding);
  } catch (err) {
    console.error(`priority not lowered, so the stage runs at its caller's: ${(err as Error).message}`);
  }
  let suite: SuiteCommand;
  try {
    suite = suiteCommand(process.env, process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof SuiteUsageError || err instanceof ChangedStageError)) throw err;
    console.error(err.message);
    process.exit(err instanceof SuiteUsageError ? 2 : 1);
  }
  const missing = CHECKS.map(([script]) => script).filter((script) => !existsSync(join(root, script)));
  if (missing.length && !suite.coverage) {
    console.error(`${missing.join(' and ')} not found: run npm ci first`);
    process.exit(1);
  }
  if (suite.coverage) {
    // node's lcov reporter does not create its destination's directory. A run that ends early writes no report, so an
    // earlier run's must not be there to read.
    mkdirSync(join(root, dirname(LCOV)), { recursive: true });
    rmSync(join(root, LCOV), { force: true });
  }
  // A stage's steps get a temp directory of the launcher's, so what a case leaves there is this stage's alone and its
  // census can fail the stage (#380): 327 node-coverage-* directories, one per run, built up unseen (#377). Each
  // platform's node reads a different one of the three.
  const temp = suite.tempCensus ? mkdtempSync(join(tmpdir(), 'gg-stage-')) : null;
  if (temp) suite.env = { ...suite.env, TEMP: temp, TMP: temp, TMPDIR: temp };
  const hold = suite.census ? await holdStage() : null;
  // Steps run in order and the first failure stops the stage, so a format, lint or type error is the last thing
  // printed before the census.
  let stageCode = 0;
  for (const args of suite.steps) {
    const code = await new Promise<number | null>((done) => {
      const child = spawn(suite.command, args, { cwd: suite.cwd, env: suite.env, stdio: 'inherit', shell: false });
      child.on('error', (err) => {
        console.error(err.message);
        done(1);
      });
      child.on('exit', (exitCode, signal) => done(signal ? 1 : exitCode));
    });
    if (code !== 0) {
      stageCode = code ?? 1;
      break;
    }
  }
  if (hold !== null) {
    const { failed, report } =
      typeof hold === 'string' ? { failed: false, report: `census did not run: ${hold}` } : await census(hold);
    console.error(report);
    if (failed && !stageCode) stageCode = 1;
  }
  // After the process census, which ends what could hold a file open.
  const tempLeft = temp ? tempCensus(temp) : { failed: false, report: '' };
  if (tempLeft.report) console.error(tempLeft.report);
  if (stageCode) process.exit(stageCode);
  // The coverage figures are still held: a test that ends the process early leaves node's coverage directory behind,
  // and "measured no lines" says why.
  const held = suite.coverage ? holdCoverage() : 0;
  process.exit(held || Number(tempLeft.failed));
}
