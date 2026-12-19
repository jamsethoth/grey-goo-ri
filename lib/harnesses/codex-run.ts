// One Attempt through `codex exec` (#482), for lib/harnesses/codex.ts alone: the launch profile's files written, the
// prompt on stdin, the call over the shared run loop (#480), and the contract's result from the stream, the -o file and
// the rollout, a resume held to the sandbox its rollout's last turn ran under.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as commandCleanup from '../command-cleanup.ts';
import type * as events from '../events.ts';
import type * as exec from '../exec.ts';
import * as jsonValue from '../json-value.ts';
import * as paths from '../paths.ts';
import type * as runContext from '../run-context.ts';
import type * as visit from '../visit.ts';
import * as cliCall from './cli-call.ts';
import type * as codex from './codex.ts';
import * as codexStream from './codex-stream.ts';
import * as contract from './contract.ts';
import * as realClis from './real-clis.ts';

// What run reads of the call beyond launchArgs's (docs/interfaces/harness.md, SentCall).
export interface RunCall extends codex.CodexCall {
  persona: { bytes: string };
  brief: string;
  previousUsage: events.Usage | null;
  tools: codex.CodexTools;
  timeouts: { stallMs?: number; wallMs?: number };
  env: Record<string, string>;
}

// What the Harness gives run: gg's Codex home, which holds the rollouts, and the launch profile's launch of a call,
// under its cancel signal, which fails when a listing does or Codex lacks a tool the call lists.
export interface Runs {
  codexHome: string;
  launch: (call: RunCall, signal: AbortSignal) => Promise<codex.Launch>;
}

type RunResult = Awaited<ReturnType<runContext.Harness['run']>>;

// The limits a call runs under when its Agent sets none, the Claude Harness's (decision 3 of #425).
const DEFAULT_TIMEOUTS = { stallMs: 900_000, wallMs: 7_200_000 };

const unknownFailure = (message: string): visit.HarnessFailure => ({
  failureClass: 'unknown',
  retryAfterMs: null,
  message,
});

// A call's Usage (decision 3, F3): turn.completed's tokens are the thread's total, the stream's tool calls this call's
// own, which a resumed call adds to the earlier total. Codex reports no cost, peak context, turns or compactions, and a
// stream with no turn.completed no tokens: each null, never 0, with no cost basis (#487).
function usageOf(stream: codexStream.CodexStream, previous: events.Usage | null) {
  const cumulative = contract.usageOf((field) =>
    field === 'toolCalls'
      ? (previous?.toolCalls ?? 0) + stream.toolCalls
      : (stream.totals?.[field as keyof codexStream.Totals] ?? null),
  );
  const delta = contract.usageDelta(cumulative, previous, null);
  return { cumulative: { ...cumulative, costBasis: null }, delta: { ...delta, costBasis: null } };
}

// A call that started no `codex exec`: its launch could not be built, a cancel came first, or its executable could not
// start.
function unstarted(
  failure: visit.HarnessFailure | null,
  stream: codexStream.CodexStream,
  call: RunCall,
  status: 'failed' | 'killed' = 'failed',
): RunResult {
  const usage = usageOf(stream, call.previousUsage);
  const result = {
    status,
    sessionId: null,
    transcriptPath: null,
    usage,
    cleanup: commandCleanup.NO_COMMAND,
  };
  return { response: null, result, failure };
}

// A resume or a fork recomputes its sandbox from its own flags (openai/codex#40149), so its rollout's last turn says
// what it ran under: a rollout missing, or under another sandbox than the call asked, discards the output (ported,
// feature-flow 89e1d67 lib/adapters.mjs:74-78,111). A read-only call with a scratch directory runs under its
// permission profile, which Codex 0.171 records as workspace-write, as it does ordinary workspace-write, so it is kept
// only when the scratch directory is the one path its last turn could write (#615).
function resumeFailure(call: RunCall, rollout: codexStream.Rollout | null): visit.HarnessFailure | null {
  if (call.resume === null) return null;
  const scratch = call.access === 'read-only' ? call.scratch : undefined;
  const access = call.access === 'workspace-write' || scratch != null ? 'workspace-write' : 'read-only';
  if (rollout === null) return unknownFailure(`the rollout of resumed thread ${call.resume} is missing`);
  if (rollout.sandbox === access && scratch != null) {
    const [only, ...more] = rollout.writable;
    if (only !== undefined && more.length === 0 && paths.pathKey(only) === paths.pathKey(scratch)) return null;
    return unknownFailure(
      `resumed thread ${call.resume} could write ${rollout.writable.join(', ')}, not only ${scratch}`,
    );
  }
  if (rollout.sandbox === access) return null;
  return unknownFailure(
    `resumed thread ${call.resume} ran under ${rollout.sandbox ?? 'no recorded sandbox'}, not ${access}`,
  );
}

// The -o file's final message, never a message the stream sent first (decision 2, F2, codex#19816); none, or text
// that is no JSON, is the malformed case, which gg's validation of the response handles.
function finalMessage(path: string): jsonValue.JsonValue {
  if (!existsSync(path)) return null;
  try {
    return jsonValue.checked(JSON.parse(readFileSync(path, 'utf8')), 'the final message');
  } catch {
    return null;
  }
}

// The launch with its files written, and no final message left from an earlier try at the same Attempt.
async function prepared(runs: Runs, call: RunCall, signal: AbortSignal) {
  const launched = await runs.launch(call, signal);
  for (const [path, text] of Object.entries(launched.files)) writeFileSync(path, text);
  realClis.placeStandIns(call);
  rmSync(launched.lastMessage, { force: true });
  return launched;
}

// Codex has no system-prompt flag, so the persona, then gg's skills list, lead a Session's first prompt; a resumed
// thread already holds both (ported, feature-flow 89e1d67 lib/adapters.mjs:70-71; Q4 A). A fork takes the persona of
// the one who asks it (#485).
const promptOf = (call: RunCall, launched: codex.Launch) =>
  call.resume === null || call.fork === true
    ? [call.persona.bytes, launched.skills, call.brief].filter(Boolean).join('\n\n')
    : call.brief;

// What the rollout tells of the call: where it is, and the CLI version, model and effort its last turn ran with.
const rolloutFacts = (rollout: codexStream.Rollout | null) => ({
  transcriptPath: rollout?.path ?? null,
  agentCliVersion: rollout?.cliVersion ?? null,
  effectiveModel: rollout?.model ?? null,
  effectiveEffort: rollout?.effort ?? null,
});

// The rollout of the call's thread, or the error a sessions tree that cannot be read throws.
function rolloutOf(codexHome: string, sessionId: string | null): codexStream.Rollout | null | Error {
  if (sessionId === null) return null;
  try {
    return codexStream.rollout(codexHome, sessionId);
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

// A call that ended: its thread is the one thread.started names, else the resumed one (ported, lib/adapters.mjs:73),
// and its rollout says what it ran with; a rollout that cannot be read fails a completed call, never a throw (request
// section 4), and any other ending keeps its own status and failure (Q2 A). No repository content reaches a call
// (Q18 A), so there is no repository configuration to digest.
function endedResult(
  { status, stream, failure, ended }: cliCall.CliCallEnded<codexStream.CodexStream> & { ended: exec.LaunchResult },
  call: RunCall,
  runs: Runs,
  lastMessage: string,
): RunResult {
  const sessionId = stream.threadId ?? call.resume;
  const read = rolloutOf(runs.codexHome, sessionId);
  const rollout = read instanceof Error ? null : read;
  const unread = read instanceof Error ? unknownFailure(`the rollout could not be read: ${read.message}`) : null;
  const discarded = status === 'completed' ? (unread ?? resumeFailure(call, rollout)) : null;
  const result = {
    status: discarded ? ('failed' as const) : status,
    sessionId,
    usage: usageOf(stream, call.previousUsage),
    exitCode: ended.code,
    exitSignal: ended.signal,
    cleanup: ended.cleanup,
    ...rolloutFacts(rollout),
    repositoryDigest: null,
  };
  const response = status === 'completed' && !discarded ? finalMessage(lastMessage) : null;
  return { response, result, failure: discarded ?? failure };
}

// When the call's rollout last recorded, which the stall clock reads while the stream is silent (#553 Q2 A).
const lastRecord = (runs: Runs, call: RunCall) => (lines: string[]) => {
  const read = rolloutOf(runs.codexHome, codexStream.read(lines).threadId ?? call.resume);
  return read instanceof Error ? null : (read?.lastRecordAt ?? null);
};

// One Attempt: a launch that could not be built or started is a typed failure, never a throw (request section 4).
export async function run(
  runner: Pick<exec.Exec, 'launch'>,
  runs: Runs,
  call: RunCall,
  hooks: runContext.HarnessHooks,
): Promise<RunResult> {
  const launched = await prepared(runs, call, hooks.signal).catch((err: unknown) =>
    err instanceof Error ? err : new Error(String(err)),
  );
  // A cancel during the listings ends the call killed, and starts no codex exec.
  if (hooks.signal.aborted) return unstarted(null, codexStream.read([]), call, 'killed');
  if (launched instanceof Error) return unstarted(unknownFailure(launched.message), codexStream.read([]), call);
  const called = await cliCall.run(runner, hooks, {
    launch: {
      command: 'codex',
      args: launched.argv,
      cwd: call.cwd,
      env: { ...launched.env, ...call.env },
      input: promptOf(call, launched),
      stallMs: call.timeouts.stallMs ?? DEFAULT_TIMEOUTS.stallMs,
      wallMs: call.timeouts.wallMs ?? DEFAULT_TIMEOUTS.wallMs,
    },
    read: codexStream.read,
    lastActivity: lastRecord(runs, call),
  });
  const { ended } = called;
  if (ended === null) return unstarted(called.failure, called.stream, call);
  return endedResult({ ...called, ended }, call, runs, launched.lastMessage);
}
