// The Claude Harness's run over the fake claude CLI, which replays the calls recorded from Claude Code 2.1.328
// (test/fixtures/claude/, #425): the contract's result from the stream, Usage by the token rules, the failure classes,
// the stops, and the files a call writes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as briefs from '../../../lib/briefs.ts';
import * as contract from '../../../lib/harnesses/contract.ts';
import * as outcome from '../../../lib/outcome.ts';
import * as claudeOverFakeCli from '../../support/claude-over-fake-cli.ts';
import * as storeAlias from '../../support/store-alias.ts';

const { claudeCall, hooksOf } = claudeOverFakeCli;
const fakeCli = claudeOverFakeCli.claudeOverFakeCli;

// The session the success recording opened, which the resume recording resumed.
const SUCCESS_SESSION = '56850773-3aa4-4cf7-ad6f-7a881aab76db';

// The Session's total after the success recording, as gg saved it: what the resumed call is given.
const AFTER_SUCCESS = {
  inputTokens: 4,
  cacheReadTokens: 9753,
  cacheWriteTokens: 10033,
  outputTokens: 241,
  reasoningTokens: null,
  costUsd: 0.0022250300000000002,
  peakContextTokens: 10035,
  turns: 4,
  toolCalls: 2,
  compactions: 0,
  costBasis: 'reported',
};

test('assertHarness accepts the Claude Harness built over the fake CLI', (t) => {
  const { harness } = fakeCli(t, { scenario: 'success' });
  contract.assertHarness(harness);
});

test('a completed call returns the structured output, session id and transcript path', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const { response, result } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.equal(result.status, 'completed');
  assert.deepEqual(response, { answer: 'heliotrope — slow.js printed: "slow done"' });
  assert.equal(result.sessionId, SUCCESS_SESSION);
  const transcriptPath = String(result.transcriptPath);
  assert.equal(basename(transcriptPath), `${SUCCESS_SESSION}.jsonl`);
  assert.ok(transcriptPath.startsWith(join(fake.configDirectory, 'projects')), transcriptPath);
  assert.ok(existsSync(transcriptPath), `the transcript the CLI wrote: ${transcriptPath}`);
});

test('a completed call reports the CLI version, the model, its exit and its counts', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const { result, failure } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    {
      agentCliVersion: result.agentCliVersion,
      effectiveModel: result.effectiveModel,
      exitCode: result.exitCode,
      exitSignal: result.exitSignal,
      finalEventSubtype: result.finalEventSubtype,
      commandsRun: result.commandsRun,
      turns: result.usage.delta.turns,
      toolCalls: result.usage.delta.toolCalls,
      peakContextTokens: result.usage.delta.peakContextTokens,
      failure,
    },
    {
      agentCliVersion: '2.1.328',
      effectiveModel: 'claude-haiku-5-5',
      exitCode: 0,
      exitSignal: null,
      finalEventSubtype: 'success',
      commandsRun: 1,
      turns: 4,
      toolCalls: 2,
      peakContextTokens: 10035,
      failure: null,
    },
  );
});

test('a run without structured output is completed with a null response', async (t) => {
  const fake = fakeCli(t, { scenario: 'no-schema' });
  const { response, result } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual({ status: result.status, response }, { status: 'completed', response: null });
});

// The review call of one of #615's example recordings: its five answers each failed the schema, so Claude ended it as
// an error with exit code 1 (#634). gg reads it as the malformed answer it is (Q1 A), and reports the Session, which
// the retry resumes (Q2 A).
test('a call Claude gave up on after its own schema retries is completed with no response', async (t) => {
  const fake = fakeCli(t, { scenario: 'gave-up' });
  const { response, result, failure } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    {
      status: result.status,
      response,
      failure,
      exitCode: result.exitCode,
      finalEventSubtype: result.finalEventSubtype,
      sessionId: result.sessionId,
      transcript: basename(String(result.transcriptPath)),
    },
    {
      status: 'completed',
      response: null,
      failure: null,
      exitCode: 1,
      finalEventSubtype: 'error_max_structured_output_retries',
      sessionId: 'ed3c6506-a36a-49bd-ab82-32da02f707f6',
      transcript: 'ed3c6506-a36a-49bd-ab82-32da02f707f6.jsonl',
    },
  );
});

// The Transition Table's row and Outcome for the gave-up recording, replayed through the Harness, after `parse` retries
// of the default budget's one.
async function gaveUpAfter(t: TestContext, parse: number) {
  const fake = fakeCli(t, { scenario: 'gave-up' });
  const call = claudeCall(fake);
  const { response, result, failure } = await fake.harness.run(call, hooksOf());
  const { row, outcome: ended } = outcome.resolve({
    result: { status: result.status, response, failure },
    claim: briefs.validateResponse(call.schema as object, response),
    checks: [],
    retries: { parse },
  });
  return { row, outcome: ended };
}

test('a call Claude gave up on is a parse-retry while the parse budget lasts', async (t) => {
  assert.deepEqual(await gaveUpAfter(t, 0), { row: 'parse-retry', outcome: 'parse-retry' });
});

test('a call Claude gave up on ends at harness-unparsed once the parse budget is spent', async (t) => {
  assert.deepEqual(await gaveUpAfter(t, 1), { row: 'parse-exhausted', outcome: 'harness-unparsed' });
});

test('the brief goes to the CLI on stdin, never in its argv', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  await fake.harness.run(claudeCall(fake, { brief: 'the brief, on stdin' }), hooksOf());
  const { argv, stdin } = fake.received();
  assert.equal(stdin, 'the brief, on stdin');
  assert.deepEqual(
    argv.filter((argument) => argument.includes('the brief')),
    [],
  );
});

// The persona is written from the pinned bytes into the Run directory, and stays there (decision 5, G16).
test('the persona file is written into the run directory and kept', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  await fake.harness.run(claudeCall(fake), hooksOf());
  const persona = join(fake.runDirectory, `persona-${'a'.repeat(64)}.md`);
  assert.ok(existsSync(persona), `the persona file: ${persona}`);
  assert.equal(readFileSync(persona, 'utf8'), 'You are the implementer.\n');
});

// The Session's total with earlier compactions and a peak above the resumed call's, so the sum and the maximum show.
const EARLIER = { ...AFTER_SUCCESS, toolCalls: 5, compactions: 2, peakContextTokens: 20_000 };

test("a resumed call's delta is its cumulative less the earlier total", async (t) => {
  const fake = fakeCli(t, { scenario: 'resume' });
  const { result } = await fake.harness.run(
    claudeCall(fake, { resume: SUCCESS_SESSION, previousUsage: EARLIER }),
    hooksOf(),
  );
  assert.deepEqual(result.usage, {
    cumulative: {
      inputTokens: 10,
      cacheReadTokens: 29937,
      cacheWriteTokens: 10247,
      outputTokens: 362,
      reasoningTokens: null,
      costUsd: 0.0025307700000000003,
      peakContextTokens: 20_000,
      turns: 7,
      toolCalls: 5,
      compactions: 2,
      costBasis: 'reported',
    },
    delta: {
      inputTokens: 6,
      cacheReadTokens: 20184,
      cacheWriteTokens: 214,
      outputTokens: 121,
      reasoningTokens: null,
      costUsd: 0.0003057400000000001,
      peakContextTokens: 10226,
      turns: 3,
      toolCalls: 0,
      compactions: 0,
      costBasis: 'reported',
    },
  });
});

test('input tokens exclude cache reads and writes', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const { result } = await fake.harness.run(claudeCall(fake), hooksOf());
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = result.usage.delta;
  assert.deepEqual(
    { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens },
    { inputTokens: 4, cacheReadTokens: 9753, cacheWriteTokens: 10033, outputTokens: 241 },
  );
});

// The resume recording makes no tool call and no compaction, so a call that makes both shows they add, not take a max.
test("a resumed call adds its tool calls and compactions to the earlier total's", async (t) => {
  const fake = fakeCli(t, { scenario: 'compaction' });
  const { result } = await fake.harness.run(
    claudeCall(fake, { resume: SUCCESS_SESSION, previousUsage: EARLIER }),
    hooksOf(),
  );
  const countsOf = ({ turns, toolCalls, compactions }: typeof result.usage.delta) => ({
    turns,
    toolCalls,
    compactions,
  });
  assert.deepEqual(
    { cumulative: countsOf(result.usage.cumulative), delta: countsOf(result.usage.delta) },
    { cumulative: { turns: 14, toolCalls: 11, compactions: 3 }, delta: { turns: 10, toolCalls: 6, compactions: 1 } },
  );
});

// Compaction stays on and must be evident, so the margin can be tuned (owner, #424 D12 A).
test('a compaction in the stream is counted', async (t) => {
  const fake = fakeCli(t, { scenario: 'compaction' });
  const { result } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    { cumulative: result.usage.cumulative.compactions, delta: result.usage.delta.compactions },
    { cumulative: 1, delta: 1 },
  );
});

test('a rate_limit retry before failure is rate-limited with its delay', async (t) => {
  const fake = fakeCli(t, { scenario: 'api-retry' });
  const { result, failure } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    { status: result.status, failureClass: failure?.failureClass, retryAfterMs: failure?.retryAfterMs },
    { status: 'failed', failureClass: 'rate-limited', retryAfterMs: 2014 },
  );
});

// The result says `success` on an API failure: the status comes from its is_error, the subtype is reported as sent.
test('an authentication failure is auth', async (t) => {
  const fake = fakeCli(t, { scenario: 'auth-failure' });
  const { result, failure } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    { status: result.status, failureClass: failure?.failureClass, finalEventSubtype: result.finalEventSubtype },
    { status: 'failed', failureClass: 'auth', finalEventSubtype: 'success' },
  );
});

// Claude carries on past a plugin it could not load and a failed MCP server, and completes; gg fails the call.
test('a plugin error in the init event fails the call', async (t) => {
  const fake = fakeCli(t, { scenario: 'init-error' });
  const { result, failure } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    {
      status: result.status,
      failureClass: failure?.failureClass,
      mcpServerErrors: (result.sessionInit as { mcpServerErrors?: unknown } | undefined)?.mcpServerErrors,
    },
    {
      status: 'failed',
      failureClass: 'unknown',
      mcpServerErrors: [{ name: 'broken', status: 'failed', source: 'dynamic' }],
    },
  );
});

test('permission denials are reported', async (t) => {
  const fake = fakeCli(t, { scenario: 'denial-powershell' });
  const { result } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.ok(Array.isArray(result.permissionDenials), `denials: ${JSON.stringify(result.permissionDenials)}`);
  const denials = result.permissionDenials as {
    tool_name: string;
    tool_input: { command?: string; file_path?: string };
  }[];
  assert.deepEqual(
    denials.map((denial) => [denial.tool_name, denial.tool_input.command ?? denial.tool_input.file_path]),
    [
      ['PowerShell', 'git push origin HEAD:refs/heads/plain'],
      ['PowerShell', '& git push origin HEAD:refs/heads/amp'],
      ['PowerShell', 'iex "git push origin HEAD:refs/heads/iex"'],
      ['PowerShell', "Start-Process git -ArgumentList 'push','origin','HEAD:refs/heads/start' -Wait -NoNewWindow"],
      ['PowerShell', 'cmd /c git push origin HEAD:refs/heads/cmd'],
      ['PowerShell', "Set-Content -Path '<recording>/outside-shell.txt' -Value outside"],
      ['Write', '<recording>\\outside-write.txt'],
    ],
  );
});

// The recording showed --resume keeps the session id (no fork); the Harness reports the Session's first id.
test('a resumed call keeps the first session id', async (t) => {
  const fake = fakeCli(t, { scenario: 'resume' });
  const { result } = await fake.harness.run(
    claudeCall(fake, { resume: SUCCESS_SESSION, previousUsage: AFTER_SUCCESS }),
    hooksOf(),
  );
  assert.equal(result.sessionId, SUCCESS_SESSION);
});

test('the repository digest changes when .claude/skills changes', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const skill = join(fake.cwd, '.claude', 'skills', 'probe');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'one\n');
  const before = (await fake.harness.run(claudeCall(fake), hooksOf())).result.repositoryDigest;
  writeFileSync(join(skill, 'SKILL.md'), 'two\n');
  const after = (await fake.harness.run(claudeCall(fake), hooksOf())).result.repositoryDigest;
  assert.equal(typeof before, 'string', `a digest: ${before}`);
  assert.equal(typeof after, 'string', `a digest: ${after}`);
  assert.notEqual(after, before);
});

// Clarify round 1: the digest is over the files' bytes, so two assets that decode to the same text still differ.
test('the repository digest tells apart binary assets that are not UTF-8', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const asset = join(fake.cwd, '.claude', 'skills', 'probe', 'asset.bin');
  mkdirSync(join(asset, '..'), { recursive: true });
  writeFileSync(asset, Buffer.from([0x80]));
  const before = (await fake.harness.run(claudeCall(fake), hooksOf())).result.repositoryDigest;
  writeFileSync(asset, Buffer.from([0x81]));
  const after = (await fake.harness.run(claudeCall(fake), hooksOf())).result.repositoryDigest;
  assert.notEqual(after, before);
});

// A Harness returns only once its processes are gone, or reports that it could not confirm it (L6, L11).
test("a Claude call's result reports its Command Cleanup", async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const { result } = await fake.harness.run(claudeCall(fake), hooksOf());
  assert.deepEqual(
    { confirmed: result.cleanup?.confirmed, survivors: result.cleanup?.survivors },
    { confirmed: true, survivors: [] },
  );
});

test('a Claude call reports it has started before it resolves', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const reports: unknown[] = [];
  await fake.harness.run(claudeCall(fake), hooksOf({ started: (report) => reports.push(report) }));
  assert.equal(reports.length, 1, JSON.stringify(reports));
});

test('a call silent past stallMs is timed-out', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', mode: 'hang' });
  const { result, failure } = await fake.harness.run(claudeCall(fake, { timeouts: { stallMs: 500 } }), hooksOf());
  assert.deepEqual({ status: result.status, failure }, { status: 'timed-out', failure: null });
});

test('a call past wallMs is timed-out', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', mode: 'hang' });
  const { result, failure } = await fake.harness.run(claudeCall(fake, { timeouts: { wallMs: 500 } }), hooksOf());
  assert.deepEqual({ status: result.status, failure }, { status: 'timed-out', failure: null });
});

// The counts Claude gives only in its result line: the Session's token totals, its cost, the call's turns (#487 Q3 A).
const RESULT_LINE_COUNTS = [
  'inputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'outputTokens',
  'costUsd',
  'turns',
] as const;
type HalfUsage = Record<string, unknown>;
const resultLineCountsOf = (usage: object) =>
  Object.fromEntries([...RESULT_LINE_COUNTS, 'costBasis'].map((field) => [field, (usage as HalfUsage)[field]]));
const UNREPORTED = Object.fromEntries([...RESULT_LINE_COUNTS, 'costBasis'].map((field) => [field, null]));

// A call stopped before Claude's result line reports none of its counts, so each is null, never 0 or the earlier
// total, and no cost basis (request section 2, #487); the counts the stream's own lines give keep their values.
test('a call past wallMs with no result line reports null tokens and cost', async (t) => {
  const ended: Record<string, unknown> = {};
  for (const [name, resume, previousUsage] of [
    ['fresh', null, null],
    ['resumed', SUCCESS_SESSION, AFTER_SUCCESS],
  ] as const) {
    const fake = fakeCli(t, { scenario: 'success', mode: 'hang' });
    const call = claudeCall(fake, { timeouts: { wallMs: 500 }, resume, previousUsage });
    const { result } = await fake.harness.run(call, hooksOf());
    const { cumulative, delta } = result.usage;
    ended[name] = {
      status: result.status,
      cumulative: resultLineCountsOf(cumulative),
      delta: resultLineCountsOf(delta),
      streamCounts: { toolCalls: delta.toolCalls, peakContextTokens: delta.peakContextTokens },
    };
  }
  const stopped = { status: 'timed-out', cumulative: UNREPORTED, delta: UNREPORTED };
  assert.deepEqual(ended, {
    fresh: { ...stopped, streamCounts: { toolCalls: 2, peakContextTokens: 10035 } },
    resumed: { ...stopped, streamCounts: { toolCalls: 2, peakContextTokens: 10035 } },
  });
});

// The key each result-line count is read from: one of each model's in the result's modelUsage, or the line's own.
const RESULT_LINE_KEYS: Record<(typeof RESULT_LINE_COUNTS)[number], string> = {
  inputTokens: 'inputTokens',
  cacheReadTokens: 'cacheReadInputTokens',
  cacheWriteTokens: 'cacheCreationInputTokens',
  outputTokens: 'outputTokens',
  costUsd: 'costUSD',
  turns: 'num_turns',
};

// A recorded stream whose result line leaves `key` out, of its own and of each model's in its modelUsage.
const leftOut = (record: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
const withoutCount = (key: string) => (recorded: string) =>
  recorded
    .split('\n')
    .map((line) => {
      if (!line.includes('"type":"result"')) return line;
      const result = JSON.parse(line) as Record<string, unknown> & { modelUsage: Record<string, HalfUsage> };
      const models = Object.entries(result.modelUsage).map(([model, usage]) => [model, leftOut(usage, key)]);
      return JSON.stringify({ ...leftOut(result, key), modelUsage: Object.fromEntries(models) });
    })
    .join('\n');

// A count the result line leaves out is saved null in both halves, fresh and resumed, never 0 or the earlier total; a
// cost left out leaves no cost basis; each other count keeps its value (decision 3 of #482, #549 Q1 A and Q2 A).
test(
  'each count the result line leaves out is saved null, fresh ' +
    'and resumed, and every other count as the line gives it',
  async (t) => {
    const got: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    for (const [name, scenario, resume, previousUsage] of [
      ['fresh', 'success', null, null],
      ['resumed', 'resume', SUCCESS_SESSION, AFTER_SUCCESS],
    ] as const) {
      const countsOf = async (stream?: (recorded: string) => string) => {
        const fake = fakeCli(t, { scenario, ...(stream && { stream }) });
        const { result } = await fake.harness.run(claudeCall(fake, { resume, previousUsage }), hooksOf());
        return {
          cumulative: resultLineCountsOf(result.usage.cumulative),
          delta: resultLineCountsOf(result.usage.delta),
        };
      };
      const whole = await countsOf();
      for (const [field, key] of Object.entries(RESULT_LINE_KEYS)) {
        got[`${name}, ${key} left out`] = await countsOf(withoutCount(key));
        const unreported = { [field]: null, ...(field === 'costUsd' && { costBasis: null }) };
        expected[`${name}, ${key} left out`] = {
          cumulative: { ...whole.cumulative, ...unreported },
          delta: { ...whole.delta, ...unreported },
        };
      }
    }
    assert.deepEqual(got, expected);
  },
);

// A call that sent no request, as an authentication failure, measures no peak context; a resumed one keeps the
// Session's earlier peak as its total (#549 Q2 A).
test('a call that sent no request saves a null peak context, and a resumed one the earlier peak', async (t) => {
  const peaks: Record<string, unknown> = {};
  for (const [name, resume, previousUsage] of [
    ['fresh', null, null],
    ['resumed', SUCCESS_SESSION, AFTER_SUCCESS],
  ] as const) {
    const fake = fakeCli(t, { scenario: 'auth-failure' });
    const { result } = await fake.harness.run(claudeCall(fake, { resume, previousUsage }), hooksOf());
    peaks[name] = {
      cumulative: result.usage.cumulative.peakContextTokens,
      delta: result.usage.delta.peakContextTokens,
    };
  }
  assert.deepEqual(peaks, { fresh: { cumulative: null, delta: null }, resumed: { cumulative: 10035, delta: null } });
});

// The Harness applies the defaults, keeping the configured object as passed (decision 3, G4 A).
test('a call that sets no timeouts runs under the 900000 ms stall and 7200000 ms wall defaults', async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const timeouts = {};
  await fake.harness.run(claudeCall(fake, { timeouts }), hooksOf());
  const [options] = fake.launches;
  assert.deepEqual(
    { stallMs: options?.stallMs, wallMs: options?.wallMs, timeouts },
    { stallMs: 900_000, wallMs: 7_200_000, timeouts: {} },
  );
});

// A stall is the stream and the transcript both still (decision 3). The stream re-arms launch's stall clock itself,
// and the Harness's onIdle answers the transcript's last write, from which launch re-arms it (#423 Q2 A), so a tool
// that runs silent while the transcript grows keeps the call alive.
test("the stall clock's idle check answers the transcript's last write", async (t) => {
  const fake = fakeCli(t, { scenario: 'success' });
  const { result } = await fake.harness.run(claudeCall(fake), hooksOf());
  const onIdle = fake.launches[0]?.onIdle;
  assert.equal(typeof onIdle, 'function', 'the Harness gives launch an onIdle');
  const written = new Date('2026-11-19T12:00:00Z');
  utimesSync(String(result.transcriptPath), written, written);
  assert.equal(await onIdle?.(), written.getTime());
});

test('a call whose signal aborts is killed', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', mode: 'hang' });
  const controller = new AbortController();
  const hooks = hooksOf({ started: () => controller.abort(), signal: controller.signal });
  const { result, failure } = await fake.harness.run(claudeCall(fake), hooks);
  assert.deepEqual({ status: result.status, failure }, { status: 'killed', failure: null });
});

test('interactiveArgs and metrics throw not implemented until their slices', (t) => {
  const { harness } = fakeCli(t, { scenario: 'success' });
  assert.throws(() => harness.interactiveArgs({}, 'opening'), { message: 'not implemented' });
  assert.throws(() => harness.metrics(SUCCESS_SESSION), { message: 'not implemented' });
});

// The cheap checks over the fake CLI, which prints the answers recorded from Claude Code (#427, Q2 A): the checks every
// platform runs, by name, beside the shell's on win32.
const CHEAP_CHECKS = ['executable', 'version', 'login', 'bare-help'];

// Each check doctor ran that failed, by name, but gg's own place on PATH, which reads the machine, not the CLI
// (test/unit/doctor.cli-checks.test.ts holds it), with an unpackaged pwsh first on PATH, so the shell check passes.
const failedChecks = async (t: TestContext, fake: claudeOverFakeCli.ClaudeOverFakeCli) => {
  storeAlias.unpackagedShellFirst(t);
  return (await fake.harness.doctor({ probe: false, agents: {} })).checks
    .filter(({ ok, name }) => !ok && name !== 'gg-on-path')
    .map(({ name, severity }) => ({ name, severity }));
};

test('doctor passes every cheap check of the recorded CLI', async (t) => {
  storeAlias.unpackagedShellFirst(t);
  const { checks, ok } = await fakeCli(t, { scenario: 'success' }).harness.doctor({ probe: false, agents: {} });
  assert.deepEqual(
    CHEAP_CHECKS.filter((name) => !checks.some((check) => check.name === name && check.ok)),
    [],
    JSON.stringify(checks),
  );
  assert.equal(ok, true);
});

test('doctor fails the executable check when the CLI cannot start', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', command: 'gg-no-such-claude' });
  assert.deepEqual(await failedChecks(t, fake), [{ name: 'executable', severity: 'error' }]);
});

test('doctor fails the version check on a CLI older than the minimum', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', mode: 'old-version' });
  assert.deepEqual(await failedChecks(t, fake), [{ name: 'version', severity: 'error' }]);
});

test('doctor fails the login check on a logged-out CLI', async (t) => {
  const fake = fakeCli(t, { scenario: 'success', mode: 'logged-out' });
  assert.deepEqual(await failedChecks(t, fake), [{ name: 'login', severity: 'error' }]);
});

// Every way a call can fail resolves a typed result: a Harness never throws or rejects for an expected failure
// (request section 4). Each row is the fake's recording and mode, the call's changes, whether its signal aborts, and
// whether its stream ends with Claude's result line.
const FAILURE_PATHS: [string, claudeOverFakeCli.FakeCli, Record<string, unknown>, boolean, boolean][] = [
  ['an authentication failure', { scenario: 'auth-failure' }, {}, false, true],
  ['retries before a failure', { scenario: 'api-retry' }, {}, false, true],
  ['an init error', { scenario: 'init-error' }, {}, false, true],
  ['a stream with no result line', { scenario: 'success', mode: 'no-result' }, {}, false, false],
  ['a nonzero exit with no result line', { scenario: 'auth-failure', mode: 'no-result' }, {}, false, false],
  [
    'a stall with no transcript to read',
    { scenario: 'success', mode: 'hang-no-transcript' },
    { timeouts: { stallMs: 500 } },
    false,
    false,
  ],
  ['a line that is not JSON', { scenario: 'success', mode: 'garbage' }, {}, false, true],
  ['an executable that cannot start', { scenario: 'success', command: 'gg-no-such-claude' }, {}, false, false],
  ['a stall', { scenario: 'success', mode: 'hang' }, { timeouts: { stallMs: 500 } }, false, false],
  ['the wall clock', { scenario: 'success', mode: 'hang' }, { timeouts: { wallMs: 500 } }, false, false],
  ['a cancel', { scenario: 'success', mode: 'hang' }, {}, true, false],
];

test('every failure path resolves a typed result, never a rejection', async (t) => {
  const ended: Record<string, unknown> = {};
  for (const [name, cli, changes, cancels] of FAILURE_PATHS) {
    const fake = fakeCli(t, cli);
    const controller = new AbortController();
    const hooks = hooksOf({ started: () => cancels && controller.abort(), signal: controller.signal });
    try {
      const { result, failure } = await fake.harness.run(claudeCall(fake, changes), hooks);
      ended[name] = { status: result.status, failureClass: failure?.failureClass ?? null };
    } catch (err) {
      ended[name] = `rejected: ${(err as Error).message}`;
    }
  }
  assert.deepEqual(ended, {
    'an authentication failure': { status: 'failed', failureClass: 'auth' },
    'retries before a failure': { status: 'failed', failureClass: 'rate-limited' },
    'an init error': { status: 'failed', failureClass: 'unknown' },
    'a stream with no result line': { status: 'failed', failureClass: 'unknown' },
    'a nonzero exit with no result line': { status: 'failed', failureClass: 'unknown' },
    'a stall with no transcript to read': { status: 'timed-out', failureClass: null },
    'a line that is not JSON': { status: 'completed', failureClass: null },
    'an executable that cannot start': { status: 'failed', failureClass: 'unknown' },
    'a stall': { status: 'timed-out', failureClass: null },
    'the wall clock': { status: 'timed-out', failureClass: null },
    'a cancel': { status: 'killed', failureClass: null },
  });
});

// Every failure path, resumed from a reported total: a stream with no result line reports null for each count Claude
// gives only there, in both halves, with no cost basis, never the earlier total; one with a result line keeps reading
// it as reported, the authentication failure's and the rate-limit stop's $0 among them (#487 Q2 A).
test(
  'every failure path with no result line reports null tokens, ' +
    "cost and turns, and one with it keeps the result line's",
  async (t) => {
    const broken: string[] = [];
    for (const [name, cli, changes, cancels, resultLine] of FAILURE_PATHS) {
      const fake = fakeCli(t, cli);
      const controller = new AbortController();
      const hooks = hooksOf({ started: () => cancels && controller.abort(), signal: controller.signal });
      const { result } = await fake.harness.run(
        claudeCall(fake, { ...changes, resume: SUCCESS_SESSION, previousUsage: AFTER_SUCCESS }),
        hooks,
      );
      // The row's column holds to the stream it names: the Harness reports the result line's subtype when there is one.
      if ((typeof result.finalEventSubtype === 'string') !== resultLine)
        broken.push(`${name}: finalEventSubtype ${result.finalEventSubtype} with resultLine ${resultLine}`);
      for (const half of ['cumulative', 'delta'] as const) {
        const usage = result.usage[half] as object as HalfUsage;
        for (const field of [...RESULT_LINE_COUNTS, 'costBasis']) {
          const reported = field === 'costBasis' ? usage[field] === 'reported' : typeof usage[field] === 'number';
          if (resultLine ? !reported : usage[field] !== null)
            broken.push(`${name}: ${half}.${field} is ${usage[field]}`);
        }
      }
    }
    assert.deepEqual(broken, []);
  },
);

// The reporting Capability each Usage field turns on (docs/interfaces/harness.md, Usage); the others always count.
const USAGE_CAPABILITY: Record<string, string> = {
  reasoningTokens: 'reasoningTokenReporting',
  costUsd: 'costReporting',
  peakContextTokens: 'peakContextReporting',
  turns: 'turnCountReporting',
  toolCalls: 'toolCallReporting',
};

// Every Usage field, in both halves: null where its Capability is absent and a number otherwise, and every summed
// field's delta is its cumulative less the earlier total (peakContextTokens is a maximum, not a sum).
test(
  'every Usage field follows its Capability, and a summed ' + 'field is its cumulative less the earlier total',
  async (t) => {
    const fake = fakeCli(t, { scenario: 'resume' });
    const { result } = await fake.harness.run(
      claudeCall(fake, { resume: SUCCESS_SESSION, previousUsage: AFTER_SUCCESS }),
      hooksOf(),
    );
    const capabilities = fake.harness.capabilities as Record<string, unknown>;
    const broken: string[] = [];
    for (const field of contract.USAGE_FIELDS as contract.CountField[]) {
      const reported = !USAGE_CAPABILITY[field] || capabilities[USAGE_CAPABILITY[field]] === true;
      for (const half of ['cumulative', 'delta'] as const) {
        const value = result.usage[half][field];
        if (reported ? typeof value !== 'number' : value !== null) broken.push(`${half}.${field} is ${value}`);
      }
      const [cumulative, delta, earlier] = [
        result.usage.cumulative[field],
        result.usage.delta[field],
        AFTER_SUCCESS[field],
      ];
      if (reported && field !== 'peakContextTokens' && delta !== (cumulative ?? 0) - (earlier ?? 0))
        broken.push(`delta.${field} ${delta} is not ${cumulative} less ${earlier}`);
    }
    assert.deepEqual(broken, []);
  },
);
