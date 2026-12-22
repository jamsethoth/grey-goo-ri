// Every kind of review a shipped Flow's `reviewer` Vertex may route: each combination of the review fields the
// `review` Procedure's `passed` table reads, with each state its three repeat Checks may be in for that review, and
// the Outcome the reviewer's Visit then takes.
import * as repositoryFlow from './repository-flow-run.ts';

export interface ReviewCase {
  response: ReturnType<typeof repositoryFlow.reviewResponse> & {
    definitionOfDoneMet: boolean;
    redGreenEvidenceOk: boolean;
    needsTest: boolean;
    findings: { severity: string }[];
    forOwner: unknown[];
  };
  // The ids of the repeat Checks that failed.
  failed: string[];
}

const FINDING_SETS = [[], ['minor'], ['major'], ['minor', 'blocker']];
// The repeat Checks that may fail together (#334): the whole list repeats, every Finding is an earlier one, or a
// blocker or major is of an earlier one's class.
const FAILED_SETS = repositoryFlow
  .product<string[]>([
    [[], ['repeat']],
    [[], ['class-repeat']],
    [[], ['new-findings']],
  ])
  .map((ids) => ids.flat());

// Whether a review with Findings of `severities` can fail the Checks `failed` names. With no Finding, none is an
// earlier one; a class comes back only in a blocker or major; and a list that repeats whole holds only earlier ones.
function possible(severities: string[], failed: string[]) {
  if (failed.includes('new-findings') && !severities.length) return false;
  if (failed.includes('class-repeat') && severities.every((severity) => severity === 'minor')) return false;
  return !failed.includes('repeat') || !severities.length || failed.includes('new-findings');
}

export function reviewCases(): ReviewCase[] {
  const flags = [true, false];
  return repositoryFlow
    .product<unknown>([['ok', 'changes'], flags, flags, FINDING_SETS, flags, flags, FAILED_SETS])
    .filter(([, , , severities, , , failed]) => possible(severities as string[], failed as string[]))
    .map(([claim, definitionOfDoneMet, redGreenEvidenceOk, severities, owned, needsTest, failed]) => ({
      response: {
        ...repositoryFlow.reviewResponse(claim as string, {
          findings: (severities as string[]).map((severity) => ({
            ...repositoryFlow.minor(`${severity} issue`),
            severity,
          })),
          items: owned ? [repositoryFlow.forOwner('question', 'which bound?')] : [],
        }),
        definitionOfDoneMet,
        redGreenEvidenceOk,
        needsTest,
      } as ReviewCase['response'],
      failed: failed as string[],
    }));
}

// The Outcome of such a review. It passes with no blocker or major, whatever it holds for the owner (#613 Q5 A), when
// it claims ok or reports only minors an earlier review gave (#334); else a repeated list comes before a class that
// came back, and that before a missing test.
export function expectedOutcome({ response, failed }: ReviewCase) {
  const reviewPass =
    response.definitionOfDoneMet &&
    response.redGreenEvidenceOk &&
    response.findings.every(({ severity }) => severity === 'minor');
  if (reviewPass && (response.claim === 'ok' || failed.includes('new-findings'))) return 'ok';
  if (failed.includes('repeat')) return 'repeat';
  if (failed.includes('class-repeat')) return 'class-repeat';
  return response.needsTest ? 'retest' : 'changes';
}
