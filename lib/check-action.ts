// The check Action (R1, R4): its Check kind checks, on the tree it read when the kind reads one, and its result is the
// Check signal { id, kind, state, tree }, with the output and reason the recovery Brief and Terminal Reason read.
import * as agentCall from './agent-call.ts';
import * as attempt from './attempt.ts';
import * as changeClass from './change-class.ts';
import * as checks from './checks.ts';
import * as cleanupHold from './cleanup-hold.ts';
import * as commandCleanup from './command-cleanup.ts';
import * as integrity from './integrity.ts';
import * as itemsKept from './items-kept.ts';
import type * as marker from './marker.ts';
import type * as procedures from './procedures.ts';
import type * as record from './record.ts';
import * as referencePaths from './reference-paths.ts';
import * as remoteEffects from './remote-effects.ts';
import type { RunContext } from './run-context.ts';
import type * as visit from './visit.ts';
import * as visitScope from './visit-scope.ts';

// What a Check kind's run found: whether it passed and, on a failure, whether a recovery pass can fix it (and, for a
// kind with several such failures, which: `failure`), with its reason and output; `ran` when it ran a command.
interface Checked {
  passed: boolean;
  ran: boolean;
  recoverable?: boolean;
  failure?: string | null;
  reason?: string;
  output?: string;
  evidence?: visit.ActionOutputValue['evidence'];
  outputs?: visit.ActionOutputValue;
  tree?: string | null;
  // What its command left, or NO_COMMAND's report for a kind that could run one and did not.
  cleanup?: commandCleanup.CallCleanup;
}
// One run of a Check kind: the Action as the Visit runs it, and the tree it checks, if it reads one.
interface Checking extends visitScope.Running {
  tree: string | null;
}
// A Check kind (procedures.CHECK_KEYS; R4, U13, T4c). A `tree` kind reads the worktree, so its result holds only on the
// tree it checked (R1b); the others read the agent's response.
interface CheckKind {
  tree: boolean;
  run(runContext: RunContext, checking: Checking): Promise<Checked>;
}

const commandLine = (runContext: RunContext, action: procedures.Action) =>
  runContext.record.configurationSnapshot!.commands[action.command as string] as string;

// A Declared Command's exit. With `reuse: tree`, a pass this repository recorded for the same tree and command line
// stands in for the run, and its output says which run (L8, L13); a failure is never reused.
async function commandCheck(runContext: RunContext, { action, tree }: Checking): Promise<Checked> {
  const line = commandLine(runContext, action);
  const reused =
    action.reuse === 'tree' ? runContext.database.reusablePass(runContext.record.commonDir, tree!, line) : null;
  if (reused) {
    const output = `Reused the passing run of ${reused.marker} on this tree.\n${reused.output}`;
    return {
      passed: true,
      ran: false,
      output,
      evidence: { command: line, output },
      cleanup: commandCleanup.NO_COMMAND,
    };
  }
  const run = await checks.greenCheck(line, runContext.record.worktree, { runShell: runContext.exec.runShell });
  const evidence = checks.checkEvidence(line, run);
  // A non-zero exit is recoverable; a timeout or a command that could not start is not (T4c).
  return {
    passed: run.passed,
    ran: true,
    recoverable: !run.timedOut && run.code !== null && run.code !== 127,
    output: evidence.output,
    evidence,
    cleanup: run.cleanup,
  };
}

// The named tests fail before implementation. A test file under testPaths must have changed since the Visit's
// baseline, added, modified, deleted or renamed, untracked included; if none did, the command is not run (U2, K7, V8).
async function testsFailCheck(runContext: RunContext, { actionIdentity, action, state }: Checking): Promise<Checked> {
  const { record: executionRecord, git } = runContext;
  const { testPaths } = executionRecord.configurationSnapshot!;
  const since = state.firstAttemptBaseline?.head ?? (await git.headSha(executionRecord.worktree));
  const tracked = (await git.changedSince(executionRecord.worktree, since)).filter(checks.testPathMatcher(testPaths));
  // An untracked test, ignored ones included, counts only if it differs from the baseline's: build output left under a
  // test glob before the Visit is not a test written in it.
  const before = state.firstAttemptBaseline?.tests ?? {};
  const now = await integrity.untrackedFiles(executionRecord.worktree, checks.testPathSet(testPaths), git);
  const untracked = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(
    (path) => !integrity.sameFile(before[path], now[path]),
  );
  if (!tracked.length && !untracked.length) {
    return {
      passed: false,
      ran: false,
      recoverable: true,
      failure: 'unchanged',
      reason: "No file under testPaths changed since the Visit's baseline, so no test was written.",
      cleanup: commandCleanup.NO_COMMAND,
    };
  }
  const line = commandLine(runContext, action);
  const run = await checks.greenCheck(line, executionRecord.worktree, { runShell: runContext.exec.runShell });
  const named = referencePaths.read(visitScope.scopeOf(executionRecord, actionIdentity, state), action.testNames);
  const red = checks.redCheck(run, (named as string[] | undefined) ?? []);
  // A pass found by the test's name alone, with no per-test statuses, says so for the reviewer (J8).
  const evidence = {
    ...checks.checkEvidence(line, run),
    ...(red.ok && red.foundByNameOnly && { foundByNameOnly: true }),
  };
  // Named tests that passed, or that the output does not name, are recoverable (T4c, N5); a timeout or a runner that
  // could not start is not.
  return {
    passed: red.ok,
    ran: true,
    recoverable: !!red.failure,
    failure: red.failure ?? null,
    reason: red.reason,
    output: evidence.output,
    evidence,
    cleanup: run.cleanup,
  };
}

// What this Vertex's earlier Visits in this Execution put out, each Action's last pass (visitScope.recordOutput).
const earlierOutputs = (runContext: RunContext, { vertex, visit: current }: marker.ActionIdentity) =>
  runContext.record.outputs.filter((output) => output.vertex === vertex && output.visit !== current);

const itemsAt = (scope: unknown, path: unknown) =>
  (referencePaths.read(scope, path) as Record<string, unknown>[] | undefined) ?? [];

// What a `repeat` Check compares with: the hashes it recorded, and the items its `list` read in each earlier response,
// which the path names as `response` or by its Action's id. No earlier inputs are kept, so the validator refuses to
// match single items of one (#334).
function earlierLists(runContext: RunContext, { actionIdentity, action }: visitScope.Running): checks.EarlierLists {
  const outputs = earlierOutputs(runContext, actionIdentity);
  return {
    hashes: outputs.flatMap(({ action: id, value }) =>
      id === actionIdentity.action && value.findingsHash !== undefined ? [value.findingsHash] : [],
    ),
    items: outputs.flatMap(({ action: id, value }) =>
      value.response === undefined ? [] : itemsAt({ response: value.response, [id]: value }, action.list),
    ),
  };
}

// The class of what the worktree changed since the commit `since` reads, uncommitted and untracked files included, or
// since the branch left origin's base when it reads none (#785).
async function changeClassCheck(runContext: RunContext, checking: Checking): Promise<Checked> {
  const { actionIdentity, action, state } = checking;
  const scope = visitScope.scopeOf(runContext.record, actionIdentity, state);
  const since = referencePaths.read(scope, action.since) as string | undefined;
  if (since) return classSince(runContext, action, since);
  const base = await remoteEffects.latestBase(runContext, runContext.base!);
  // The fetch leaves the worktree idle, so what reads it after marks it busy again.
  return attempt.whileBusy(runContext, async () => {
    const left = await runContext.git.mergeBase(runContext.record.worktree, base);
    return classSince(runContext, action, left ?? base);
  });
}

// The class of what changed since `from`. When the branch no longer holds it, what changed since cannot be told, so no
// class is safe and the Check fails for good.
async function classSince(runContext: RunContext, action: procedures.Action, from: string): Promise<Checked> {
  const { git } = runContext;
  const { worktree } = runContext.record;
  if ((await git.mergeBase(worktree, from)) !== from) {
    const reason = `${from} is no longer in the branch's history, so what changed since it cannot be told.`;
    return { passed: false, ran: false, reason };
  }
  const paths = [...(await git.changedSince(worktree, from)), ...(await git.untrackedPaths(worktree))];
  const command = `git diff --name-only --no-renames ${from} && git ls-files --others --exclude-standard`;
  const evidence = {
    ...checks.checkEvidence(command, { output: paths.join('\n') }),
    class: changeClass.classOf(action as unknown as changeClass.ChangeClass, paths),
    commit: from,
  };
  return { passed: true, ran: false, evidence };
}

const CHECK_KINDS: Record<procedures.CheckKind, CheckKind> = {
  command: { tree: true, run: commandCheck },
  'tests-fail': { tree: true, run: testsFailCheck },
  // Conditions on the agent's response, `allOf` passing when each holds (R4a, P5d). The agent can answer again, so
  // every failure is recoverable (#644 Q1 A).
  response: {
    tree: false,
    async run(_runContext, { action, state }) {
      const marked = state.markedIds?.get(action.id);
      const { passed, reasons } = checks.responseCheck(state.response, action as checks.ResponseCondition, marked);
      return { passed, ran: false, recoverable: true, reason: reasons.join('\n') || undefined };
    },
  },
  // Fails when the list, or by `match` any or all of its items, repeats what an earlier Visit of this Vertex listed in
  // this Execution (R4c, #334); its hash is an output.
  repeat: {
    tree: false,
    run(runContext, checking) {
      const { actionIdentity, action, state } = checking;
      const { passed, findingsHash } = checks.repeatCheck(
        action as unknown as checks.RepeatCondition,
        itemsAt(visitScope.scopeOf(runContext.record, actionIdentity, state), action.list),
        earlierLists(runContext, checking),
      );
      return Promise.resolve({ passed, ran: false, outputs: { findingsHash } });
    },
  },
  // Each item an accepted response of an earlier Visit of this Vertex listed in this Execution is in the response as it
  // was, or settled there with why (#722). The agent can answer again, so every failure is recoverable.
  'items-kept': {
    tree: false,
    run(runContext, { actionIdentity, action, state }) {
      const earlier = earlierOutputs(runContext, actionIdentity).flatMap(({ value }) =>
        value.response === undefined ? [] : [value.response],
      );
      const misses = itemsKept.misses(action as unknown as itemsKept.ItemsKept, state.response, earlier);
      return Promise.resolve({
        passed: !misses.length,
        ran: false,
        recoverable: true,
        reason: misses.join('\n') || undefined,
      });
    },
  },
  'change-class': { tree: true, run: changeClassCheck },
};

// A recovery pass is about to replace the Visit's response, and the next one may rewrite the fields that marked an
// item, so each `response` Check's marked ids are held with the Visit for its next runs (#813).
export function holdMarks(state: visitScope.RunningVisit) {
  for (const action of state.procedure.actions) {
    if (action.do !== 'check' || action.kind !== 'response') continue;
    const marked = checks.markedIds(state.response, action as checks.ResponseCondition);
    if (!marked.length) continue;
    state.markedIds ??= new Map();
    state.markedIds.set(action.id, [...new Set([...(state.markedIds.get(action.id) ?? []), ...marked])]);
  }
}

// Runs the Check on the tree it reads. A Check must leave the tree it checked as it found it (T1b).
async function runCheck(runContext: RunContext, running: visitScope.Running): Promise<Checked> {
  const { record: executionRecord, git, locks } = runContext;
  const { action } = running;
  const kind = CHECK_KINDS[action.kind!];
  const tree = kind.tree ? (await integrity.snapshot(executionRecord.worktree, git, locks)).tree : null;
  if (kind.tree && !running.state.call)
    running.state.firstAttemptBaseline ??= await agentCall.checkBaseline(runContext);
  const checked = { ...(await kind.run(runContext, { ...running, tree })), tree };
  if (checked.cleanup?.confirmed === false) {
    running.state.unconfirmedCleanup = checked.cleanup as commandCleanup.CleanupReport;
    return checked;
  }
  if (checked.ran && tree && (await integrity.snapshot(executionRecord.worktree, git, locks)).tree !== tree) {
    Object.assign(checked, {
      passed: false,
      recoverable: false,
      failure: null,
      reason: `The ${action.kind} Check ${action.id} changed the worktree, so its result does not count.`,
    });
  }
  return checked;
}

// What a Check's run leaves as outputs: evidence only when it passed (N9), and when it failed the text a later Vertex
// may diagnose it from, its command's output or its reason (#782, ADR 0046). Each pass drops the other's, so nothing
// reads a result the last one contradicts.
function outputsOf(checked: Checked): attempt.Outputs {
  const output = checked.output || (checked.reason ?? checked.output);
  const outputs = {
    ...(checked.passed && checked.evidence && { evidence: checked.evidence }),
    ...(!checked.passed && output !== undefined && { output }),
    ...checked.outputs,
    ...(checked.cleanup && { cleanup: checked.cleanup }),
  };
  return { ...(Object.keys(outputs).length && { outputs }), dropped: [checked.passed ? 'output' : 'evidence'] };
}

// The Check signal and what the recovery Brief and the Terminal Reason read of its run. `recoverable: false` on the
// Check opts out of its kind's recoverable failures (T4c).
function keepResult(runContext: RunContext, { actionIdentity, action, state }: visitScope.Running, checked: Checked) {
  const executionRecord = runContext.record;
  const signal: visit.CheckSignal = {
    id: action.id,
    kind: action.kind!,
    state: checked.passed ? 'passed' : 'failed',
    tree: checked.tree ?? null,
  };
  // A pass whose command may still be writing is not a pass of the tree it read.
  if (action.reuse === 'tree' && checked.ran && checked.cleanup?.confirmed !== false) {
    runContext.database.saveCheckResult(executionRecord.commonDir, {
      tree: signal.tree!,
      command: checked.evidence!.command,
      state: signal.state,
      marker: runContext.markerOf(actionIdentity),
      output: checked.output!,
    });
  }
  state.checks.set(action.id, signal);
  state.runs.set(action.id, {
    output: checked.output ?? null,
    reason: checked.reason ?? null,
    failure: checked.failure ?? null,
    recoverable: !checked.passed && !!checked.recoverable && action.recoverable !== false,
  });
  return signal;
}

// A failure's output is diagnosis, not Evidence (N9): it travels with the signal on the Event, to the Terminal comment
// and into the outputs under its own name. Only a worktree Check starts processes in the worktree, so only it is busy
// (request 3.6).
export function check(runContext: RunContext, running: visitScope.Running): Promise<visitScope.ActionResolution> {
  const { actionIdentity, action, state } = running;
  const { harnessResult: result, claim, signal: callSignal } = state.call ?? visitScope.IMPLICIT_OK;
  return attempt.run(runContext, {
    actionIdentity,
    busy: CHECK_KINDS[action.kind!].tree,
    settle: running.settle,
    work: () => runCheck(runContext, running),
    outputs: outputsOf,
    finish: (checked) => {
      const signal = keepResult(runContext, running, checked);
      const output = signal.state === 'failed' ? checked.output : undefined;
      const resolution = visitScope.settle(runContext.record, actionIdentity, state, {
        result: callSignal,
        claim,
        checks: visitScope.resolverChecks([], [signal]),
        retries: {},
        cleanup: checked.cleanup,
      });
      return {
        resolution: { reason: checked.reason ?? null, signal, output: output ?? null, ...resolution },
        fields: {
          check: action.id,
          cleanup: checked.cleanup,
          signals: {
            harnessResult: { status: result.status },
            claim,
            checks: [{ ...signal, ...(output && { output }) }],
            integrity: [],
          },
        },
      };
    },
  });
}

// A Check held for cleanup, its processes now confirmed gone (J4, L15). Its result stands on the tree it read; a
// changed one, which the Assertions allowed, leaves no result, so the Visit re-runs its Checks from the first (T1) and
// nothing reads a pass of an older tree.
export async function completeHeld(
  runContext: RunContext,
  running: visitScope.Running,
): Promise<visitScope.ActionResolution | 'rerun-checks'> {
  const { record: executionRecord, git, locks } = runContext;
  const { actionIdentity, action, state } = running;
  const baseline = state.call?.baseline ?? state.firstAttemptBaseline!;
  const completed = await attempt.runHeld(runContext, {
    actionIdentity,
    settle: running.settle,
    work: async () => {
      await agentCall.validateHeld(runContext, running, { baseline, response: state.response });
      const held = visitScope.outputOf(executionRecord, actionIdentity)?.value.cleanup as commandCleanup.CleanupReport;
      const { tree } = await integrity.snapshot(executionRecord.worktree, git, locks);
      return { tree, confirmed: cleanupHold.confirmedReport(held) };
    },
    outputs: ({ confirmed }) => ({ outputs: { cleanup: confirmed } }),
    finish: ({ tree, confirmed }) => {
      const signal = visitScope.checkSignal(state, action.id);
      if (tree !== signal.tree) return { resolution: null };
      const { harnessResult: result, claim, signal: callSignal } = state.call ?? visitScope.IMPLICIT_OK;
      const resolution = visitScope.settle(executionRecord, actionIdentity, state, {
        result: callSignal,
        claim,
        checks: visitScope.resolverChecks([], [signal]),
        retries: {},
      });
      const { output, reason } = visitScope.checkRun(state, action.id);
      return {
        resolution: { reason, signal, output: signal.state === 'failed' ? output : null, ...resolution },
        fields: {
          check: action.id,
          cleanup: confirmed,
          signals: { harnessResult: { status: result.status }, claim, checks: [signal], integrity: [] },
        },
      };
    },
  });
  return completed ?? 'rerun-checks';
}
