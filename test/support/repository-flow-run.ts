// This repository's own Flow, `.agents/gg/`, run as the golden Execution: its Agents on the fake Harness, its
// Procedures, Flow and files, over the example's requires suite, with an owner who may decide its Approval Requests.
// `repositoryFixture` builds it and runs nothing; `runAnswering` runs it, answering each Approval Request in turn.
import type { TestContext } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import * as checksModule from '../../lib/checks.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as outcome from '../../lib/outcome.ts';
import * as addSuite from './add-suite.ts';
import * as approvalFlow from './approval-flow.ts';
import * as exampleRun from './example-run.ts';
import type * as fakeHarnessModule from './fake-harness.ts';
import * as golden from './golden.ts';
import * as tempDirectory from './temp-directory.ts';

const DIRECTORY = new URL('../../.agents/gg/', import.meta.url);
// A file of the repository's configuration.
export const text = (name: string) => readFileSync(new URL(name, DIRECTORY), 'utf8');

export interface RepositoryAgent {
  persona: string;
  access: string;
  harness: string;
}
export interface RepositoryProcedure {
  actions: { id: string; do: string; kind?: string; schema?: string; [key: string]: unknown }[];
  claimTokens?: Record<string, { requires?: string[]; stop?: boolean }>;
  passed?: { when: Record<string, unknown>; outcome: string }[];
  failed?: { when: Record<string, unknown>; outcome: string }[];
  otherwise?: string;
  [key: string]: unknown;
}
export interface RepositoryVertex {
  use?: string;
  procedure?: string;
  inputs?: Record<string, { from: string | string[] }>;
  [key: string]: unknown;
}
export interface RepositorySource {
  commands: Record<string, string>;
  testPaths: string[];
  agents: Record<string, RepositoryAgent>;
  procedures: Record<string, RepositoryProcedure>;
  flows: Record<string, golden.ConfiguredFlow & { ticket: { vertices: Record<string, RepositoryVertex> } }>;
}

// The repository's gg.json as written.
export const source = () => JSON.parse(text('gg.json')) as RepositorySource;
// The Procedure the default Flow's `vertex` runs, or undefined when it has none.
export function procedureAt(vertex: string): RepositoryProcedure | undefined {
  const written = source();
  const name = written.flows.default?.ticket.vertices[vertex]?.procedure;
  return name === undefined ? undefined : written.procedures[name];
}

// The repository's configuration as the golden configuration: every Agent on the fake Harness with its own Persona and
// access, and every file beside gg.json.
export function repositoryConfig(): golden.GoldenConfig {
  const written = source();
  const names = readdirSync(DIRECTORY).filter((name) => name !== 'gg.json');
  return {
    commands: written.commands,
    testPaths: written.testPaths,
    agents: Object.fromEntries(
      Object.entries(written.agents).map(([name, agent]) => [
        name,
        { ...golden.implementerAgent(agent.persona), access: agent.access },
      ]),
    ),
    procedures: written.procedures as golden.GoldenConfig['procedures'],
    flows: written.flows,
    files: Object.fromEntries(names.map((name) => [name, golden.sourceFile(text(name))])),
  };
}

// The golden fixture configured as this repository, its Execution at the Flow's entry, on the requires suite, with
// approvalFlow.OWNER holding write permission and a scratch root for QA's Visits. A QA Visit `responses` does not
// script passes with nothing to report. It runs nothing.
export async function repositoryFixture(t: TestContext, responses: fakeHarnessModule.ScriptedResponses) {
  const fixture = await exampleRun.exampleFixture(t, { responses: { ...qaPasses(4), ...responses } });
  const configured = repositoryConfig();
  golden.configure(fixture, (goldenConfig) => Object.assign(goldenConfig, configured));
  fixture.files = configured.files;
  fixture.gh.permissions.set(approvalFlow.OWNER, 'write');
  Object.assign(fixture.options, { scratchRoot: tempDirectory.tempDirectory(t, 'gg-scratch-root-') });
  return fixture;
}
export type RepositoryFixture = Awaited<ReturnType<typeof repositoryFixture>>;

// An owner's answer to the pending Approval Request of `vertex`: a reply comment, then the Decide Label.
export interface Answer {
  vertex: string;
  decision: string;
  reply: string;
}
export const answer = (vertex: string, decision: string, reply: string): Answer => ({ vertex, decision, reply });

// Runs the fixture's Execution; while it is pending, the owner answers with the next of `answers` and a later Run
// goes on. Returns how the last Run ended, the Events, and what the last Run printed, its lines joined.
export async function runAnswering(fixture: RepositoryFixture, answers: Answer[]) {
  let result = await interpreter.runExecution(fixture.options);
  let printedFrom = 0;
  for (const { vertex, decision, reply } of answers) {
    if (result.outcome !== 'pending') break;
    fixture.gh.humanComments(reply, approvalFlow.OWNER);
    fixture.gh.humanAddsLabel(`gg:decide:${vertex}:${decision}`, approvalFlow.OWNER);
    printedFrom = fixture.logs.length;
    result = await approvalFlow.laterRun(fixture);
  }
  return { result, events: fixture.readEvents(), printed: fixture.logs.slice(printedFrom).join('\n') };
}

// How a passing Execution ends: publish marks the PR ready, then ready-check runs the CI gate again (#580 Q1 A).
export const PASSED = ['publish', 'ready-check', 'ready-for-qa'];

// Answers the CI gate's command in place of the suite and returns its runs as they come: whether the PR was a draft at
// each. Every run passes but run number `failing`, whose output is `lastLine`.
export function gateRuns(fixture: RepositoryFixture, { failing = 0, lastLine = '' } = {}) {
  const { exec } = fixture.options.deps;
  const runs: { draft: boolean | undefined }[] = [];
  const runShell: typeof exec.runShell = async (command, options) => {
    if (!command.startsWith('node scripts/ci-gate.ts')) return exec.runShell(command, options);
    runs.push({ draft: fixture.gh.pr()?.isDraft });
    const failed = runs.length === failing;
    const output = failed ? lastLine : 'passed: every condition holds';
    return { code: failed ? 1 : 0, output, containment: 'job', cleanup: addSuite.CONFIRMED };
  };
  fixture.options.deps.exec = { ...exec, runShell };
  return runs;
}

// A Clarify option as the clarify schema holds it: its how (`text`) and the other four fields of the decision rules.
const option = (id: string, topic: string) => ({
  id,
  text: `${topic} option ${id}`,
  why: `${topic} why ${id}`,
  benefit: `${topic} benefit ${id}`,
  cost: `${topic} cost ${id}`,
  probe: `${topic} probe ${id}`,
});
// A Clarify question as the clarify schema holds it: its options, the recommended one, the evidence for it and the
// alternatives searched.
export const question = (id: string, topic: string) => ({
  id,
  text: `Which ${topic}?`,
  options: [option('A', topic), option('B', topic)],
  recommendation: `A, for ${topic}`,
  evidence: `the ${topic} evidence`,
  alternatives: `the ${topic} alternatives`,
});
// A settled answer: the question, the option it chose (`''` for none) and the owner's words.
export const settled = (id: string, answer: string, asked = `Question ${id}?`, choice = '') => ({
  id,
  question: asked,
  choice,
  answer,
});

// Clarify's Structured Response: `questions` when it asks any, else `none`, with every answer settled so far.
export const clarifyResponse = (
  questions: ReturnType<typeof question>[],
  answers: ReturnType<typeof settled>[] = [],
) => ({
  claim: questions.length ? 'questions' : 'none',
  reason: 'none',
  summary: questions.length ? `${questions.length} questions.` : 'Nothing to ask.',
  questions,
  settled: answers,
  diagnosis: '',
});

// A flagged choice or open question for the owner, as the implement and review schemas hold it.
export const forOwner = (kind: 'choice' | 'question', itemText: string) => ({
  kind,
  text: itemText,
  evidence: `the evidence for ${itemText}`,
});

// A choice the change made, as the review and QA schemas list it apart from their questions (#699 Q2 A).
export const choice = (itemText: string) => ({ text: itemText, evidence: `the evidence for ${itemText}` });

// `ownerSettled` is what a Visit that applies the owner's batch lists: each item the reply decides, with their words.
export const greenResponse = (
  items: ReturnType<typeof forOwner>[] = [],
  testFiles: string[] = [],
  ownerSettled: { item: string; answer: string }[] = [],
) => exampleRun.greenResponse({ forOwner: items, testFiles, settled: ownerSettled });

// The lists of a review's or QA's batch items, each item given the id its Agent numbers it by when the case gives none:
// `R1`, `R2` for the review's, `A1` for QA's, over its findings, then its questions, then its choices (#699 Q3 A).
interface BatchLists {
  findings?: object[];
  items?: object[];
  choices?: ReturnType<typeof choice>[];
}
function numbered(prefix: string, { findings = [], items = [], choices = [] }: BatchLists) {
  let count = 0;
  const number = (list: object[]): object[] => list.map((item) => ({ id: `${prefix}${(count += 1)}`, ...item }));
  return { findings: number(findings), forOwner: number(items), choices: number(choices) };
}
export const reviewResponse = (claim: string, lists: BatchLists = {}) =>
  exampleRun.reviewResponse(claim, numbered('R', lists));
export const minor = (issue: string) => ({
  severity: 'minor',
  file: 'lib/add.mjs',
  issue,
  fix: 'Rename it.',
  testFile: '',
});

// QA's Structured Response (#616): the rows of its report, its findings in the review's finding shape, and its items
// for the owner.
export const qaCheck = (item: string, result: 'pass' | 'fail' | 'unverified' = 'pass') => ({
  item,
  expected: `what ${item} should give`,
  observed: `what ${item} gave`,
  result,
});
export const qaResponse = (
  claim: string,
  { checks = [qaCheck('add returns the sum')], ...lists }: { checks?: ReturnType<typeof qaCheck>[] } & BatchLists = {},
) => ({ claim, reason: 'none', summary: `QA says ${claim}.`, checks, ...numbered('A', lists), diagnosis: '' });
// QA's Visit `visit` answering `response`.
export const qaAnswers = (visit: number, response: object) => ({
  [exampleRun.call('qa', visit, 'qa')]: { files: {}, response },
});
// QA passing with nothing to report at each of its Visits 1 to `visits`.
const qaPasses = (visits: number) =>
  Object.assign({}, ...Array.from({ length: visits }, (_, index) => qaAnswers(index + 1, qaResponse('ok')))) as Record<
    string,
    fakeHarnessModule.ScriptedResponse
  >;

// The scripted Attempts of a pass from red to the first review, after Clarify settled: red, green and the reviewer's
// `review`.
export const buildPass = (review: object, green: object = greenResponse()) => ({
  [exampleRun.call('red', 1, 'red')]: { files: exampleRun.ADDS_TEST, response: exampleRun.redResponse() },
  [exampleRun.call('green', 1, 'green')]: { files: exampleRun.ADD, response: green },
  [exampleRun.call('reviewer', 1, 'review')]: { files: {}, response: review },
});

// The scripted Attempts of a pass with nothing for the owner: Clarify asks nothing and the first review passes.
export const cleanPass = () => ({
  [exampleRun.call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
  ...buildPass(reviewResponse('ok')),
});

// Clarify's Visit `visit` asking one question, numbered by its Visit.
export const clarifyAsks = (visit: number) => ({
  [exampleRun.call('clarify', visit, 'clarify')]: {
    files: {},
    response: clarifyResponse([question(`Q${visit}`, `topic ${visit}`)]),
  },
});
// Clarify asking a question at each of its Visits 1 to `visits`.
export const clarifyKeepsAsking = (visits: number) =>
  Object.assign({}, ...Array.from({ length: visits }, (_, index) => clarifyAsks(index + 1))) as Record<
    string,
    fakeHarnessModule.ScriptedResponse
  >;
// The owner answering `count` question rounds.
export const answersToRounds = (count: number) =>
  Array.from({ length: count }, (_, index) => answer('owner-questions', 'answered', `Q${index + 1}: A`));

// The response an apply step gives when the owner's reply names an id the batch lacks or leaves one out (#699 Q4 A).
export const unclearReply = (diagnosis: string) => ({
  ...greenResponse(),
  claim: 'blocked',
  reason: 'unclear-reply',
  diagnosis,
});

// apply-decisions' Visit `visit`: the implementer applies the owner's batch.
export const applies = (visit: number) => ({
  [exampleRun.call('apply-decisions', visit, 'fix')]: {
    files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // batch ${visit}\n` },
    response: greenResponse(),
  },
});

// The comments gg posted on the Ticket that hold `needle`, other than an Approval Request.
export const ticketComments = (fixture: Pick<RepositoryFixture, 'gh'>, needle: string) =>
  fixture.gh.comments
    .filter(
      (comment) =>
        comment.target === 'issue' && comment.number === golden.TICKET && !comment.body.includes('Approval Request'),
    )
    .map((comment) => comment.body)
    .filter((body) => body.includes(needle));

// The fields a Persona's report section asks for, one `- \`field\`` line each, sorted.
const askedFields = (persona: string) =>
  [...(persona.split('## Report')[1] ?? '').matchAll(/^- `(\w+)`/gm)].map(([, field]) => field!).sort();

// Each Agent of the repository: the Vertices that use it, the fields of the schemas their agent Actions answer in, and
// the fields its Persona asks for, each list sorted.
export function agentReports() {
  const written = source();
  const vertices = Object.entries(written.flows.default!.ticket.vertices);
  return Object.entries(written.agents).map(([name, agent]) => {
    const used = vertices.filter(([, vertex]) => vertex.use === name && vertex.procedure);
    const schemas = used
      .flatMap(([, vertex]) => written.procedures[vertex.procedure!]!.actions)
      .flatMap((action) => (action.do === 'agent' && action.schema ? [action.schema] : []));
    const fields = new Set(
      schemas.flatMap((schema) => Object.keys((JSON.parse(text(schema)) as { properties: object }).properties)),
    );
    return {
      name,
      vertices: used.map(([vertex]) => vertex),
      fields: [...fields].sort(),
      asked: askedFields(text(agent.persona)),
    };
  });
}

// Every combination of the review fields review's passed table reads, with the repeat Check passing or failing.
export interface ReviewCase {
  response: ReturnType<typeof reviewResponse> & {
    definitionOfDoneMet: boolean;
    redGreenEvidenceOk: boolean;
    needsTest: boolean;
    findings: { severity: string }[];
    forOwner: unknown[];
  };
  repeatPassed: boolean;
}
const FINDING_SETS = [[], ['minor'], ['major'], ['minor', 'blocker']];
// Every combination of one item from each list.
export const product = <Item>(lists: Item[][]): Item[][] =>
  lists.reduce<Item[][]>((combos, list) => combos.flatMap((combo) => list.map((item) => [...combo, item])), [[]]);
export function reviewCases(): ReviewCase[] {
  const flags = [true, false];
  return product<unknown>([['ok', 'changes'], flags, flags, FINDING_SETS, flags, flags, flags]).map(
    ([claim, definitionOfDoneMet, redGreenEvidenceOk, severities, owned, needsTest, repeatPassed]) => ({
      response: {
        ...reviewResponse(claim as string, {
          findings: (severities as string[]).map((severity) => ({ ...minor(`${severity} issue`), severity })),
          items: owned ? [forOwner('question', 'which bound?')] : [],
        }),
        definitionOfDoneMet,
        redGreenEvidenceOk,
        needsTest,
      } as ReviewCase['response'],
      repeatPassed: repeatPassed as boolean,
    }),
  );
}

// The Vertex an Outcome of `vertex` enters while its Bounds last, or undefined when it names none.
export function nextVertex(vertex: string, outcomeName: string | null): string | undefined {
  const route = source().flows.default!.ticket.vertices[vertex]?.route as Record<string, unknown> | undefined;
  const target = route?.[outcomeName ?? ''];
  return typeof target === 'string' ? target : (target as { to?: string } | undefined)?.to;
}

// The Outcome a Visit of `procedure` decides for an agent response that parsed: each response Check judged on it, as
// the Visit runs it, and every other Check (a repeat) passed or failed as `othersPass` says. `inputs` are the Vertex's.
export function visitOutcome(
  procedure: RepositoryProcedure,
  response: { claim: string; [field: string]: unknown },
  { othersPass = true, inputs = {} }: { othersPass?: boolean; inputs?: Record<string, unknown> } = {},
) {
  const checks = procedure.actions
    .filter((action) => action.do === 'check')
    .map((action) => ({
      name: action.id,
      passed:
        action.kind === 'response'
          ? checksModule.responseCheck(response, action as checksModule.ResponseCondition).passed
          : othersPass,
      integrity: false,
    }));
  const scope = {
    response,
    claim: response.claim,
    inputs,
    check: Object.fromEntries(checks.map(({ name, passed }) => [name, passed ? 'passed' : 'failed'])),
  };
  const token = { requires: [], ...procedure.claimTokens?.[response.claim] };
  return outcome.decide({
    result: { status: 'completed', response, failure: null },
    claim: { valid: true, token: response.claim, reason: null },
    checks,
    retries: {},
    token,
    procedure,
    scope,
    recoverable: false,
  } as unknown as outcome.DecideInput).outcome;
}
