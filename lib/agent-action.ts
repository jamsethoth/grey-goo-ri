// The agent Action: its Attempts, each with its Brief and Session, a call to the pinned Agent's Harness (agent-call),
// and the result the Transition Table makes of its Signals.
import * as agentCall from './agent-call.ts';
import * as agentEventFields from './agent-event-fields.ts';
import * as agentHandoff from './agent-handoff.ts';
import * as agentSession from './agent-session.ts';
import * as attempt from './attempt.ts';
import * as bounds from './bounds.ts';
import * as briefs from './briefs.ts';
import * as cleanupHold from './cleanup-hold.ts';
import type * as commandCleanup from './command-cleanup.ts';
import * as config from './config.ts';
import * as fallback from './fallback.ts';
import type * as integrity from './integrity.ts';
import * as marker from './marker.ts';
import * as paths from './paths.ts';
import * as outcome from './outcome.ts';
import * as record from './record.ts';
import * as referencePaths from './reference-paths.ts';
import * as remoteEffects from './remote-effects.ts';
import * as render from './render.ts';
import * as rescue from './rescue.ts';
import * as resumeNote from './resume-note.ts';
import * as scratch from './scratch.ts';
import type { Harness, HarnessResult, RunContext } from './run-context.ts';
import * as terminal from './terminal.ts';
import * as ticketComments from './ticket-comments.ts';
import type * as visit from './visit.ts';
import * as visitScope from './visit-scope.ts';
import * as writeAhead from './write-ahead.ts';

type ActionResolution = visitScope.ActionResolution;
type Agent = NonNullable<visit.ConfigurationSnapshot['agent']>;
type Persona = NonNullable<visit.ConfigurationSnapshot['persona']>;
type Attempt = agentCall.Attempt & { lostLine: string | null; handoff?: agentHandoff.Handoff | null };

// Attempt retries (parse, timeout, transient) stay inside the Action: each is a new attempt of the same (action,
// recovery). A resumed Action continues at the Attempt its cursor names, after the saved result of the one before.
// The walk before each Attempt picks its Agent, whose Harness runs its whole call (ADR 0037 point 3); a change of
// Agent starts clean, with no nudge or hand-off note for a Session it does not resume (#611 Q5 A).
export async function agent(runContext: RunContext, running: visitScope.Running): Promise<ActionResolution> {
  const { actionIdentity } = running;
  const first = runContext.record.cursor.attempt;
  let resume = null;
  let lostLine = null;
  let nudge = null;
  let handoff = null;
  for (let attempt = first; ; attempt++) {
    const saved = savedCall(runContext, { ...actionIdentity, attempt });
    const runningAgent = saved ? null : fallback.running(runContext, { ...actionIdentity, attempt });
    if (runningAgent && attempt === 1)
      ({ resume, lostLine } = agentSession.firstResume(runContext, running, runningAgent));
    if (attempt > 1) {
      const stopped = terminal.runStopped(runContext);
      if (stopped) return stopped;
      await runContext.enter({ ...actionIdentity, attempt });
      const over = bounds.capped(runContext);
      if (over) return over;
      if (runningAgent)
        ({ resume, lostLine, nudge, handoff } = agentSession.takenOver(runContext, {
          actionIdentity,
          attempt,
          resume,
          runningAgent,
        }));
    }
    if (runningAgent?.changed) await rescue.startClean(runContext, runningAgent);
    const resolution =
      saved ??
      (await callAttempt(runContext, {
        ...running,
        actionIdentity: { ...actionIdentity, attempt },
        resume,
        lostLine,
        nudge,
        handoff,
        runningAgent: runningAgent!,
      }));
    if (resolution.direction !== 'retry') return resolution;
    if (resolution.retryAfterMs) await runContext.clock.sleep(resolution.retryAfterMs);
  }
}

// A complete Attempt's saved result, which no walk precedes: it reads nothing of the Visit's Agents. Null for one
// that is not complete; a complete one is never called again, so one that saved no Resolution fails.
function savedCall(runContext: RunContext, actionIdentity: marker.ActionIdentity): ActionResolution | null {
  if (!attempt.complete(runContext, actionIdentity)) return null;
  const evidence = writeAhead.findEntry(runContext.record, runContext.markerOf(actionIdentity), 'evidence')?.evidence;
  if (evidence?.usageDelta !== undefined) return evidence;
  throw new Error(`the completed call ${actionIdentity.action} saved no Resolution`);
}

// A recovery Brief's sections: each Check that failed in the pass before, with its output and how it failed (T4b). A
// Check with no recoverBrief gets gg's own section.
const sectionsOf = (runContext: RunContext, state: visitScope.RunningVisit): briefs.BriefSection[] =>
  state.procedure.actions
    .filter((action) => action.do === 'check' && state.checks.get(action.id)?.state === 'failed')
    .map((action) => ({
      text: action.recoverBrief
        ? config.namedFile(runContext.record.configurationSnapshot!.files, action.recoverBrief)
        : render.engineTemplate('recover-section.md'),
      id: action.id,
      kind: action.kind,
      command: runContext.record.configurationSnapshot!.commands[action.command as string],
      ...state.runs.get(action.id),
    }));
// A recovery pass gets the recovery Brief with a section for each Check that failed in the pass before it (T4b). A
// fresh Session, in any pass, knows nothing of the ticket: the Vertex's own Brief comes first, and no nudge is sent
// (#822, #828). A parse retry that resumes its Session gets gg's own nudge; the Attempt after a hand-off gets its Brief
// and gg's hand-off section (#430). Each Brief after a gg work resume also gets gg's section of why the Ticket stopped
// and the Resume Note (#675).
async function briefOf(runContext: RunContext, briefed: Attempt, commands: Record<string, unknown>): Promise<string> {
  const { record: executionRecord, ticket, base, git } = runContext;
  const { actionIdentity, action, state, resume, handoff } = briefed;
  const recoveryPass = actionIdentity.recovery > 0;
  const nudge = resume ? briefed.nudge : null;
  const files = executionRecord.configurationSnapshot!.files;
  const scope = visitScope.scopeOf(executionRecord, actionIdentity, state);
  const context: briefs.BriefContext = {
    ...scope,
    ticket: ticket && { ...ticket, body: await ticketComments.underBody(ticket.body, executionRecord.history) },
    baseBranch: base,
    commands: commands as Record<string, string>,
    history: ticketComments.briefHistory(resumeNote.briefHistory(executionRecord.history)),
    reason: nudge,
    // The branch diff and every test file changed since the Execution's first test commit, including a fix's named
    // ones, read git only for a Brief that names them. The diff is against origin's base as it is now: gg never moves
    // the local one.
    diff: async () => {
      const latestBase = await remoteEffects.latestBase(runContext, base!);
      return attempt.whileBusy(runContext, () => git.branchDiff(executionRecord.worktree, latestBase));
    },
    // The diff since the commit the Action's `since` reads, or since the branch left it when it was rewritten (#785).
    // Empty when there is none, or git has deleted it, so the Brief shows only the whole diff.
    diffSince: async () => {
      const since = referencePaths.read(scope, action.since) as string | undefined;
      if (!since) return '';
      return attempt.whileBusy(runContext, async () => {
        const left = await git.mergeBase(executionRecord.worktree, since);
        return left === null ? '' : git.branchDiff(executionRecord.worktree, left);
      });
    },
    // A red Visit that needed no test committed none (N6), so no test file changed since.
    changedTestFiles: async () => {
      const first = executionRecord.testCommits.first;
      if (first == null) return [];
      const { changed } = await attempt.whileBusy(runContext, () =>
        runContext.testImmutability(executionRecord.worktree, first, executionRecord.configurationSnapshot!.testPaths),
      );
      return changed;
    },
  };
  const parts: string[] = [];
  if (nudge) parts.push(await briefs.brief(render.engineTemplate('nudge.md'), context));
  else if (!recoveryPass || !resume)
    parts.push(await briefs.brief(config.namedFile(files, action.brief as string), context));
  if (recoveryPass && !nudge) {
    const frame = config.namedFile(files, state.procedure.recover!.brief);
    parts.push(await briefs.recoveryBrief(frame, { ...context, sections: sectionsOf(runContext, state) }));
  }
  const text = parts.join('\n\n');
  const resumed = await resumeNote.withSection(text, executionRecord.history);
  return agentHandoff.withSection(resumed, handoff, runContext.harnessOf(briefed.runningAgent.agent)!);
}

// One Attempt not yet complete: runVisit routes every saved result but a retry's, which agent() reads (savedCall).
// The Brief is made before the Attempt starts; the call, with its response's validation, runs busy.
function callAttempt(runContext: RunContext, running: Attempt): Promise<ActionResolution> {
  const executionRecord = runContext.record;
  const { actionIdentity, runningAgent } = running;
  const harness = runContext.harnessOf(runningAgent.agent)!;
  return attempt.run(runContext, {
    actionIdentity,
    busy: true,
    settle: running.settle,
    prepare: async (actionMarker): Promise<Prepared> => {
      // Each call gets its own copy: a Harness that edits its call must not change the next one.
      const pinned = structuredClone(executionRecord.configurationSnapshot!);
      const brief = await briefOf(runContext, running, pinned.commands);
      const { agent: ran, persona } = structuredClone(runningAgent);
      const call = callOf(runContext, running, { pinned, brief, actionMarker, harness, agent: ran, persona });
      // Logged once the Brief is made, since the Ticket can end while gg makes it (#841 Q1 B).
      if (running.lostLine) runContext.log(running.lostLine);
      // The marker, Agent and Persona stay the Attempt's own: a Harness editing its call cannot change what is saved.
      return { call, own: { ...runningAgent, actionMarker } };
    },
    work: async ({ call }) => {
      const called = await agentCall.guardedCall(runContext, running, call, harness);
      return { ...called, claim: briefs.validateResponse(call.schema, called.response) };
    },
    outputs: ({ response, result, claim }) => ({
      outputs: { ...(claim.valid && { response }), cleanup: result.cleanup },
    }),
    finish: (called, { call, own }) => {
      const settled = settleAttempt(runContext, running, { call, own, called });
      agentSession.saveSession(
        executionRecord,
        { ...running, result: called.result, row: settled.resolution.row },
        own,
      );
      return settled;
    },
  });
}
type Prepared = { call: SentCall; own: Own };

// `access` is the Vertex's, which the validator resolved (H9): read-only unless its Agent allows more and its
// Procedure does not cap it. The Phase is the agent Action's id, and a recovery pass's call is the Phase recover. A
// resumed call carries its Session's saved total, so the Harness can log this call's share; a fresh one has none.
function callOf(
  runContext: RunContext,
  { actionIdentity, action, resume }: Attempt,
  { pinned, brief, actionMarker, harness, agent: agentPinned, persona }: CallParts,
) {
  const session = runContext.record.sessions[agentSession.sessionKey(actionIdentity)];
  const commands = agentHandoff.askable(session, pinned.commands as Record<string, string>, harness);
  const declared = JSON.parse(config.namedFile(pinned.files, action.schema));
  briefs.assertStrict(declared);
  const schema = agentHandoff.schemaOf(agentPinned, declared);
  return {
    marker: actionMarker,
    vertex: actionIdentity.vertex,
    visit: actionIdentity.visit,
    phase: actionIdentity.recovery ? 'recover' : action.id,
    attempt: actionIdentity.attempt,
    agent: agentPinned,
    persona,
    brief,
    schema,
    cwd: runContext.record.worktree,
    scratch: scratch.visitPath(runContext),
    resume,
    previousUsage: resume ? (session?.cumulativeUsage ?? null) : null,
    runDirectory: paths.runDirectory(runContext.record.commonDir, runContext.run),
    access: pinned.access,
    network: agentPinned.network,
    // A copy, as the Harness's answer is: the Harness keeps the tools it returns and may change them later.
    tools: structuredClone(harness.resolveTools(agentPinned, { commands, platform: process.platform })),
    timeouts: agentPinned.timeouts ?? {},
    env: {},
  };
}
type CallParts = {
  pinned: visit.ConfigurationSnapshot;
  brief: string;
  actionMarker: string;
  harness: Harness;
  agent: Agent;
  persona: Persona;
};
type SentCall = ReturnType<typeof callOf>;
type Own = fallback.RunningAgent & { actionMarker: string };

// The Transition Table reads a call's three Signals as one flat result. A retry spends its budget in the Attempt's
// completion, so a resume never spends it twice. A violation always stops (its row is first); runVisit rolls it back.
function settleAttempt(
  runContext: RunContext,
  { actionIdentity, action, state, handoff }: Attempt,
  { call, own, called }: { call: SentCall; own: Own; called: agentCall.Called & { claim: visit.ClaimSignal } },
): attempt.Done<ActionResolution> {
  const { response, result, failure, violations, baseline, claim } = called;
  state.call = {
    harnessResult: result,
    claim,
    response,
    baseline,
    signal: { status: result.status, response, failure },
  };
  state.response = response;
  const { done, resolution, integrityRows } = decideCall(
    runContext,
    { actionIdentity, state, runningAgent: own },
    violations,
  );
  return {
    resolution: done,
    fields: {
      ...agentEventFields.agentFields(own, call.tools),
      // A fresh Session after a hand-off descends from the handed-off one, a recovery pass's from its agent Action's.
      ...agentEventFields.harnessFields(result, handoff?.sessionId ?? (actionIdentity.recovery ? action.id : null)),
      ...agentEventFields.decisionFields(resolution, { result, claim, integrityRows }),
    },
    // The evidence keeps its own copy of the Resolution, apart from the one the Visit settles on, and the Agent that
    // ran.
    evidence: structuredClone({ ...done, usageDelta: result.usage.delta, ...fallback.calledAs(own) }),
  };
}

// The Transition Table's result for the Visit's saved call and these violations, with the retry it spends: the running
// Agent's own (#611 Q3 A). A quota failure puts its Harness in run.quota for the rest of the gg run, and a failure the
// walk catches gives the next Attempt to the Agent it ends at in place of its fixed row, spending nothing (ADR 0037).
function decideCall(
  runContext: RunContext,
  { actionIdentity, state, runningAgent }: Pick<Attempt, 'actionIdentity' | 'state' | 'runningAgent'>,
  violations: integrity.IntegrityViolation[],
) {
  const executionRecord = runContext.record;
  const { claim, signal, harnessResult } = state.call!;
  const integrityRows = [{ name: 'integrity', passed: violations.length === 0, violations }];
  const key = fallback.retryKey(marker.actionKeyOf(actionIdentity), runningAgent);
  const { resolutionPolicy } = runningAgent.agent;
  const resolution = visitScope.settle(executionRecord, actionIdentity, state, {
    result: signal,
    claim,
    checks: visitScope.resolverChecks(integrityRows, []),
    retries: executionRecord.retries[key] ?? {},
    policy: { ...outcome.DEFAULT_RESOLUTION_POLICY, ...(resolutionPolicy as Partial<outcome.ResolutionPolicy>) },
    cleanup: harnessResult.cleanup,
  });
  if (resolution.failureClass === 'quota') runContext.runFields.quota.add(runningAgent.agent.harness);
  if (fallback.pick(runContext, { agent: runningAgent.name, resolution }).caught)
    Object.assign(resolution, { direction: 'retry', retryKind: null, retryAfterMs: null });
  else if (resolution.retryKind)
    (executionRecord.retries[key] ??= {})[resolution.retryKind] =
      (executionRecord.retries[key][resolution.retryKind] ?? 0) + 1;
  const done = {
    ...resolution,
    sessionId: harnessResult.sessionId,
    reason: claim.reason ?? null,
    surfaces: violations.length ? [...new Set(violations.map((violation) => violation.surface))] : null,
    attempt: actionIdentity.attempt,
  };
  return { done, resolution, integrityRows };
}

// A call held for cleanup, its processes now confirmed gone (J4): its validation, then its response's and the
// resolver's rows, a retry spent once, in one write. The usage it spent stays on its first Event. A retry leaves the
// next Attempt to agent(): null sends it there, past this completed Attempt, whose evidence now says to retry.
export async function completeHeld(
  runContext: RunContext,
  { actionIdentity, action, state, settle }: visitScope.Running,
): Promise<ActionResolution | null> {
  const identity = { ...actionIdentity, attempt: runContext.record.cursor.attempt };
  const held = state.call!;
  const done = await attempt.runHeld(runContext, {
    actionIdentity: identity,
    actionMarker: runContext.markerOf(identity),
    settle,
    work: async () => {
      await agentCall.validateHeld(runContext, { actionIdentity: identity, action, state }, held);
      return cleanupHold.confirmedReport(held.harnessResult.cleanup as commandCleanup.CleanupReport);
    },
    outputs: (cleanup) => ({ outputs: { cleanup } }),
    finish: (cleanup) => {
      held.harnessResult.cleanup = cleanup;
      const runningAgent = heldAs(runContext, identity);
      const decided = decideCall(runContext, { actionIdentity: identity, state, runningAgent }, []);
      const session = runContext.record.sessions[agentSession.sessionKey(identity)]!;
      Object.assign(session, agentHandoff.kept(session, { row: decided.done.row, ...identity }, held.harnessResult));
      return {
        resolution: decided.done,
        fields: {
          cleanup,
          ...agentEventFields.decisionFields(decided.resolution, {
            result: held.harnessResult,
            claim: held.claim,
            integrityRows: decided.integrityRows,
          }),
        },
      };
    },
  });
  return done!.direction === 'retry' ? null : done;
}

// The Agent a held call ran as, which its evidence names: a walk now would read this Run's Run Fields, not the call's.
function heldAs(runContext: RunContext, identity: marker.ActionIdentity): fallback.RunningAgent {
  const own = fallback.own(runContext);
  const called = writeAhead.findEntry(runContext.record, runContext.markerOf(identity), 'evidence')?.evidence as
    writeAhead.CallEvidence | undefined;
  const name = called?.agent?.name;
  if (!called?.fallback || !name || name === own.name) return own;
  return {
    ...own,
    name,
    ...runContext.record.configurationSnapshot!.fallbacks![name]!,
    fallback: called.fallback as fallback.Taken,
  };
}
