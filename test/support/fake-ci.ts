// GitHub as the CI gate (scripts/ci-gate.ts) reads it through gh, on a clock the gate sleeps on: the branch's PR, the
// workflow runs as each is listed and completes over time, a dispatch and the run it starts, and the open
// code-scanning alerts. Each answer has the shape `gh` gave in #608's probes (probes/608/gh-probe/). gh is never run in
// tests, so it has no contract suite (docs/testing.md).
import type * as github from '../../lib/github.ts';
import type * as ciGate from '../../scripts/ci-gate.ts';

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

export interface FakeCiOptions {
  pr?: Partial<FakeCiPr>;
  runs?: FakeCiRun[];
  // null: a dispatch starts no run that lists.
  dispatchedRun?: FakeDispatchedRun | null;
  alerts?: unknown[];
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
function ciState({ pr = {}, runs = [ciRun()], dispatchedRun, alerts = [] }: FakeCiOptions) {
  const time = { now: 0, sleeps: [] as number[] };
  const held = [...runs];
  const minute = () => time.now / MINUTE;
  const view: FakeCiPr = {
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
    view,
    dispatched: dispatchedRun === undefined ? { listedAfter: 1, takes: 10, conclusion: 'success' } : dispatchedRun,
    alerts,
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

function answer(state: CiState, args: string[]) {
  const [noun, verb, target] = args;
  if (noun === 'pr' && verb === 'view' && (target === BRANCH || target?.startsWith('-')))
    return JSON.stringify(picked(args, state.view));
  if (noun === 'run') return answerRun(state, args);
  if (noun === 'workflow') return answerWorkflow(state, args);
  if (noun === 'api' && args.some((arg) => arg.includes('code-scanning/alerts'))) return JSON.stringify(state.alerts);
  return null;
}

export function fakeCi(options: FakeCiOptions = {}) {
  const state = ciState(options);
  const { time, calls, minute } = state;
  const gh: github.Transport = async (args) => {
    calls.push({ args, minute: minute() });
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
  const deps: ciGate.GateDeps = { gh, clock, branch: BRANCH, head: HEAD };
  return {
    deps,
    calls,
    // The minute the clock reads: where the gate stopped, once it has.
    minute,
    sleeps: () => time.sleeps,
    dispatches: () => calls.filter((call) => call.args[0] === 'workflow'),
  };
}
