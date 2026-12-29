// Every kind of QA response this repository's `qa` Vertex may route, each after a kind of passing review, and the
// inputs the Vertex would read after that review.
import * as referencePaths from '../../lib/reference-paths.ts';
import * as repositoryFlow from './repository-flow-run.ts';

type Response = { findings: { severity: string }[]; forOwner: unknown[]; choices: unknown[] };
export interface QaCase {
  response: Omit<ReturnType<typeof repositoryFlow.qaResponse>, keyof Response> & Response;
  review: ReturnType<typeof repositoryFlow.reviewResponse> & Response;
  repeatPassed: boolean;
}

const FINDING_SETS = [[], ['minor'], ['major'], ['minor', 'blocker']];
const findingsOf = (severities: string[]) =>
  severities.map((severity) => ({ ...repositoryFlow.minor(`${severity} issue`), severity }));
const itemsOf = (owned: boolean) => (owned ? [repositoryFlow.forOwner('question', 'which bound?')] : []);
const choicesOf = (chose: boolean) => (chose ? [repositoryFlow.choice('chose a plain function')] : []);

// Claim, findings, questions, choices and an unverified row, with the repeat Check passing or failing, after a passing
// review with or without a minor, a question and a choice, each of which goes to the owner (#824 Q1 A).
export function qaCases(): QaCase[] {
  const flags = [true, false];
  return repositoryFlow
    .product<unknown>([['ok', 'changes'], FINDING_SETS, flags, flags, flags, flags, flags, flags, flags])
    .map(([claim, severities, owned, chose, unverified, repeatPassed, reviewMinor, reviewOwned, reviewChose]) => ({
      response: repositoryFlow.qaResponse(claim as string, {
        checks: [repositoryFlow.qaCheck('a probe', unverified ? 'unverified' : 'pass')],
        findings: findingsOf(severities as string[]),
        items: itemsOf(owned as boolean),
        choices: choicesOf(chose as boolean),
      }) as QaCase['response'],
      review: repositoryFlow.reviewResponse('ok', {
        findings: findingsOf(reviewMinor ? ['minor'] : []),
        items: itemsOf(reviewOwned as boolean),
        choices: choicesOf(reviewChose as boolean),
      }) as QaCase['review'],
      repeatPassed: repeatPassed as boolean,
    }));
}

// The `qa` Vertex's inputs at its first Visit, by the names gg.json gives them: what each reads of `review`, and null
// for any other source.
export function inputsAfter(review: object): Record<string, unknown> {
  const declared = repositoryFlow.source().flows.default!.ticket.vertices.qa?.inputs ?? {};
  const outputs = { reviewer: { review: { response: review } } };
  return Object.fromEntries(
    Object.entries(declared).map(([name, { from }]) => [
      name,
      [from].flat().reduce<unknown>((value, path) => value ?? referencePaths.read(outputs, path), undefined) ?? null,
    ]),
  );
}
