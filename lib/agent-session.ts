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
// A Session cannot be resumed without its transcript.
const resumable = (session: record.SessionEntry) => !!(session.transcriptPath && existsSync(session.transcriptPath));

// A recovery pass resumes its agent Action's own Session, or without its transcript starts fresh with the Brief, as it
// does when another Agent ran that Session (#611 Q5 A).
export function firstResume(
  runContext: RunContext,
  { actionIdentity, action }: visitScope.Running,
  { agent: running, persona }: fallback.RunningAgent,
): string | null {
  const executionRecord = runContext.record;
  const parent = actionIdentity.recovery ? executionRecord.sessions[sessionKey(actionIdentity)] : null;
  if (parent && (parent.harness !== running.harness || parent.personaHash !== persona.hash)) return null;
  if (parent && !resumable(parent)) {
    runContext.log(
      `#${executionRecord.ticket} ${marker.actionKeyOf(actionIdentity)}: the ${action.id} transcript is missing, so ` +
        `recovery ${actionIdentity.recovery} starts a fresh Session`,
    );
    return null;
  }
  return parent?.sessionId ?? null;
}

// The saved result of the Attempt before. A record saved before Attempts were write-ahead has none: its Session resumes
// with the full Brief, or starts fresh without its transcript, and record.retries already holds its spent budget.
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
  if (!saved) return { sessionId: resume };
  return { sessionId: resumable(saved) ? saved.sessionId : null };
}

// What an Attempt after the first takes over from the one before: the Session it resumes where its Harness allows, a
// parse retry's nudge, and a hand-off's note in a fresh Session. A change of Agent takes over none (#611 Q5 A).
export function takenOver(
  runContext: RunContext,
  { actionIdentity, attempt: number, resume, runningAgent }: TakingOver,
): { resume: string | null; nudge: string | null; handoff: agentHandoff.Handoff | null } {
  if (runningAgent.changed) return { resume: null, nudge: null, handoff: null };
  const previous = previousAttempt(runContext, actionIdentity, number, resume);
  const handoff = agentHandoff.handoffOf(runContext.record, actionIdentity, previous);
  let resumed = resume;
  if (runContext.harnessOf(runningAgent.agent)!.capabilities.sessionResume?.supported)
    resumed = handoff ? null : (previous.sessionId ?? null);
  return {
    resume: resumed,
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
