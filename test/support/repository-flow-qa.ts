// Every kind of QA response this repository's `qa` Vertex may route, each after a kind of passing review, and the
// inputs the Vertex would read after that review.
import * as referencePaths from '../../lib/reference-paths.ts';
import * as repositoryFlow from './repository-flow-run.ts';

type Response = { findings: { severity: string }[]; forOwner: unknown[] };
export interface QaCase {
  response: Omit<ReturnType<typeof repositoryFlow.qaResponse>, keyof Response> & Response;
  review: Response;
  repeatPassed: boolean;
}

const FINDING_SETS = [[], ['minor'], ['major'], ['minor', 'blocker']];
const findingsOf = (severities: string[]) =>
  severities.map((severity) => ({ ...repositoryFlow.minor(`${severity} issue`), severity }));
const itemsOf = (owned: boolean) => (owned ? [repositoryFlow.forOwner('question', 'which bound?')] : []);

// Claim, findings, items and an unverified row, with the repeat Check passing or failing, after a passing review with
// or without a minor and an item.
export function qaCases(): QaCase[] {
  const flags = [true, false];
  return repositoryFlow
    .product<unknown>([['ok', 'changes'], FINDING_SETS, flags, flags, flags, flags, flags])
    .map(([claim, severities, owned, unverified, repeatPassed, reviewMinor, reviewOwned]) => ({
      response: repositoryFlow.qaResponse(claim as string, {
        checks: [repositoryFlow.qaCheck('a probe', unverified ? 'unverified' : 'pass')],
        findings: findingsOf(severities as string[]),
        items: itemsOf(owned as boolean),
      }) as QaCase['response'],
      review: { findings: findingsOf(reviewMinor ? ['minor'] : []), forOwner: itemsOf(reviewOwned as boolean) },
      repeatPassed: repeatPassed as boolean,
    }));
}

// The `qa` Vertex's inputs at its first Visit, by the names gg.json gives them: what each reads of `review`, and null
// for any other source.
export function inputsAfter(review: Response): Record<string, unknown> {
  const declared = repositoryFlow.source().flows.default!.ticket.vertices.qa?.inputs ?? {};
  const outputs = { reviewer: { review: { response: review } } };
  return Object.fromEntries(
    Object.entries(declared).map(([name, { from }]) => [
      name,
      [from].flat().reduce<unknown>((value, path) => value ?? referencePaths.read(outputs, path), undefined) ?? null,
    ]),
  );
}
