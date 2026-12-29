// An agent Action's Session, for lib/agent-action.ts alone: its key, the Session each Attempt resumes with what it
// takes over from the Attempt before, and the Session each call saves, one per Action, which a change of Agent
// replaces (ADR 0038 point 4).
import { existsSync } from 'node:fs';
import type * as agentCall from './agent-call.ts';
import * as agentHandoff from './agent-handoff.ts';
import * as attempt from './attempt.ts';
import type * as fallback from './fallback.ts';
import * as marker from './marker.ts';
import * as record from './record.ts';
import type { HarnessResult, RunContext } from './run-context.ts';
import type * as visit from './visit.ts';
import type * as visitScope from './visit-scope.ts';
import * as writeAhead from './write-ahead.ts';

// An agent Action's Session, which its recovery passes and retries resume.
export const sessionKey = (actionIdentity: { vertex: string; visit: number; action: string }) =>
  `${actionIdentity.vertex}/${actionIdentity.visit}/${actionIdentity.action}`;

// The Session a call resumes: the one given while its transcript is there, else none, since a Session cannot be resumed
// without it (request 3.5). A transcript path the Harness did not report counts as missing (#828 Q1 A). `lostLine` says
// so for the run log, and is left to the caller to log, since gg may yet end the Ticket before the call (#841 Q1 B).
function sessionToResume(
  runContext: RunContext,
  actionIdentity: visitScope.Running['actionIdentity'],
  { sessionId, call }: { sessionId: string | null | undefined; call: string },
): Resuming {
  if (!sessionId) return NO_SESSION;
  const { ticket, sessions } = runContext.record;
  const transcriptPath = sessions[sessionKey(actionIdentity)]?.transcriptPath;
  if (transcriptPath && existsSync(transcriptPath)) return { resume: sessionId, lostLine: null };
  const lostLine =
    `#${ticket} ${marker.actionKeyOf(actionIdentity)}: the ${actionIdentity.action} transcript is missing, so ` +
    `${call} starts a fresh Session`;
  return { resume: null, lostLine };
}
type Resuming = { resume: string | null; lostLine: string | null };
const NO_SESSION: Resuming = { resume: null, lostLine: null };

// A recovery pass resumes its agent Action's own Session, or without its transcript starts fresh with the Brief, as it
// does when another Agent ran the pass before's last call (#611 Q5 A).
export function firstResume(
  runContext: RunContext,
  { actionIdentity }: visitScope.Running,
  runningAgent: fallback.RunningAgent,
): Resuming {
  if (!actionIdentity.recovery || runningAgent.changed) return NO_SESSION;
  const sessionId = runContext.record.sessions[sessionKey(actionIdentity)]?.sessionId;
  return sessionToResume(runContext, actionIdentity, { sessionId, call: `recovery ${actionIdentity.recovery}` });
}

// The saved result of the Attempt before. A record saved before Attempts were write-ahead has none: its Session resumes
// with the full Brief, and record.retries already holds its spent budget.
function previousAttempt(
  runContext: RunContext,
  actionIdentity: visitScope.Running['actionIdentity'],
  attemptNumber: number,
  resume: string | null,
): { sessionId?: string | null; row?: visit.Resolution['row']; reason?: string | null } {
  const executionRecord = runContext.record;
  const saved = executionRecord.sessions[sessionKey(actionIdentity)];
  const previousMarker = runContext.markerOf({ ...actionIdentity, attempt: attemptNumber - 1 });
  const evidence = writeAhead.findEntry(executionRecord, previousMarker, 'evidence')?.evidence;
  if (evidence?.usageDelta !== undefined) return evidence;
  // An Interrupted Attempt a version 5 recovery completed without evidence: its retry gets a fresh Session (ADR 0011).
  if (attempt.complete(runContext, { ...actionIdentity, attempt: attemptNumber - 1 })) return { sessionId: null };
  return { sessionId: saved ? saved.sessionId : resume };
}

// What an Attempt after the first takes over from the one before: the Session it resumes where its Harness allows
// and its transcript is there, a parse retry's nudge, and a hand-off's note in a fresh Session. A change of Agent takes
// over none (#611 Q5 A).
export function takenOver(
  runContext: RunContext,
  { actionIdentity, attempt: number, resume, runningAgent }: TakingOver,
): Resuming & { nudge: string | null; handoff: agentHandoff.Handoff | null } {
  if (runningAgent.changed) return { ...NO_SESSION, nudge: null, handoff: null };
  const previous = previousAttempt(runContext, actionIdentity, number, resume);
  const handoff = agentHandoff.handoffOf(runContext.record, actionIdentity, previous);
  let resuming: Resuming = { resume, lostLine: null };
  if (runContext.harnessOf(runningAgent.agent)!.capabilities.sessionResume?.supported)
    resuming = handoff
      ? NO_SESSION
      : sessionToResume(runContext, actionIdentity, { sessionId: previous.sessionId, call: `Attempt ${number}` });
  return {
    ...resuming,
    nudge: previous.row === 'parse-retry' ? (previous.reason ?? null) : null,
    handoff,
  };
}
type TakingOver = {
  actionIdentity: visitScope.Running['actionIdentity'];
  attempt: number;
  resume: string | null;
  runningAgent: fallback.RunningAgent;
};

// A fresh call's Session id is the one saved; a resumed call may report another, which never replaces it (request 3.2).
// Its total is saved either way, so the next resume's previous Usage is this call's.
export function saveSession(
  executionRecord: record.ExecutionRecord,
  { actionIdentity, resume, result, row }: Pick<agentCall.Attempt, 'actionIdentity' | 'resume'> & SessionResult,
  { agent: pinned, persona }: Pick<fallback.RunningAgent, 'agent' | 'persona'>,
) {
  const key = sessionKey(actionIdentity);
  const before = executionRecord.sessions[key];
  const stored = resume ? before?.sessionId : undefined;
  executionRecord.sessions[key] = {
    sessionId: stored ?? result.sessionId,
    harness: pinned.harness,
    personaHash: persona.hash,
    transcriptPath: result.transcriptPath,
    cumulativeUsage: record.sessionTotal(resume ? before?.cumulativeUsage : undefined, result.usage.cumulative),
    vertex: actionIdentity.vertex,
    model: pinned.model,
    effort: pinned.effort,
    personaName: persona.name,
    ...agentHandoff.kept(before, { row, attempt: actionIdentity.attempt! }, result),
  };
}
type SessionResult = { result: HarnessResult; row: visit.Resolution['row'] };
