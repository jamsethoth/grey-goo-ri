// One Agent CLI call (#480): its stops, its cancel and its failure at exit, over a launch double and a stand-in stream
// that is neither Claude's nor Codex's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as cliCall from '../../lib/harnesses/cli-call.ts';

// The launch the module is handed, as a small test may name it without importing lib/exec.ts.
type Runner = Parameters<typeof cliCall.run>[0];
type LaunchResult = Awaited<ReturnType<Runner['launch']>>;

// The stand-in CLI's stream: a line per event, which ends well only with a done line.
const SAID = '{"event":"said","text":"working"}';
const DONE = '{"event":"done"}';
const readStandIn = (lines: string[]) => ({
  lines,
  failure: lines.includes(DONE)
    ? null
    : { failureClass: 'unknown', message: 'the stand-in stream ended with no done line' },
});

const CLEANUP = { confirmed: true, survivors: [], reason: null, containment: { kind: 'none' as const } };
const EXITED: LaunchResult = {
  code: 0,
  signal: null,
  timedOut: null,
  cancelled: false,
  stderrTail: '',
  cleanup: CLEANUP,
};

// A launch double: the CLI prints `lines`, then stays silent for `silentMs`, which the stall clock stops when it is
// past stallMs, then ends as `ended` says; a call whose signal was aborted ends cancelled.
const launcher = ({
  lines,
  silentMs = 0,
  ended = {},
}: {
  lines: string[];
  silentMs?: number;
  ended?: Partial<LaunchResult>;
}): Runner => ({
  launch: (options) => {
    for (const line of lines) options.onLine?.(line);
    if (options.signal?.aborted === true) return Promise.resolve({ ...EXITED, code: null, cancelled: true });
    if (options.stallMs !== undefined && silentMs > options.stallMs)
      return Promise.resolve({ ...EXITED, code: null, timedOut: 'stall' });
    return Promise.resolve({ ...EXITED, ...ended });
  },
});

const hooksOf = (signal = new AbortController().signal) => ({ started: () => undefined, signal });
const LAUNCH = { command: 'stand-in', args: ['--json'], cwd: '.', input: 'brief', stallMs: 1_000, wallMs: 60_000 };

test('a stream that goes silent past stallMs ends timed-out', async () => {
  const runner = launcher({ lines: [SAID], silentMs: 5_000 });
  const ended = await cliCall.run(runner, hooksOf(), { launch: LAUNCH, read: readStandIn });
  assert.equal(ended.status, 'timed-out');
  // A stop is no failure of the stream's, though it ended with no done line.
  assert.equal(ended.failure, null);
  assert.deepEqual(ended.stream.lines, [SAID]);
});

test('a cancel ends killed', async () => {
  const cancel = new AbortController();
  cancel.abort();
  const ended = await cliCall.run(launcher({ lines: [SAID] }), hooksOf(cancel.signal), {
    launch: LAUNCH,
    read: readStandIn,
  });
  assert.equal(ended.status, 'killed');
  assert.equal(ended.failure, null);
});

test('a nonzero exit puts the stderr tail in the failure message', async () => {
  const runner = launcher({ lines: [SAID], ended: { code: 2, stderrTail: '  at stand-in: out of memory\n' } });
  const ended = await cliCall.run(runner, hooksOf(), { launch: LAUNCH, read: readStandIn });
  assert.equal(ended.status, 'failed');
  assert.deepEqual(ended.failure, {
    failureClass: 'unknown',
    message: 'the stand-in stream ended with no done line\nstderr:   at stand-in: out of memory',
  });
  assert.equal(ended.ended?.code, 2);
});

test("the stall clock's idle check answers the Harness's last activity from the lines so far", async () => {
  const asked: (number | null)[] = [];
  const runner: Runner = {
    launch: async (options) => {
      options.onLine?.(SAID);
      asked.push(await options.onIdle!());
      return EXITED;
    },
  };
  await cliCall.run(runner, hooksOf(), { launch: LAUNCH, read: readStandIn, lastActivity: (lines) => lines.length });
  assert.deepEqual(asked, [1]);
});

// Every Harness on this call passes a launch's second started report on (#532, ADR 0030 decision 4): none, once the
// watcher sees an escapee, after job.
test("a launch's none report after job reaches the Harness's started hook", async () => {
  const reported: string[] = [];
  const runner: Runner = {
    launch: (options) => {
      options.onStarted?.({ kind: 'job' });
      options.onStarted?.({ kind: 'none' });
      return Promise.resolve(EXITED);
    },
  };
  const hooks = { started: ({ kind }: { kind: string }) => void reported.push(kind), signal: hooksOf().signal };
  await cliCall.run(runner, hooks, { launch: LAUNCH, read: readStandIn });
  assert.deepEqual(reported, ['job', 'none']);
});

// A started hook that throws, as a failed none save does, throws into the launch, which ends the call (#532 Q2 A).
test("a started hook's throw reaches the launch", async () => {
  const thrown: unknown[] = [];
  const runner: Runner = {
    launch: (options) => {
      try {
        options.onStarted?.({ kind: 'none' });
      } catch (err) {
        thrown.push(err);
      }
      return Promise.resolve(EXITED);
    },
  };
  const saveFailed = new Error('the none save failed');
  const hooks = {
    started: () => {
      throw saveFailed;
    },
    signal: hooksOf().signal,
  };
  await cliCall.run(runner, hooks, { launch: LAUNCH, read: readStandIn });
  assert.deepEqual(thrown, [saveFailed]);
});

test('a launch that cannot start is an unknown failure, never a throw', async () => {
  const runner: Runner = { launch: () => Promise.reject(new Error('spawn stand-in ENOENT')) };
  const ended = await cliCall.run(runner, hooksOf(), { launch: LAUNCH, read: readStandIn });
  assert.deepEqual(
    { status: ended.status, failure: ended.failure, ended: ended.ended },
    { status: 'failed', failure: { failureClass: 'unknown', message: 'spawn stand-in ENOENT' }, ended: null },
  );
});

// The argument text of each cliCall.run call in `source`, up to its closing parenthesis.
const runCallsIn = (source: string) =>
  source
    .split('cliCall.run(')
    .slice(1)
    .map((after) => {
      let [depth, end] = [1, 0];
      while (depth > 0 && end < after.length) {
        const character = after[end++];
        if (character === '(') depth++;
        else if (character === ')') depth--;
      }
      return after.slice(0, end);
    });

// Each Harness's stall clock re-arms from its CLI's own last write as well as its stream (decision 3 of #425, #553), so
// every cliCall.run in lib passes lastActivity; the calls are found in the code, so a new Harness's is checked too.
test('every cliCall.run in lib passes a lastActivity hook', () => {
  const lib = new URL('../../lib/', import.meta.url);
  const calls = readdirSync(lib, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) =>
      runCallsIn(readFileSync(new URL(file, lib), 'utf8')).map((call) => ({ file: file.replaceAll('\\', '/'), call })),
    );
  assert.ok(calls.length >= 2, `found ${calls.length} cliCall.run calls in lib, not the Claude and Codex Harnesses'`);
  assert.deepEqual(
    calls.filter(({ call }) => !/\blastActivity\b/.test(call)).map(({ file }) => file),
    [],
    'these cliCall.run calls pass no lastActivity',
  );
});
