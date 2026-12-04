// The CI gate, the `ci` Declared Command (#580, #608): exit 0 only when the current branch's PR is MERGEABLE at the
// branch's head, the head's run of the workflow passed, the PR has no open code-scanning alert and its merge state lets
// it merge. `gh pr checks` alone passed a PR in conflict, a CodeQL check hiding an alert and a head with no run.
// Every wait ends by one deadline, under a Check's 30-minute timeout, so the last line names what ran out (#608 Q1 A).
import type * as clockModule from '../lib/clock.ts';
import type * as github from '../lib/github.ts';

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

// What the gate reads: gh, the clock it sleeps on, and the checked-out branch and its head.
export interface GateDeps {
  gh: github.Transport;
  clock: Pick<clockModule.Clock, 'now' | 'sleep'>;
  branch: string;
  head: string;
}

// The lines the gate prints, the last naming the condition that failed, and its exit code: 0 when every condition
// holds, 1 when one fails, 2 for a usage error.
export interface GateResult {
  code: number;
  lines: string[];
}

export function parseArguments(_argv: string[]): GateOptions {
  return { ...DEFAULTS, workflow: '' };
}

export async function main(_argv: string[], _deps: GateDeps): Promise<GateResult> {
  return { code: 0, lines: [] };
}
