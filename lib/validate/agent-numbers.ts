// An Agent's objects of whole numbers, its timeouts and resolutionPolicy, for lib/validate/agents.ts alone.

import * as outcome from '../outcome.ts';
import * as referencePaths from '../reference-paths.ts';
import * as report from './report.ts';

type Value = Record<string, unknown>;

// An object of whole numbers by name, each optional and its default held elsewhere: an Agent's clocks, each a
// positive integer of ms whose defaults the Harness holds (#395), and its retry budgets, each 0 or more, whose
// defaults are the shipped Resolution Policy's (#435, Q1 A and Q2 A).
function checkNumbers<Key extends string>(
  problems: report.Report,
  agentLocation: string,
  agent: Value,
  shape: { name: string; keys: readonly Key[]; least: 0 | 1; must: string },
) {
  const location = `${agentLocation}.${shape.name}`;
  const numbers = agent[shape.name];
  if (numbers == null) return numbers;
  if (!referencePaths.isRecord(numbers))
    return report.error(
      problems,
      location,
      'not-an-object',
      `${shape.name} must be an object of ${shape.keys.join(', ')}`,
    );
  const before = problems.errors.length;
  report.unknownKeys(problems, numbers, shape.keys, location);
  const typed: Partial<Record<Key, number>> = {};
  const code = shape.least ? 'not-a-positive-integer' : 'not-a-non-negative-integer';
  for (const key of shape.keys) {
    const value = numbers[key];
    if (Number.isInteger(value) && (value as number) >= shape.least) typed[key] = value as number;
    else if (value != null) report.error(problems, `${location}.${key}`, code, `${key} must be ${shape.must}`);
  }
  return report.reportedSince(problems, before) ?? typed;
}
const TIMEOUTS = { name: 'timeouts', keys: ['stallMs', 'wallMs'], least: 1, must: 'a positive integer of ms' } as const;
export type Timeouts = { stallMs?: number; wallMs?: number };
const RESOLUTION_POLICY = {
  name: 'resolutionPolicy',
  keys: Object.keys(outcome.DEFAULT_RESOLUTION_POLICY) as outcome.RetryKind[],
  least: 0,
  must: 'a whole number 0 or more',
} as const;

export const timeouts = (problems: report.Report, location: string, agent: Value) =>
  checkNumbers(problems, location, agent, TIMEOUTS);
export const resolutionPolicy = (problems: report.Report, location: string, agent: Value) =>
  checkNumbers(problems, location, agent, RESOLUTION_POLICY);
