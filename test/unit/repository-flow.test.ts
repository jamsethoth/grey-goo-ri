import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as exampleRun from '../support/example-run.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// This repository's own Flow (.agents/gg/), run over the fakes: Clarify's question rounds before red, and the owner's
// batch after a passing review (#613).
const { answer, applies, call, clarifyResponse, forOwner, minor, question, reviewResponse, settled } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

// The Ticket #613's DoD names: two question rounds, a Clarify with none, then one owner batch that is applied.
const SCENARIO = {
  responses: {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([question('Q1', 'naming')]) },
    [call('clarify', 2, 'clarify')]: {
      files: {},
      response: clarifyResponse([question('Q2', 'bound')], [settled('Q1', 'A, keep the old name')]),
    },
    [call('clarify', 3, 'clarify')]: {
      files: {},
      response: clarifyResponse([], [settled('Q1', 'A, keep the old name'), settled('Q2', 'B, ten rounds')]),
    },
    ...repositoryFlow.buildPass(
      reviewResponse('ok', {
        findings: [minor('the name add is vague')],
        items: [forOwner('choice', 'chose a plain function over a class')],
      }),
      repositoryFlow.greenResponse([forOwner('choice', 'chose a plain function over a class')]),
    ),
    ...applies(1),
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  },
  answers: [
    answer('owner-questions', 'answered', 'Q1: A, keep the old name'),
    answer('owner-questions', 'answered', 'Q2: B, ten rounds'),
    answer('owner-review', 'apply', 'Rename add to sum; keep the plain function.'),
  ],
};

const runScenario = async (t: Parameters<typeof repositoryFlow.repositoryFixture>[0]) => {
  const fixture = await repositoryFlow.repositoryFixture(t, SCENARIO.responses);
  return { fixture, ...(await repositoryFlow.runAnswering(fixture, SCENARIO.answers)) };
};

test(
  "golden: this repository's Flow asks two question rounds, stops asking when Clarify has none, " +
    'and applies one owner batch before it publishes',
  async (t) => {
    const { fixture, result } = await runScenario(t);
    assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
    assert.deepEqual(exampleRun.visited(fixture), [
      'baseline',
      'clarify',
      'owner-questions',
      'clarify',
      'owner-questions',
      'clarify',
      'red',
      'green',
      'reviewer',
      'owner-review',
      'apply-decisions',
      'reviewer',
      ...exampleRun.PASSED,
    ]);
  },
);

test("the questions comment on the Ticket carries each question's options, recommendation and evidence", async (t) => {
  const { fixture } = await runScenario(t);
  const [comment, ...more] = repositoryFlow.ticketComments(fixture, 'Which naming?');
  assert.equal(more.length, 0, 'one comment holds the first round');
  for (const shown of [
    'Q1',
    'Which naming?',
    'naming option A',
    'naming option B',
    'A, for naming',
    'the naming evidence',
  ])
    assert.ok(comment?.includes(shown), `${shown} in:\n${comment}`);
});

test("Clarify's next Visit reads its earlier questions and the owner's reply", async (t) => {
  const { fixture } = await runScenario(t);
  const brief = exampleRun.briefOf(fixture, 'clarify', 2) || '(no such Visit)';
  assert.ok(brief.includes('Q1: A, keep the old name'), `the reply in:\n${brief}`);
  assert.ok(brief.includes('Which naming?'), `the earlier question in:\n${brief}`);
});

test("red's Brief holds the answers of every question round, not only the last", async (t) => {
  const { fixture } = await runScenario(t);
  const brief = exampleRun.briefOf(fixture, 'red', 1);
  assert.ok(brief.includes('A, keep the old name'), `round 1's answer in:\n${brief}`);
  assert.ok(brief.includes('B, ten rounds'), `round 2's answer in:\n${brief}`);
});

test("the batch comment on the Ticket carries the review's minors and each item flagged for the owner", async (t) => {
  const { fixture } = await runScenario(t);
  const [comment, ...more] = repositoryFlow.ticketComments(fixture, 'the name add is vague');
  assert.equal(more.length, 0, 'one comment holds the batch');
  assert.ok(comment?.includes('chose a plain function over a class'), `the flagged choice in:\n${comment}`);
});

test("apply-decisions' Brief holds the owner's batch reply", async (t) => {
  const { fixture } = await runScenario(t);
  const brief = exampleRun.briefOf(fixture, 'apply-decisions', 1) || '(no such Visit)';
  assert.ok(brief.includes('Rename add to sum; keep the plain function.'), `the batch reply in:\n${brief}`);
});

test('an accepted batch publishes with no further review', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('the name add is vague')] })),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'accept', 'Leave it.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'clarify',
    'red',
    'green',
    'reviewer',
    'owner-review',
    ...exampleRun.PASSED,
  ]);
});

// Q4 A: the bound only stops a Clarify that keeps asking; the owner is not meant to reach it.
test('a Clarify that asks an eleventh round ends at needs-human after ten answered rounds', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.clarifyKeepsAsking(11));
  const { result } = await repositoryFlow.runAnswering(fixture, repositoryFlow.answersToRounds(10));
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(exampleRun.visited(fixture).filter((vertex) => vertex === 'owner-questions').length, 10);
});

// Q3: at most 2 batches; a third passing review with something for the owner publishes.
test('a passing review with minors after two applied batches publishes without a third batch', async (t) => {
  const withMinor = (issue: string) => ({ files: {}, response: reviewResponse('ok', { findings: [minor(issue)] }) });
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('first minor')] })),
    ...applies(1),
    [call('reviewer', 2, 'review')]: withMinor('second minor'),
    ...applies(2),
    [call('reviewer', 3, 'review')]: withMinor('third minor'),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'Fix the first.'),
    answer('owner-review', 'apply', 'Fix the second.'),
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'clarify',
    'red',
    'green',
    'reviewer',
    'owner-review',
    'apply-decisions',
    'reviewer',
    'owner-review',
    'apply-decisions',
    'reviewer',
    ...exampleRun.PASSED,
  ]);
});

// The strict schema subset refuses maxItems, so a Check holds each round to 5 questions (#613).
test('a Clarify round reaches the owner with 1 to 5 questions and never with 6', () => {
  const procedure = repositoryFlow.procedureAt('clarify');
  assert.ok(procedure, 'the clarify Vertex runs a Procedure');
  const asked = [1, 2, 3, 4, 5, 6].map((count) => {
    const questions = Array.from({ length: count }, (_, index) => question(`Q${index + 1}`, `topic ${index + 1}`));
    const response = clarifyResponse(questions);
    return [count, repositoryFlow.visitOutcome(procedure, response) === 'questions'];
  });
  assert.deepEqual(asked, [
    [1, true],
    [2, true],
    [3, true],
    [4, true],
    [5, true],
    [6, false],
  ]);
});

// The routing of review's passed table before #613, which Q5 A keeps, with Q3 A's batch: a passing review that holds a
// minor or an item for the owner goes to the batch.
function routedBefore({ response, repeatPassed }: repositoryFlow.ReviewCase) {
  const severities = response.findings.map(({ severity }) => severity);
  const passing =
    response.claim === 'ok' &&
    response.definitionOfDoneMet &&
    response.redGreenEvidenceOk &&
    severities.every((severity) => severity === 'minor');
  if (passing) return severities.length || response.forOwner.length ? 'batch' : 'ok';
  if (!repeatPassed) return 'repeat';
  return response.needsTest ? 'retest' : 'changes';
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("review's Outcome for every kind of review is the routing before #613, a pass holding something for the owner a batch", () => {
  const procedure = repositoryFlow.procedureAt('reviewer');
  assert.ok(procedure, 'the reviewer Vertex runs a Procedure');
  const cases = repositoryFlow.reviewCases();
  assert.equal(cases.length, 256, 'every combination of the review fields the table reads');
  const wrong = cases
    .map((reviewCase) => ({
      ...reviewCase,
      expected: routedBefore(reviewCase),
      got: repositoryFlow.visitOutcome(procedure, reviewCase.response, { othersPass: reviewCase.repeatPassed }),
    }))
    .filter(({ expected, got }) => expected !== got);
  assert.deepEqual(wrong, []);
});

// Each Agent answers in the schemas of the agent Actions its Vertices run; its Persona's report asks for exactly those
// fields, so a field such as forOwner is never left for the Agent to guess (#613).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("each field a repository Agent's schemas hold is asked for by its Persona, and nothing else, Clarify's too", () => {
  const reports = repositoryFlow.agentReports();
  assert.ok(
    reports.some(({ vertices }) => vertices.includes('clarify')),
    `an Agent runs clarify: ${JSON.stringify(reports.map(({ name, vertices }) => [name, vertices]))}`,
  );
  for (const { name, fields, asked } of reports)
    assert.deepEqual(asked, fields, `${name}'s Persona asks for its schemas' fields`);
});

// Each Vertex that reads an owner's decision also reads what that Approval Request showed the owner, so a reply such
// as "apply the second" reaches its Agent beside the items it answers (#613).
test('every Vertex that reads an owner decision also reads what that Approval Request showed the owner', () => {
  const vertices = repositoryFlow.source().flows.default!.ticket.vertices;
  const sources = (vertex: repositoryFlow.RepositoryVertex | undefined) =>
    Object.values(vertex?.inputs ?? {}).flatMap(({ from }) => [from].flat());
  const readers = Object.entries(vertices).filter(([, vertex]) =>
    sources(vertex).some((path) => path.endsWith('.ask.decision')),
  );
  for (const reader of ['clarify', 'implementer-fix', 'senior-dev', 'apply-decisions'])
    assert.ok(
      readers.some(([name]) => name === reader),
      `${reader} reads an owner decision: ${JSON.stringify(readers)}`,
    );
  const unread = readers.flatMap(([name, vertex]) => {
    const read = sources(vertex);
    const gates = sources(vertex).filter((path) => path.endsWith('.ask.decision'));
    return gates.flatMap((gate) =>
      sources(vertices[gate.split('.')[0]!])
        .filter((shown) => !read.some((path) => shown === path || shown.startsWith(`${path}.`)))
        .map((shown) => `${name} does not read ${shown}`),
    );
  });
  assert.deepEqual(unread, []);
});

test("apply-decisions' Brief holds each item of an owner-only batch beside the owner's reply", async (t) => {
  const item = forOwner('question', 'should add accept strings?');
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { items: [item] })),
    ...applies(1),
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'apply', 'Numbers only.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'apply-decisions', 1) || '(no such Visit)';
  assert.ok(brief.includes('Numbers only.'), `the batch reply in:\n${brief}`);
  assert.ok(brief.includes('question: should add accept strings?'), `the owner item in:\n${brief}`);
});

// A list meant to last across Visits is restated by its producer from its own earlier output, as Clarify's is (#613).
test("an owner item a fix round leaves unsettled reaches the next review's Brief and the batch", async (t) => {
  const item = forOwner('choice', 'chose a plain function over a class');
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(
      reviewResponse('changes', { findings: [{ ...minor('add has no guard'), severity: 'major' }], items: [item] }),
      repositoryFlow.greenResponse([item]),
    ),
    [call('implementer-fix', 1, 'fix')]: {
      files: { 'lib/add.mjs': 'export const add = (a, b) => a + b; // guarded\n' },
      response: repositoryFlow.greenResponse(),
    },
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok', { items: [item] }) },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'accept', 'Keep it.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'reviewer', 2) || '(no such Visit)';
  assert.ok(brief.includes(`choice: ${item.text}`), `the earlier review's item in:\n${brief}`);
  assert.equal(repositoryFlow.ticketComments(fixture, item.text).length, 1, 'the batch comment holds the item');
});

// Levels: a change to the ticket's scope or a Definition of done line is the owner's to ask, never built first (#613).
test('the implementer asks before narrowing the ticket; the reviewer holds a narrowing built unasked as major', () => {
  // Persona lines wrap, so each is read as one line.
  const [implementer, reviewer] = ['implementer.md', 'reviewer.md'].map((name) =>
    readFileSync(new URL(`../../.agents/gg/${name}`, import.meta.url), 'utf8').replace(/\s+/g, ' '),
  );
  assert.ok(!implementer.includes('a narrower reading of the ticket)'), 'no narrowing is a reversible choice');
  assert.ok(
    implementer.includes("Never narrow the ticket's scope or a Definition of done line yourself"),
    `the implementer builds the ticket as written and asks:\n${implementer}`,
  );
  assert.ok(
    reviewer.includes("scope or Definition of done change built without the owner's answer is a `major` finding"),
    `the reviewer holds it as major:\n${reviewer}`,
  );
});
