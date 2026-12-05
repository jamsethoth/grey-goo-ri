// The agent Action Event's fields, for lib/agent-action.ts alone: the Agent the call ran as, what its Harness reported,
// and how the Transition Table decided.
import type * as integrity from './integrity.ts';
import type * as jsonValue from './json-value.ts';
import type { HarnessResult } from './run-context.ts';
import type * as visit from './visit.ts';

type Agent = NonNullable<visit.ConfigurationSnapshot['agent']>;
type Persona = NonNullable<visit.ConfigurationSnapshot['persona']>;
type IntegrityRow = { name: string; passed: boolean; violations: integrity.IntegrityViolation[] };

// The Agent the call ran as and the tools its Harness resolved.
export const agentFields = (
  { agent: pinned, persona }: { agent: Agent; persona: Persona },
  tools: jsonValue.JsonValue,
) => ({
  agent: true,
  harness: pinned.harness,
  model: pinned.model,
  effort: pinned.effort,
  personaHash: persona.hash,
  tools,
});

// What the Harness reported of the call's Session and process, and of its own run: null where it reported none.
export const harnessFields = (result: HarnessResult, sessionLineage: string | null) => ({
  agentCliVersion: result.agentCliVersion ?? null,
  effectiveModel: result.effectiveModel ?? null,
  effectiveEffort: result.effectiveEffort ?? null,
  repositoryDigest: result.repositoryDigest ?? null,
  sessionInit: result.sessionInit ?? null,
  sessionId: result.sessionId,
  sessionLineage,
  transcriptPath: result.transcriptPath,
  usage: result.usage,
  exitCode: result.exitCode ?? null,
  exitSignal: result.exitSignal ?? null,
  finalEventSubtype: result.finalEventSubtype ?? null,
  permissionDenials: result.permissionDenials ?? null,
  commandsRun: result.commandsRun ?? null,
  cleanup: result.cleanup,
});

// How the Transition Table decided, and the Signals it read: the Harness Result, the Claim and the Integrity Assertion.
export const decisionFields = (
  resolution: visit.TableResolution,
  { result, claim, integrityRows }: { result: HarnessResult; claim: visit.ClaimSignal; integrityRows: IntegrityRow[] },
) => ({
  failureClass: resolution.failureClass,
  outcome: resolution.outcome,
  direction: resolution.direction,
  rule: resolution.rule,
  signals: {
    harnessResult: { status: result.status, failureClass: resolution.failureClass },
    claim,
    checks: [],
    integrity: integrityRows,
  },
  integrityViolations: integrityRows[0].violations.length ? integrityRows[0].violations : null,
});
