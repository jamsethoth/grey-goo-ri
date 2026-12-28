// GitHub as the CI gate (scripts/ci-gate.ts) reads it through gh, on a clock the gate sleeps on: the branch's PR, the
// workflow runs as each is listed and completes over time, a dispatch and the run it starts, and the open
// code-scanning alerts. Each answer has the shape `gh` gave in #608's probes (probes/608/gh-probe/). gh is never run in
// tests, so it has no contract suite (docs/testing.md).
import type * as ciGate from '../../scripts/ci-gate.ts';
import * as fakeGh from './fake-gh.ts';

export const MINUTE = 60_000;
export const BRANCH = 'feature';
export const HEAD = 'c0ffee1';

export interface FakeCiPr {
  number: number;
  mergeable: string;
  headRefOid: string;
  isDraft: boolean;
  mergeStateStatus: string;
}

// A workflow run, listed from minute `listedAt` and completed with `conclusion` at minute `completedAt`.
export interface FakeCiRun {
  databaseId: number;
  workflowName: string;
  headSha: string;
  event: string;
  listedAt: number;
  completedAt: number;
  conclusion: string;
}

// The run a dispatch starts on the branch's head: listed `listedAfter` minutes after it, completed `takes` later.
export interface FakeDispatchedRun {
  listedAfter: number;
  takes: number;
  conclusion: string;
}

// A code-scanning alert as the REST API lists it, trimmed to the fields a reader of it names.
export interface FakeCiAlert {
  number: number;
  state: string;
  rule: { id: string; severity: string; description: string };
  most_recent_instance: { ref: string; location: { path: string; start_line: number } };
}

// The PR's fields from minute `fromMinute` on, over those given before it: GitHub's merge state as it settles.
export interface FakeCiPrChange {
  fromMinute: number;
  pr: Partial<FakeCiPr>;
}

// A gh call that misbehaves, named by its first words (`pr view`, `run list`, `workflow run`, `run view`, `api`), from
// minute `fromMinute` on: it takes `takesMinutes`, cut at the time the gate gave it as exec.run's timeout cuts gh
// unless it `ignoresTimeout`, then fails with `error` on gh's stderr, or answers `answer` in place of its own.
export interface FakeCiFault {
  call: string;
  fromMinute?: number;
  takesMinutes?: number;
  ignoresTimeout?: boolean;
  error?: string;
  answer?: string;
}

export interface FakeCiOptions {
  // null: the branch has no PR.
  pr?: Partial<FakeCiPr> | null;
  prChanges?: FakeCiPrChange[];
  runs?: FakeCiRun[];
  // null: a dispatch starts no run that lists.
  dispatchedRun?: FakeDispatchedRun | null;
  // The PR's alerts, listed only for a read that names the PR, and only the open ones for a read that asks for them.
  alerts?: FakeCiAlert[];
  // What `gh run view <id> --log-failed` prints for any run (`jobLog` for each failed job).
  failedLog?: string;
  // The main checkout and the shared .git, as the gate script passes them.
  directories?: string[];
  fault?: FakeCiFault;
}

export interface FakeCiCall {
  args: string[];
  minute: number;
}

// The head's passing `ci` run on its pull_request, listed at once and done at minute 10.
export const ciRun = (overrides: Partial<FakeCiRun> = {}): FakeCiRun => ({
  databaseId: 4242,
  workflowName: 'ci',
  headSha: HEAD,
  event: 'pull_request',
  listedAt: 0,
  completedAt: 10,
  conclusion: 'success',
  ...overrides,
});

// A failed job's part of `gh run view <id> --log-failed`: each line under its job and step, stamped, the first after a
// byte order mark, as the three saved logs of #782's probes hold them.
export const jobLog = (job: string, lines: string[]) =>
  lines.map((line, index) => `${job}\tSuite\t${index ? '' : '\ufeff'}2026-12-22T15:46:47.9417784Z ${line}\n`).join('');

// An open alert on the PR's merge ref, in the shape the probe of the repository's alerts listed.
export const alert = (overrides: Partial<FakeCiAlert> = {}): FakeCiAlert => ({
  number: 7,
  state: 'open',
  rule: { id: 'js/bad-code-sanitization', severity: 'error', description: 'Improper code sanitization' },
  most_recent_instance: { ref: 'refs/pull/12/merge', location: { path: 'lib/render.ts', start_line: 40 } },
  ...overrides,
});

// gh's `--json a,b` gives only the fields asked for, and fails on one it does not know.
function picked(args: string[], from: object): Record<string, unknown> {
  if (!args.includes('--json')) throw new Error(`fake ci reads gh with --json: gh ${args.join(' ')}`);
  return Object.fromEntries(
    (args[args.indexOf('--json') + 1] ?? '').split(',').map((field) => {
      if (!Object.hasOwn(from, field)) throw new Error(`Unknown JSON field: "${field}"`);
      return [field, (from as Record<string, unknown>)[field]];
    }),
  );
}

// A run as gh lists it at `minute`: unfinished, it reads in_progress with no conclusion yet.
const listed = (run: FakeCiRun, minute: number) => ({
  databaseId: run.databaseId,
  workflowName: run.workflowName,
  headSha: run.headSha,
  event: run.event,
  status: minute < run.completedAt ? 'in_progress' : 'completed',
  conclusion: minute < run.completedAt ? '' : run.conclusion,
});

// The filters #553 and #593 saw miss existing runs, so the gate reads the list unfiltered.
const FILTERS = ['--workflow', '-w', '--commit', '-c', '--branch', '-b', '--event', '-e', '--status', '-s'];

// What the fake holds, which its answers read and change.
function ciState(options: FakeCiOptions) {
  const { pr = {}, prChanges = [], runs = [ciRun()], dispatchedRun, alerts = [], failedLog = '' } = options;
  const time = { now: 0, sleeps: [] as number[] };
  const held = [...runs];
  const minute = () => time.now / MINUTE;
  const first: FakeCiPr | null = pr && {
    number: 12,
    mergeable: 'MERGEABLE',
    headRefOid: HEAD,
    isDraft: false,
    mergeStateStatus: 'CLEAN',
    ...pr,
  };
  return {
    time,
    calls: [] as FakeCiCall[],
    held,
    // The PR as it reads now.
    view: () =>
      first &&
      prChanges
        .filter((change) => change.fromMinute <= minute())
        .reduce<FakeCiPr>((viewed, change) => ({ ...viewed, ...change.pr }), first),
    dispatched: dispatchedRun === undefined ? { listedAfter: 1, takes: 10, conclusion: 'success' } : dispatchedRun,
    alerts,
    failedLog,
    minute,
    // Newest first, as gh lists them.
    visible: () =>
      held.filter((run) => run.listedAt <= minute()).sort((first, second) => second.listedAt - first.listedAt),
  };
}
type CiState = ReturnType<typeof ciState>;

function answerRun(state: CiState, args: string[]) {
  if (args[1] === 'list') {
    const filter = args.find((arg) => FILTERS.includes(arg));
    if (filter) throw new Error(`fake ci: the gate reads the run list unfiltered, not with ${filter}`);
    const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : 20;
    const runs = state.visible().slice(0, limit);
    return JSON.stringify(runs.map((run) => picked(args, listed(run, state.minute()))));
  }
  const run = state.visible().find((candidate) => String(candidate.databaseId) === args[2]);
  if (args[1] === 'view' && run && args.includes('--log-failed')) return state.failedLog;
  if (args[1] === 'view' && run) return JSON.stringify(picked(args, listed(run, state.minute())));
  return null;
}

function answerWorkflow(state: CiState, args: string[]) {
  if (args[1] !== 'run' || args[3] !== '--ref' || args[4] !== BRANCH) return null;
  const { dispatched, held } = state;
  if (dispatched) {
    const listedAt = state.minute() + dispatched.listedAfter;
    held.push({
      ...ciRun({ databaseId: 9000 + held.length, workflowName: args[2] as string, event: 'workflow_dispatch' }),
      listedAt,
      completedAt: listedAt + dispatched.takes,
      conclusion: dispatched.conclusion,
    });
  }
  return '';
}

function answerPr(state: CiState, args: string[]) {
  const view = state.view();
  if (view) return JSON.stringify(picked(args, view));
  throw fakeGh.ghError(args, { stderr: `no pull requests found for branch "${BRANCH}"` });
}

// GET code-scanning/alerts?pr=<number>&state=open, as gg-ticket's review step reads them: a read naming no PR lists
// the default branch's alerts, none here.
function answerAlerts(state: CiState, path: string) {
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  const view = state.view();
  if (!view || query.get('pr') !== String(view.number)) return '[]';
  const wanted = query.get('state');
  return JSON.stringify(state.alerts.filter((listed) => wanted === null || listed.state === wanted));
}

function answer(state: CiState, args: string[]) {
  const [noun, verb, target] = args;
  if (noun === 'pr' && verb === 'view' && (target === BRANCH || target?.startsWith('-'))) return answerPr(state, args);
  if (noun === 'run') return answerRun(state, args);
  if (noun === 'workflow') return answerWorkflow(state, args);
  const alertsPath = noun === 'api' ? args.find((arg) => arg.includes('code-scanning/alerts')) : undefined;
  if (alertsPath !== undefined) return answerAlerts(state, alertsPath);
  return null;
}

// The fault's answer, or undefined when the call goes on to its own answer.
async function faulted(fault: FakeCiFault, args: string[], timeoutMs: number, time: { now: number }) {
  const takes = (fault.takesMinutes ?? 0) * MINUTE;
  if (!fault.ignoresTimeout && takes > timeoutMs) {
    time.now += timeoutMs;
    throw new Error(`gh ${args.join(' ')} timed out after ${timeoutMs} ms`);
  }
  time.now += takes;
  if (fault.error !== undefined) throw fakeGh.ghError(args, { stderr: fault.error });
  return fault.answer;
}

export function fakeCi(options: FakeCiOptions = {}) {
  const state = ciState(options);
  const { time, calls, minute } = state;
  const { fault, directories = [] } = options;
  const gh: ciGate.GateDeps['gh'] = async (args, timeoutMs) => {
    calls.push({ args, minute: minute() });
    const faults = fault && args.join(' ').startsWith(fault.call) && minute() >= (fault.fromMinute ?? 0);
    const misbehaved = faults ? await faulted(fault, args, timeoutMs, time) : undefined;
    if (misbehaved !== undefined) return misbehaved;
    const answered = answer(state, args);
    if (answered === null) throw new Error(`fake ci has no answer for gh ${args.join(' ')}`);
    return answered;
  };
  const clock = {
    now: () => time.now,
    sleep: async (ms: number) => {
      // A gate that never stops fails its case by name instead of hanging it.
      if (time.sleeps.length >= 10_000) throw new Error('fake ci: the gate slept 10,000 times');
      time.sleeps.push(ms);
      time.now += ms;
    },
  };
  const deps: ciGate.GateDeps = { gh, clock, branch: BRANCH, head: HEAD, directories };
  return {
    deps,
    calls,
    // The minute the clock reads: where the gate stopped, once it has.
    minute,
    sleeps: () => time.sleeps,
    dispatches: () => calls.filter((call) => call.args[0] === 'workflow'),
  };
}
