// The CI gate, the `ci` Declared Command (#580, #608): exit 0 only when the current branch's PR is MERGEABLE at the
// branch's head, the head's run of the workflow passed, the PR has no open code-scanning alert and its merge state lets
// it merge. `gh pr checks` alone passed a PR in conflict, a CodeQL check hiding an alert and a head with no run.
// Every wait ends by one deadline, under a Check's 30-minute timeout, so the last line names what ran out (#608 Q1 A).
import * as clockModule from '../lib/clock.ts';
import * as exec from '../lib/exec.ts';
import * as ghAnswer from '../lib/gh-answer.ts';
import * as git from '../lib/git.ts';
import * as publicText from '../lib/public-text.ts';

export const USAGE = `usage: node scripts/ci-gate.ts [--workflow <name>] [--dispatch-after <minutes>]
       [--find-cap <minutes>] [--poll <minutes>] [--unstable-wait <minutes>] [--deadline <minutes>]`;

export interface GateOptions {
  workflow: string;
  dispatchAfterMinutes: number;
  findCapMinutes: number;
  pollMinutes: number;
  unstableWaitMinutes: number;
  deadlineMinutes: number;
}

export const DEFAULTS: GateOptions = {
  workflow: 'ci',
  dispatchAfterMinutes: 5,
  findCapMinutes: 20,
  pollMinutes: 1,
  unstableWaitMinutes: 20,
  deadlineMinutes: 28,
};

// Each option's argument, so `gg.json` sets every wait and cap.
export const FLAGS: Record<keyof GateOptions, string> = {
  workflow: '--workflow',
  dispatchAfterMinutes: '--dispatch-after',
  findCapMinutes: '--find-cap',
  pollMinutes: '--poll',
  unstableWaitMinutes: '--unstable-wait',
  deadlineMinutes: '--deadline',
};

export class GateUsageError extends Error {
  name = 'GateUsageError';
}

// A condition that does not hold: its message is the gate's last line, after `failed: `.
class GateFailedError extends Error {
  name = 'GateFailedError';
}

// What the gate reads: gh, given the time left before the deadline, the clock it sleeps on, and the checked-out branch
// and its head.
export interface GateDeps {
  gh: (args: string[], timeoutMs: number) => Promise<string>;
  clock: Pick<clockModule.Clock, 'now' | 'sleep'>;
  branch: string;
  head: string;
}

// The lines the gate prints, the last naming the condition that failed, and its exit code: 0 when every condition
// holds, 1 when one fails, 2 for a usage error; `detail`, an unforeseen error whole, for stderr.
export interface GateResult {
  code: number;
  lines: string[];
  detail?: string;
}

const MINUTE = 60_000;

// Merge states that pass, and those GitHub may still settle (#608 Q3 A); any other fails, named.
const PASSING = new Set(['CLEAN', 'HAS_HOOKS']);
const WAITING = new Set(['UNKNOWN', 'UNSTABLE']);

const OPTION_OF = new Map(Object.entries(FLAGS).map(([option, flag]) => [flag, option as keyof GateOptions]));

export function parseArguments(argv: string[]): GateOptions {
  const options = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    const option = OPTION_OF.get(flag);
    if (option === undefined) throw new GateUsageError(`unknown argument ${flag}`);
    if (value === undefined || value.startsWith('-')) throw new GateUsageError(`${flag} takes a value`);
    if (option === 'workflow') {
      options.workflow = value;
      continue;
    }
    const minutes = Number(value);
    if (!(Number.isFinite(minutes) && minutes > 0))
      throw new GateUsageError(`${flag} takes a positive number of minutes, not ${value}`);
    options[option] = minutes;
  }
  return options;
}

interface Gate extends GateDeps {
  options: GateOptions;
  start: number;
  lines: string[];
  // The condition in progress, which an error the gate did not foresee names (#608 review r1 F3).
  step: string;
  // The capped wait in progress, whose end bounds each call made in it as the deadline does (#608 review r2).
  cap?: { end: number; minutes: number };
}

// A wait's read that has not got what it waits on: the line when its own cap runs out, and what the deadline cut.
interface Waiting {
  timedOut: string;
  ranOut: string;
}
// Typed apart from `{ done }`, so the result a read gives is inferred without an undefined.
const waiting = (timedOut: string, ranOut: string): { waiting: Waiting } => ({ waiting: { timedOut, ranOut } });

const deadlineOf = (gate: Gate) => gate.start + gate.options.deadlineMinutes * MINUTE;
const ranOut = (gate: Gate, wait: string) =>
  new GateFailedError(`deadline: ${gate.options.deadlineMinutes} minutes ran out ${wait}`);

// Reads until `read` gives its result, sleeping the poll interval between reads, each sleep cut to the wait's end
// and the deadline, so the gate stops at either itself; no read starts at either. The wait is held on the gate while
// it runs, so every gh call made in it is cut at its end too (#608 review r2 D2 A).
async function waitFor<Result>(
  gate: Gate,
  from: number,
  minutes: number,
  read: () => Promise<{ done: Result } | { waiting: Waiting }>,
): Promise<Result> {
  const deadline = deadlineOf(gate);
  const until = from + minutes * MINUTE;
  gate.cap = { end: until, minutes };
  try {
    for (;;) {
      const polled = await read();
      if ('done' in polled) return polled.done;
      const now = gate.clock.now();
      await gate.clock.sleep(Math.min(gate.options.pollMinutes * MINUTE, until - now, deadline - now));
      if (gate.clock.now() >= deadline) throw ranOut(gate, polled.waiting.ranOut);
      if (gate.clock.now() >= until) throw new GateFailedError(polled.waiting.timedOut);
    }
  } finally {
    gate.cap = undefined;
  }
}

// A gh call is a wait too (#608 Q1 A): it gets the time left to the earlier of the deadline and the end of the wait it
// is made in, so a stalled gh is cut there, and an answer that comes at or past it is refused, the line naming which
// ran out (review r1 F1, r2 D2 A).
async function call(gate: Gate, args: string[]) {
  const deadline = deadlineOf(gate);
  const on = `on gh ${args.join(' ')}`;
  const cap = gate.cap && gate.cap.end < deadline ? gate.cap : undefined;
  const end = cap?.end ?? deadline;
  const ended = () =>
    cap
      ? new GateFailedError(`${gate.step}: the ${cap.minutes}-minute wait ran out ${on}`)
      : ranOut(gate, `${on} (${gate.step})`);
  const left = end - gate.clock.now();
  // exec.run reads a timeout of 0 as none.
  if (left <= 0) throw ended();
  let answered;
  try {
    answered = await gate.gh(args, left);
  } catch (err) {
    if (gate.clock.now() >= end) throw ended();
    throw err;
  }
  if (gate.clock.now() >= end) throw ended();
  return answered;
}

async function answer(gate: Gate, args: string[]) {
  return ghAnswer.answered(JSON.parse(await call(gate, args)), args);
}

async function readPr(gate: Gate) {
  let read;
  try {
    read = await answer(gate, [
      'pr',
      'view',
      gate.branch,
      '--json',
      'number,mergeable,headRefOid,isDraft,mergeStateStatus',
    ]);
  } catch (err) {
    if (err instanceof exec.CommandError && err.stderr.includes('no pull requests found'))
      throw new GateFailedError(`condition 1, mergeable: no PR for branch ${gate.branch}`);
    throw err;
  }
  const field = ghAnswer.fields(read);
  return {
    number: ghAnswer.count(field('number')),
    mergeable: ghAnswer.text(field('mergeable')),
    headRefOid: ghAnswer.text(field('headRefOid')),
    isDraft: ghAnswer.flag(field('isDraft')),
    mergeStateStatus: ghAnswer.text(field('mergeStateStatus')),
  };
}

type Pr = Awaited<ReturnType<typeof readPr>>;

// Condition 1 on a read of the PR: at the branch's head and MERGEABLE gives undefined; UNKNOWN, GitHub still
// computing, waits; anything else fails.
function atHead(gate: Gate, pr: Pr) {
  const named = `condition 1, mergeable: PR #${pr.number}`;
  if (pr.headRefOid !== gate.head)
    throw new GateFailedError(`${named}'s head is ${pr.headRefOid}, not the branch's ${gate.head}`);
  if (pr.mergeable === 'MERGEABLE') return undefined;
  if (pr.mergeable !== 'UNKNOWN') throw new GateFailedError(`${named} reads ${pr.mergeable}`);
  return waiting(
    `${named} still reads UNKNOWN after ${gate.options.unstableWaitMinutes} minutes`,
    `waiting on PR #${pr.number}'s mergeable UNKNOWN`,
  );
}

// Condition 1: the PR is at the branch's head and MERGEABLE; UNKNOWN waits within the UNSTABLE wait from the gate's
// start.
async function mergeable(gate: Gate) {
  gate.step = 'condition 1, mergeable';
  return waitFor(gate, gate.start, gate.options.unstableWaitMinutes, async () => {
    const pr = await readPr(gate);
    return atHead(gate, pr) ?? { done: pr };
  });
}

// Condition 2: the head's run, found by workflow and SHA in the unfiltered list, since the filters missed runs (#553,
// #593); a push can start none (#534), so past the dispatch delay the gate dispatches the workflow once.
async function headRun(gate: Gate) {
  gate.step = 'condition 2, run found';
  const { workflow, dispatchAfterMinutes, findCapMinutes } = gate.options;
  const args = ['run', 'list', '--limit', '100', '--json', 'databaseId,workflowName,headSha'];
  let dispatched = false;
  return waitFor(gate, gate.start, findCapMinutes, async () => {
    const found = ghAnswer
      .items(await answer(gate, args))
      .map(ghAnswer.fields)
      .find(
        (field) => ghAnswer.text(field('workflowName')) === workflow && ghAnswer.text(field('headSha')) === gate.head,
      );
    if (found) return { done: ghAnswer.count(found('databaseId')) };
    if (!dispatched && gate.clock.now() - gate.start >= dispatchAfterMinutes * MINUTE) {
      await call(gate, ['workflow', 'run', workflow, '--ref', gate.branch]);
      dispatched = true;
      gate.lines.push(`dispatched: ${workflow} on ${gate.branch}, as no run of ${gate.head} listed`);
    }
    return waiting(
      `condition 2, run found: no ${workflow} run for ${gate.head} within ${findCapMinutes} minutes`,
      `finding the ${workflow} run for ${gate.head}`,
    );
  });
}

// With the gate's own lines, under the 6,000 characters a Brief quotes of an output (#782).
const LOG_LIMIT = 5000;

// A failed run's log cut to what a fix needs, each job an equal share: the end of each job's log, then each job with as
// many of its failing tests as fit, last since every reader keeps an output's end.
function failedJobs(log: string) {
  const jobs = Map.groupBy(log.split('\n').filter(Boolean), (line) => line.split('\t')[0]!);
  const share = Math.floor(LOG_LIMIT / jobs.size);
  const parts = [...jobs].map(([job, logged]) => {
    // Each line comes after its job, its step and its time, which a byte order mark precedes on a job's first line.
    const lines = logged.map((line) => line.replace(/^[^\t]*\t[^\t]*\t\ufeff?(\d[\d:.T-]*Z )?/, '').slice(0, 300));
    const tests = new Set(lines.filter((line) => line.startsWith('✖ ') && line !== '✖ failing tests:'));
    const names = publicText.firstCharacters([`failed job: ${job}`, ...tests].join('\n'), share);
    const end = publicText.lastLines(lines.join('\n'), share - names.length, () => '');
    return { end: `end of the log of ${job}:\n${end}`, names };
  });
  return [...parts.map(({ end }) => end), ...parts.map(({ names }) => names)];
}

// Condition 3: the run, watched to its end, concluded success; if not, its failed jobs' log comes before the reason.
async function runPassed(gate: Gate, runId: number) {
  gate.step = 'condition 3, run passed';
  const run = `${gate.options.workflow} run ${runId}`;
  const args = ['run', 'view', String(runId), '--json', 'status,conclusion'];
  const conclusion = await waitFor(gate, gate.start, Infinity, async () => {
    const field = ghAnswer.fields(await answer(gate, args));
    if (ghAnswer.text(field('status')) === 'completed') return { done: ghAnswer.text(field('conclusion')) };
    return waiting(`${run} still running`, `watching ${run}`);
  });
  if (conclusion === 'success') return;
  try {
    gate.lines.push(...failedJobs(await call(gate, ['run', 'view', String(runId), '--log-failed'])));
  } catch (err) {
    gate.lines.push(`the failed jobs' log could not be read: ${firstLine(err)}`);
  }
  throw new GateFailedError(`condition 3, run passed: ${run} concluded ${conclusion}`);
}

// Condition 4: no open code-scanning alert on the PR, since CodeQL's check passes with one (#481, #531).
async function noOpenAlerts(gate: Gate, prNumber: number) {
  gate.step = 'condition 4, code scanning';
  const path = `repos/{owner}/{repo}/code-scanning/alerts?pr=${prNumber}&state=open&per_page=100`;
  const alerts = ghAnswer.items(await answer(gate, ['api', path])).map((node) => {
    const field = ghAnswer.fields(node);
    const location = ghAnswer.fields(ghAnswer.fields(field('most_recent_instance'))('location'));
    const rule = ghAnswer.text(ghAnswer.fields(field('rule'))('id'));
    const where = `${ghAnswer.text(location('path'))}:${ghAnswer.count(location('start_line'))}`;
    return `#${ghAnswer.count(field('number'))} ${rule} (${where})`;
  });
  if (alerts.length)
    throw new GateFailedError(`condition 4, code scanning: PR #${prNumber} has open alerts ${alerts.join(', ')}`);
}

// The PR read again once the run passed, on a draft as on a ready PR: condition 1 again, since the head can move or
// a conflict appear during the run (review r1 F2), then a draft ends and a ready PR's merge state lets it merge
// (condition 5), the UNSTABLE wait running from this read.
async function finalRead(gate: Gate, prNumber: number) {
  gate.step = 'conditions 1 and 5, the final PR read';
  const { unstableWaitMinutes } = gate.options;
  const named = `condition 5, merge state: PR #${prNumber}`;
  return waitFor(gate, gate.clock.now(), unstableWaitMinutes, async () => {
    const pr = await readPr(gate);
    const unknown = atHead(gate, pr);
    if (unknown) return unknown;
    if (pr.isDraft) return { done: 'draft' };
    const state = pr.mergeStateStatus;
    if (PASSING.has(state)) return { done: 'ready' };
    if (!WAITING.has(state)) throw new GateFailedError(`${named} reads ${state}`);
    return waiting(
      `${named} still reads ${state} after ${unstableWaitMinutes} minutes`,
      `waiting on PR #${prNumber}'s merge state ${state}`,
    );
  });
}

// A draft checks conditions 1 to 4; the Flow runs the gate again after pr-ready for condition 5 (#608 Q2 A).
async function conditions(gate: Gate) {
  const pr = await mergeable(gate);
  gate.lines.push(`held: condition 1, mergeable: PR #${pr.number} at ${gate.head}`);
  const runId = await headRun(gate);
  await runPassed(gate, runId);
  gate.lines.push(`held: conditions 2 and 3, ${gate.options.workflow} run ${runId} passed`);
  await noOpenAlerts(gate, pr.number);
  gate.lines.push('held: condition 4, no open code-scanning alert');
  if ((await finalRead(gate, pr.number)) === 'draft') {
    gate.lines.push(`skipped: condition 5, merge state: PR #${pr.number} is a draft`);
    return 'passed: conditions 1 to 4 hold';
  }
  return 'passed: every condition holds';
}

const firstLine = (err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  return message.split('\n').find((line) => line.trim() !== '');
};

// An error the gate did not foresee (a failed gh or git, or an answer it cannot read) still ends on a line naming
// the condition in progress, with the error's first line; the whole error goes to stderr (review r1 F3).
function failedIn(lines: string[], step: string, err: unknown): GateResult {
  const whole = err instanceof Error ? (err.stack ?? err.message) : String(err);
  return { code: 1, lines: [...lines, `failed: ${step}: ${firstLine(err) ?? whole}`], detail: whole };
}

export async function main(argv: string[], deps: GateDeps): Promise<GateResult> {
  let options;
  try {
    options = parseArguments(argv);
  } catch (err) {
    if (!(err instanceof GateUsageError)) throw err;
    return { code: 2, lines: [err.message, USAGE] };
  }
  const gate: Gate = { ...deps, options, start: deps.clock.now(), lines: [], step: 'condition 1, mergeable' };
  try {
    const passed = await conditions(gate);
    return { code: 0, lines: [...gate.lines, passed] };
  } catch (err) {
    if (err instanceof GateFailedError) return { code: 1, lines: [...gate.lines, `failed: ${err.message}`] };
    return failedIn(gate.lines, gate.step, err);
  }
}

function report(result: GateResult) {
  if (result.detail !== undefined) console.error(result.detail);
  for (const line of result.lines) console.log(line);
  process.exitCode = result.code;
}

if (import.meta.main) {
  const cwd = process.cwd();
  let checkedOut;
  try {
    checkedOut = { branch: await git.currentBranch(cwd), head: await git.headSha(cwd) };
  } catch (err) {
    report(failedIn([], 'condition 1, mergeable', err));
    process.exit();
  }
  const { branch, head } = checkedOut;
  if (branch === null) {
    console.log('failed: condition 1, mergeable: HEAD is detached, so no branch has a PR');
    process.exit(1);
  }
  const deps: GateDeps = {
    gh: async (args, timeoutMs) => (await exec.run('gh', args, { cwd, timeoutMs })).stdout,
    clock: clockModule.WALL_CLOCK,
    branch,
    head,
  };
  report(await main(process.argv.slice(2), deps));
}
