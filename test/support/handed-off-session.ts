// A Claude Session an agent handed off past its contextBudget, kept on Ticket 8's Execution Record, for gg
// ask-session's cases (#430).
import type { TestContext } from 'node:test';
import { join } from 'node:path';
import * as claude from '../../lib/harnesses/claude.ts';
import * as contract from '../../lib/harnesses/contract.ts';
import * as record from '../../lib/record.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as tempDirectory from './temp-directory.ts';

export const HANDED_OFF = 'session-handed-off';
export const CURRENT = 'session-current';

// A State Database holding Ticket 8's Execution Record, whose green Action handed HANDED_OFF off to CURRENT.
export function handedOffRecord(t: TestContext) {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-ask-session-');
  const executionRecord = record.createExecutionRecord({
    commonDir,
    repository: 'o/r',
    ticket: 8,
    epic: 1,
    flow: { name: 'default', entry: 'implement' },
    configHash: 'abc123',
    run: 'run-1',
    worktree: join(commonDir, 'wt'),
    branch: 'ticket/8',
    base: 'main',
  });
  const cumulativeUsage = contract.emptyUsage(claude.capabilities);
  executionRecord.sessions['green/1/green'] = {
    sessionId: CURRENT,
    harness: 'claude',
    personaHash: 'a'.repeat(64),
    transcriptPath: null,
    cumulativeUsage,
    vertex: 'green',
    model: 'opus',
    effort: 'high',
    personaName: 'implementer.md',
    handedOff: [{ sessionId: HANDED_OFF, transcriptPath: null, cumulativeUsage, attempt: 1 }],
  };
  stateDatabase.save(executionRecord);
  return { commonDir, worktree: executionRecord.worktree };
}
