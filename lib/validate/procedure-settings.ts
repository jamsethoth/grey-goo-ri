// A Procedure's settings, checked on their own for lib/validate/procedures.ts: tests, access, scratch and recover.

import type * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import type * as actionChecks from './actions.ts';
import * as report from './report.ts';

type Reported = report.Reported;

// The tests setting: frozen, write, or the path its named tests are read from. A named path that is not a string is
// references.ts's to report.
function checkTests(
  problems: report.Report,
  location: string,
  tests: unknown,
): procedures.Procedure['tests'] | Reported | undefined {
  if (tests === 'frozen' || tests === 'write') return tests;
  if (referencePaths.isRecord(tests) && Object.keys(tests).length === 1 && tests.named !== undefined)
    return typeof tests.named === 'string' ? { named: tests.named } : undefined;
  return report.error(
    problems,
    `${location}.tests`,
    'invalid-tests-setting',
    'tests must be frozen, write or { named: <reference path> }',
  );
}

function checkRecover(
  problems: report.Report,
  location: string,
  recover: unknown,
  declared: actionChecks.DeclaredSoFar,
) {
  if (recover === undefined) return null;
  if (
    !referencePaths.isRecord(recover) ||
    !report.isCount(recover.max) ||
    !report.isName(recover.brief) ||
    Object.keys(recover).length !== 2
  )
    return report.error(
      problems,
      `${location}.recover`,
      'malformed-recover',
      'recover is { max: <positive integer>, brief: <file> }',
    );
  if (!declared.agent)
    return report.error(
      problems,
      `${location}.recover`,
      'needs-agent-action',
      'recover resumes the agent Action, which this Procedure lacks',
    );
  return { max: recover.max, brief: recover.brief };
}

// A scratch directory is the agent's to write in, so only a Procedure with an agent Action takes one (ADR 0039).
function checkScratch(
  problems: report.Report,
  location: string,
  scratch: unknown,
  declared: actionChecks.DeclaredSoFar,
): true | Reported | undefined {
  if (scratch === undefined) return undefined;
  if (scratch !== true)
    return report.error(problems, `${location}.scratch`, 'invalid-procedure-scratch', 'scratch may only be true');
  if (!declared.agent)
    return report.error(
      problems,
      `${location}.scratch`,
      'needs-agent-action',
      'scratch gives the agent Action a copy to write in, which this Procedure lacks',
    );
  return true;
}

export function checkSettings(
  problems: report.Report,
  location: string,
  declaration: Record<string, unknown>,
  declared: actionChecks.DeclaredSoFar,
) {
  const tests = declaration.tests === undefined ? 'frozen' : declaration.tests;
  const typedTests = checkTests(problems, location, tests);
  let access: 'read-only' | null | Reported = null;
  if (declaration.access === 'read-only') access = 'read-only';
  else if (declaration.access !== undefined)
    access = report.error(problems, `${location}.access`, 'invalid-procedure-access', 'access may only be read-only');
  const recover = checkRecover(problems, location, declaration.recover, declared);
  // Present only when set, so a Procedure without it resolves as it did before scratch (ADR 0039).
  const scratch = checkScratch(problems, location, declaration.scratch, declared);
  return { tests, typed: { tests: typedTests, access, recover, ...(scratch !== undefined && { scratch }) } };
}
