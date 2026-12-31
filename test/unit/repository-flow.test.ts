import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as bounds from '../../lib/bounds.ts';
import type * as fallback from '../../lib/fallback.ts';
import * as exampleRun from '../support/example-run.ts';
import * as golden from '../support/golden.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// This repository's own Flow (.agents/gg/), run over the fakes: Clarify's question rounds before red, and the owner's
// batch after a passing review (#613).
const { answer, applies, call, choice, clarifyResponse, forOwner, minor, question, reviewResponse, settled } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

// `count` questions, on the topics `<topic> 1`, `<topic> 2` and so on.
const questions = (count: number, topic: string) =>
  Array.from({ length: count }, (_, index) => question(`Q${index + 1}`, `${topic} ${index + 1}`));

// Clarify's Visit 1 asking six questions, then `second` in its recovery pass (#644).
const asksSixThen = (second: ReturnType<typeof question>[]) => ({
  [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse(questions(6, 'first')) },
  [call('clarify', 1, 'clarify', { recovery: 1 })]: { files: {}, response: clarifyResponse(second) },
});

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
        choices: [choice('chose a plain function over a class')],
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
      'ci-check',
      'size-qa',
      'qa',
      'owner-review',
      'apply-decisions',
      'reviewer',
      'ci-check',
      'size-qa',
      'qa',
      ...repositoryFlow.PASSED,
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
    '| --- | --- | --- |',
    'naming option A',
    'naming option B',
    'A, for naming',
    'the naming evidence',
  ])
    assert.ok(comment?.includes(shown), `${shown} in:\n${comment}`);
});

// #717: the owner compares a question's options in a table, which a `|` or a line break in a field would break.
test("Clarify's Brief and Persona ask for each option field on one line with no pipe", () => {
  for (const name of ['clarify.md', 'clarifier.md']) {
    const prompt = repositoryFlow.text(name).replace(/\s+/g, ' ');
    assert.ok(prompt.includes('Write each option field on one line with no `|`'), name);
  }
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

test("green's and the reviewer's Briefs hold Clarify's settled answers, and senior-green reads them too", async (t) => {
  const { fixture } = await runScenario(t);
  for (const vertex of ['green', 'reviewer']) {
    const brief = exampleRun.briefOf(fixture, vertex, 1);
    assert.ok(brief.includes('A, keep the old name'), `${vertex}'s Brief holds round 1's answer:\n${brief}`);
    assert.ok(brief.includes('B, ten rounds'), `${vertex}'s Brief holds round 2's answer:\n${brief}`);
  }
  const seniorGreen = repositoryFlow.source().flows.default!.ticket.vertices['senior-green'];
  assert.deepEqual(seniorGreen?.inputs?.answers, { from: 'clarify.clarify.response', optional: true });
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
    'ci-check',
    'size-qa',
    'qa',
    'owner-review',
    ...repositoryFlow.PASSED,
  ]);
});

// Q4 A: the bound only stops a Clarify that keeps asking; the owner is not meant to reach it.
// The Bound counts answers, apart from the owner's own questions (#771 Q3 A), so the eleventh answer is what it stops.
test('a Clarify that asks an eleventh round ends at needs-human once the owner answers it', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.clarifyKeepsAsking(11));
  const { result } = await repositoryFlow.runAnswering(fixture, repositoryFlow.answersToRounds(11));
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(exampleRun.visited(fixture).filter((vertex) => vertex === 'clarify').length, 11);
});

// The most Attempts one Visit of `procedure` takes to end with `outcome`, with no Harness retry: one an Action, after
// each recovery pass it may take, which runs the Agent and every Check again. Any Check but a repeat that a Claim
// requires starts one (#644 Q1 A). A failed or stopped Visit runs nothing after its Checks.
function attemptsOf(procedure: repositoryFlow.RepositoryProcedure, outcome: string) {
  const required = Object.values(procedure.claimTokens ?? {}).flatMap((token) => token.requires ?? []);
  const recovers = procedure.actions.some(
    (action) =>
      required.includes(action.id) &&
      ['command', 'tests-fail', 'response', 'items-kept'].includes(action.kind!) &&
      action.recoverable !== false,
  );
  const { max = 0 } = (recovers ? (procedure.recover ?? {}) : {}) as { max?: number };
  const pass = procedure.actions.filter((action) => ['agent', 'check'].includes(action.do)).length;
  const stopped = (procedure.stopped ?? []) as { outcome: string }[];
  const ended = outcome === 'failed' || stopped.some((row) => row.outcome === outcome);
  return max * pass + (ended ? pass : procedure.actions.length);
}

// The Vertices a route value enters: a target, a Bound's `to` and its `exhausted`; an end enters none.
const entered = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return ['to', 'exhausted'].flatMap((key) => entered((value as Record<string, unknown>)[key]));
};

// The most Attempts the Bounds of `config`'s Flow allow a Ticket, each Edge taken as a Run takes it (lib/bounds.ts).
function longestPath(config: golden.GoldenConfig) {
  type Counts = Record<string, number>;
  const flow = golden.resolve(config);
  const procedures = config.procedures as Record<string, repositoryFlow.RepositoryProcedure>;
  const { entry, routes, vertices } = flow.ticket;
  const known = new Map<string, number>();
  // Each Vertex with every Vertex a walk from it may still enter, whatever the Bounds; a Set's loop also visits what it
  // adds. A Bound of any other Vertex is behind the walk for good, so its count cannot change what is left.
  const ahead = new Map(
    [...vertices.keys()].map((name) => {
      const reached = new Set([name]);
      for (const current of reached) {
        const { route, exhausted } = vertices.get(current) ?? {};
        for (const target of [...Object.values({ ...routes, ...route }), exhausted].flatMap(entered))
          reached.add(target);
      }
      return [name, reached] as const;
    }),
  );
  // Whether `next` leads only back to `name` or to an end, as a step answering the owner does, and neither has a `max`
  // to spend. A longest path then loses nothing by taking that bounded Edge first, whose count grows no other state.
  const detours = (name: string, next: string) => {
    const targets = Object.values({ ...routes, ...vertices.get(next)?.route }) as (string | object)[];
    if ([name, next].some((id) => vertices.get(id)?.max)) return false;
    return targets.every((target) => (typeof target === 'string' ? target === name : 'end' in target));
  };
  // The most Attempts from entering `name` on, after the bounded Visits and Edges counted so far. It ends, since every
  // loop gg admits passes a Bound.
  const from = (name: string, visits: Counts, traversals: Counts): number => {
    const vertex = vertices.get(name);
    if (!vertex) return 0;
    const counts = [visits, traversals].map((bound) =>
      Object.entries(bound)
        .filter(([key]) => ahead.get(name)!.has(key.split('->')[0]!))
        .sort(),
    );
    const state = JSON.stringify([name, counts]);
    const seen = known.get(state);
    if (seen !== undefined) return seen;
    const entered = vertex.max ? { ...visits, [name]: (visits[name] ?? 0) + 1 } : visits;
    const record = {
      configurationSnapshot: { vertex: name, outcomes: vertex.outcomes, route: vertex.route, routes },
      visits: new Map(Object.entries(entered)),
      traversals: new Map(Object.entries(traversals)),
    };
    const counted = { record, flow } as unknown as Parameters<typeof bounds.edge>[0];
    const edges = vertex.outcomes.map((outcome) => ({ outcome, ...bounds.edge(counted, outcome) }));
    const detour = edges.find(({ next, withinBound }) => withinBound && detours(name, next));
    const ways = (detour ? [detour] : edges).map(({ outcome, next, key, count }) => {
      const taken = key ? { ...traversals, [key]: count! } : traversals;
      return attemptsOf(procedures[vertex.procedure]!, outcome) + from(next, entered, taken);
    });
    const longest = Math.max(...ways);
    known.set(state, longest);
    return longest;
  };
  return from(entry as string, {}, {});
}

// The count above against gg's own, in a Run whose every Visit takes each recovery pass it can; the first green is
// stopped by its Claim.
test('each Visit of a Run takes the Attempts the longest path counts for it', async (t) => {
  const red = (text: string) => ({
    files: { 'test/adds.test.mjs': exampleRun.requires('lib/add.mjs', text) },
    response: exampleRun.redResponse(),
  });
  const unwritten = { files: {}, response: exampleRun.redResponse() };
  const broken = { files: { 'lib/add.mjs': 'export const add = null;\n' }, response: repositoryFlow.greenResponse() };
  const badTest = { ...repositoryFlow.greenResponse(), claim: 'blocked', reason: 'bad-test', diagnosis: 'wrong sum' };
  const again = { recovery: 1 };
  // An id given twice is an items-kept miss (#722).
  const twice = {
    settled: Array(2).fill({ id: 'R1', text: 'a vague name', state: 'settled', why: 'It was renamed.' }),
  };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...asksSixThen([]),
    [call('red', 1, 'red')]: unwritten,
    [call('red', 1, 'red', again)]: red('a - b'),
    [call('green', 1, 'green')]: broken,
    [call('green', 1, 'green', again)]: { files: { 'lib/add.mjs': 'a - b' }, response: badTest },
    [call('red', 2, 'red')]: unwritten,
    [call('red', 2, 'red', again)]: red('a + b'),
    [call('green', 2, 'green')]: broken,
    [call('green', 2, 'green', again)]: { files: exampleRun.ADD, response: repositoryFlow.greenResponse() },
    [call('reviewer', 1, 'review')]: { files: {}, response: reviewResponse('ok', twice) },
    [call('reviewer', 1, 'review', again)]: { files: {}, response: reviewResponse('ok') },
    ...repositoryFlow.qaAnswers(1, repositoryFlow.qaResponse('ok', twice)),
    [call('qa', 1, 'qa', again)]: { files: {}, response: repositoryFlow.qaResponse('ok') },
  });
  const { result, events } = await repositoryFlow.runAnswering(fixture, []);
  const count = (vertex: string, visit: number) =>
    events.filter((event) => event.type === 'action' && event.vertex === vertex && event.visit === visit).length;
  const ended = events.filter((event) => event.type === 'visit_end');
  assert.deepEqual(
    ended.map(({ vertex, visit, outcome }) => [vertex, outcome, count(vertex, visit)]),
    ended.map(({ vertex, outcome }) => [
      vertex,
      outcome,
      attemptsOf(repositoryFlow.procedureAt(vertex)!, outcome as string),
    ]),
  );
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
});

// A Ticket inside every Bound must not end at the Action Cap, so a later Vertex or Bound may need a higher one (#616).
test('actionCap covers the longest path the Bounds allow, each Visit with its recovery', () => {
  const { actionCap } = repositoryFlow.source().flows.default!;
  const longest = longestPath(repositoryFlow.repositoryConfig());
  assert.ok(actionCap >= longest, `actionCap ${actionCap} is below the longest path, ${longest} Attempts`);
});

// The same holds for the example `gg init` writes (#334).
test("the example's actionCap covers the longest path its Bounds allow, each Visit with its recovery", () => {
  const config = exampleRun.exampleConfig();
  const { actionCap } = config.flows.default!;
  const longest = longestPath(config);
  assert.ok(actionCap >= longest, `actionCap ${actionCap} is below the longest path, ${longest} Attempts`);
});

// The strict schema subset refuses maxItems, so a Check holds each round to 5 questions (#613).
test('a Clarify round reaches the owner with 1 to 5 questions and never with 6', () => {
  const procedure = repositoryFlow.procedureAt('clarify');
  assert.ok(procedure, 'the clarify Vertex runs a Procedure');
  const asked = [1, 2, 3, 4, 5, 6].map((count) => {
    const response = clarifyResponse(questions(count, 'topic'));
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

test('a Clarify that asks six questions, then five when asked again, puts the five to the owner', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, asksSixThen(questions(5, 'second')));
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.deepEqual(exampleRun.visited(fixture), ['baseline', 'clarify', 'owner-questions']);
  assert.equal(result.outcome, 'pending', JSON.stringify(result));
  assert.equal(repositoryFlow.ticketComments(fixture, 'Which second 5?').length, 1, 'the second list is posted');
  assert.equal(repositoryFlow.ticketComments(fixture, 'Which first 1?').length, 0, 'the first list is not');
});

test('a Clarify that asks six questions in both passes ends at needs-human and posts neither list', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, asksSixThen(questions(6, 'second')));
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(fixture.harness.calls.length, 2, 'Clarify is asked again once');
  assert.deepEqual(exampleRun.visited(fixture), ['baseline', 'clarify', 'needs-human']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(repositoryFlow.ticketComments(fixture, 'Which '), []);
});

// Where each kind of review goes: the routing before #613, which its Q5 A keeps, but a passing review, whatever it
// holds for the owner, goes to the CI gate before QA (#616 Q1 A). A list that repeats whole holds nothing new, so a
// `changes` review that repeats only minors goes back for a missing test, or else passes too (#334).
function afterReview({ response, repeatPassed }: repositoryFlow.ReviewCase) {
  const severities = response.findings.map(({ severity }) => severity);
  const reviewPass =
    response.definitionOfDoneMet && response.redGreenEvidenceOk && severities.every((severity) => severity === 'minor');
  if (reviewPass && response.claim === 'ok') return 'ci-check';
  if (reviewPass && !repeatPassed && severities.length > 0) return response.needsTest ? 'red' : 'ci-check';
  if (!repeatPassed) return 'senior-dev';
  return response.needsTest ? 'red' : 'implementer-fix';
}

// The repeat Checks a review whose list repeats fails: `new-findings` with `repeat`, unless the list is empty (#334).
const failedRepeats = ({ response, repeatPassed }: repositoryFlow.ReviewCase) =>
  repeatPassed ? [] : ['repeat', ...(response.findings.length ? ['new-findings'] : [])];

test('every kind of passing review goes to the CI gate before QA, and every other kind where it went before', () => {
  const procedure = repositoryFlow.procedureAt('reviewer');
  assert.ok(procedure, 'the reviewer Vertex runs a Procedure');
  const cases = repositoryFlow.reviewCases();
  assert.equal(cases.length, 256, 'every combination of the review fields the table reads');
  const wrong = cases
    .map((reviewCase) => ({
      ...reviewCase,
      expected: afterReview(reviewCase),
      got: repositoryFlow.nextVertex(
        'reviewer',
        repositoryFlow.visitOutcome(procedure, reviewCase.response, { failed: failedRepeats(reviewCase) }),
      ),
    }))
    .filter(({ expected, got }) => expected !== got);
  assert.deepEqual(wrong, []);
});

// Each Agent answers in the schemas of the agent Actions its Vertices run, and in those of each Agent whose fallback
// names it (#612); its Persona's report asks for exactly those fields, so a field such as forOwner is never left for
// the Agent to guess (#613).
test("each field a repository Agent's schemas hold is asked for by its Persona, and nothing else, QA's too", () => {
  const reports = repositoryFlow.agentReports();
  const placed = reports.flatMap(({ vertices }) => vertices);
  assert.ok(placed.includes('clarify') && placed.includes('qa'), `an Agent runs clarify and qa: ${placed.join(', ')}`);
  const names = reports.map(({ name }) => name);
  assert.ok(names.includes('reviewer-opus'), `reviewer-opus is an Agent: ${names.join(', ')}`);
  const agents: Record<string, fallback.Listed> = repositoryFlow.source().agents;
  for (const { name, asked } of reports) {
    const answeredFor = reports.filter(
      (report) => report.name === name || agents[report.name]!.fallback?.some(({ use }) => use === name),
    );
    const fields = [...new Set(answeredFor.flatMap((report) => report.fields))].sort();
    assert.deepEqual(asked, fields, `${name}'s Persona asks for its schemas' fields`);
  }
});

// An item a response gives as settled takes no answer, so a reply is not read beside it (#722).
const asksOwner = (path: string) => !path.endsWith('.response.settled');
// A step that answers the owner's question copies the items; a reader needs only its `kept` (#771 Q6 A, Q7 A).
const neededOf = (shown: string[]) =>
  [...new Set(shown.map((path) => path.replace(/^(answer-(?:owner|fix))[.].*/, '$1.answer.response.kept')))].sort();

// Each Vertex that reads an owner's decision also reads what that Approval Request showed the owner, so a reply such
// as "apply the second" reaches its Agent beside the items it answers (#613). gg pairs the two only on a Vertex entered
// before what the gate showed runs again (D4 A): one every route into which comes from the gate or such a Vertex, or
// the first producer of what it showed on a route from the gate, reading its own earlier output. A producer behind that
// one, as QA is behind the review, reads what the step that applied the reply settled instead (#616 D2 A). Any other
// Vertex's input ends once an unpaired producer runs again (#786). A batch lists the choices made too (#824 Q1 A).
test('an owner decision is read only where it pairs with what its Approval Request showed, beside that', () => {
  const vertices = repositoryFlow.source().flows.default!.ticket.vertices;
  const sources = (vertex: repositoryFlow.RepositoryVertex | undefined) =>
    Object.values(vertex?.inputs ?? {}).flatMap(({ from }) => [from].flat().filter(asksOwner));
  const routesFrom = (name: string) =>
    [...Object.values((vertices[name]?.route ?? {}) as object), vertices[name]?.exhausted].flatMap(entered);
  const routesInto = (target: string) => Object.keys(vertices).filter((name) => routesFrom(name).includes(target));
  const isDecision = (path: string) => path.endsWith('.ask.decision');
  const readers = Object.entries(vertices).filter(([, vertex]) => sources(vertex).some(isDecision));
  const gates = [...new Set(readers.flatMap(([, vertex]) => sources(vertex)).filter(isDecision))];
  const misread = gates.flatMap((decision) => {
    const gate = decision.split('.')[0]!;
    const shown = sources(vertices[gate]);
    const producers = shown.map((path) => path.split('.')[0]!);
    // What a walk from the gate meets when it stops at each producer; a Set's loop also visits what it adds.
    const met = new Set(routesFrom(gate));
    for (const name of met) if (!producers.includes(name)) for (const next of routesFrom(name)) met.add(next);
    const paired = new Set<string>();
    for (let size = -1; size < paired.size;) {
      size = paired.size;
      for (const name of Object.keys(vertices)) {
        const into = routesInto(name);
        if (into.length && into.every((from) => from === gate || paired.has(from))) paired.add(name);
      }
    }
    const rerun = shown.filter((_, i) => !paired.has(producers[i]!)).map((path) => path.split('.', 2).join('.'));
    const ends = ({ inputs = {} }: repositoryFlow.RepositoryVertex) =>
      Object.values(inputs)
        .filter(({ from }) => [from].flat().some((path) => path === decision || /^answer-(owner|fix)[.]/.test(path)))
        .every(({ until }) => rerun.every((action) => [until].flat().includes(action)));
    const reading = readers.filter(([, vertex]) => sources(vertex).includes(decision)).map(([name]) => name);
    return [
      ...reading
        .filter((name) => !paired.has(name) && !(producers.includes(name) && met.has(name)) && !ends(vertices[name]!))
        .map((name) => `${name} reads ${decision}`),
      ...[...paired].filter((name) => !reading.includes(name)).map((name) => `${name} does not read ${decision}`),
    ];
  });
  assert.ok(gates.includes('owner-review.ask.decision'), `the batch decision is read: ${JSON.stringify(gates)}`);
  assert.deepEqual(misread, []);
  assert.deepEqual(neededOf(sources(vertices['owner-review'])), [
    'answer-owner.answer.response.kept',
    'qa.qa.response.choices',
    'qa.qa.response.findings',
    'qa.qa.response.forOwner',
    'reviewer.review.response.choices',
    'reviewer.review.response.findings',
    'reviewer.review.response.forOwner',
    'reviewer.review.response.kept',
  ]);
  const unread = readers.flatMap(([name, vertex]) => {
    const read = sources(vertex);
    return read.filter(isDecision).flatMap((gate) =>
      neededOf(sources(vertices[gate.split('.')[0]!]))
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

// D4 A: a failed apply is retried by the senior Agent, which reads the reply beside the items it answers.
test('a failed apply retries on the senior Agent with the owner reply and the items it answers', async (t) => {
  const item = forOwner('question', 'should add reject NaN?');
  const breaks = {
    files: { 'lib/add.mjs': 'export const add = (a, b) => a - b;\n' },
    response: repositoryFlow.greenResponse(),
  };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { items: [item] })),
    [call('apply-decisions', 1, 'fix')]: breaks,
    [call('apply-decisions', 1, 'fix', { recovery: 1 })]: { ...breaks, files: {} },
    [call('senior-apply', 1, 'fix')]: {
      files: { 'lib/add.mjs': 'export const add = (a, b) => a + b; // NaN rejected\n' },
      response: repositoryFlow.greenResponse(),
    },
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'apply', 'Reject NaN.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(8, 12), [
    'owner-review',
    'apply-decisions',
    'senior-apply',
    'reviewer',
  ]);
  const brief = exampleRun.briefOf(fixture, 'senior-apply', 1) || '(no such Visit)';
  assert.ok(brief.includes('Reject NaN.'), `the batch reply in:\n${brief}`);
  assert.ok(brief.includes(`question: ${item.text}`), `the owner item in:\n${brief}`);
});

// D2 B, F4: only the owner's reply grants a test change made while applying a batch, so a minor the owner declined
// never covers one. Every sentence of the Flow's files that grants such a change names the reply alone.
test("only the owner's reply grants a batch's test change, never a finding, and a declining line wins", () => {
  const directory = new URL('../../.agents/gg/', import.meta.url);
  // Persona and Brief lines wrap, so each file is read as one line.
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .map((name) => [name, readFileSync(new URL(name, directory), 'utf8').replace(/\s+/g, ' ')] as const);
  const grants = files.flatMap(([name, text]) =>
    text
      .split(/(?<=\.) /)
      .filter((sentence) => /asks? for or approves?/.test(sentence))
      .map((sentence) => `${name}: ${sentence}`),
  );
  assert.ok(grants.length >= 3, `the apply Brief, the implementer and review each grant:\n${grants.join('\n')}`);
  assert.deepEqual(
    grants.filter((grant) => /\b(or|nor) (the|a|a minor) finding\b/.test(grant)),
    [],
  );
  const review = Object.fromEntries(files)['review.md'] ?? '';
  for (const rule of [
    'that the reply does not ask for or approve is a major finding',
    "a minor's test file counts only when the reply asks to fix that minor",
    'a line of the reply declining a change wins',
  ])
    assert.ok(review.includes(rule), `${rule} in:\n${review}`);
});

// A list meant to last across Visits is restated by its producer from its own earlier output, as Clarify's is (#613).
test("an owner item a fix round leaves unsettled reaches the next review's Brief and the batch", async (t) => {
  const item = forOwner('question', 'should add take a list?');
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
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok', { items: [{ id: 'R2', ...item }] }) },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'accept', 'Keep it.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'reviewer', 2) || '(no such Visit)';
  assert.ok(brief.includes(`question: ${item.text}`), `the earlier review's item in:\n${brief}`);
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

// #700's Definition of done: the owner's "met" before red reaches the review, and the Ticket passes without a stop.
test('a Definition of done line answered "met" before red reaches the review Brief and ready-for-qa', async (t) => {
  const met = settled('Q1', 'met', 'Is the line #331 item 16 points here met, or out of scope?', 'A - met');
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([question('Q1', 'done line')]) },
    [call('clarify', 2, 'clarify')]: { files: {}, response: clarifyResponse([], [met]) },
    ...repositoryFlow.buildPass(reviewResponse('ok')),
  });
  const done = '- [ ] #331 item 16 points here';
  fixture.options.ticket = { ...fixture.options.ticket!, body: `Add \`add(a, b)\`.\n\n## Done when\n${done}` };
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-questions', 'answered', 'met')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'reviewer', 1);
  const line = `- Q1 - ${met.question}: A - met (owner: "met")`;
  for (const want of [done, line]) assert.ok(brief.includes(want), `${want} in:\n${brief}`);
});

// D1 A: the owner answers in letters ("q1a"), so red reads each answer beside its question and the option it chose.
test("a letters-only reply over two rounds reaches red's Brief with each question and its chosen option", async (t) => {
  const naming = settled('Q1', 'q1a', 'Which naming?', 'A - naming option A');
  const bound = settled('Q2', 'q2b', 'Which bound?', 'B - bound option B');
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([question('Q1', 'naming')]) },
    [call('clarify', 2, 'clarify')]: { files: {}, response: clarifyResponse([question('Q2', 'bound')], [naming]) },
    [call('clarify', 3, 'clarify')]: { files: {}, response: clarifyResponse([], [naming, bound]) },
    ...repositoryFlow.buildPass(reviewResponse('ok')),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-questions', 'answered', 'q1a'),
    answer('owner-questions', 'answered', 'q2b'),
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'red', 1);
  for (const line of [
    '- Q1 - Which naming?: A - naming option A (owner: "q1a")',
    '- Q2 - Which bound?: B - bound option B (owner: "q2b")',
  ])
    assert.ok(brief.includes(line), `${line} in:\n${brief}`);
});

// D2 B: a batch may change the tests the owner's reply asks for; the apply step names them and gg frees only those.
test('an owner-only batch whose apply step changes a test it names publishes without a rollback', async (t) => {
  const requires = (text: string) => exampleRun.requires('lib/add.mjs', text);
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { items: [forOwner('question', 'should add reject NaN?')] })),
    [call('apply-decisions', 1, 'fix')]: {
      files: {
        'lib/add.mjs': 'export const add = (a, b) => a + b; // NaN rejected\n',
        'test/adds.test.mjs': requires('a + b') + requires('NaN'),
      },
      response: repositoryFlow.greenResponse([], ['test/adds.test.mjs']),
    },
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'Reject NaN, with a test.'),
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'clarify',
    'red',
    'green',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    'owner-review',
    'apply-decisions',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    ...repositoryFlow.PASSED,
  ]);
});

// Baseline runs the full suite on the base branch, an agent's step the changed tests, CI the full suite at publish
// (#518 Q1 D, Q3 A) and the guide's Check its script (#786). Every Check with a command is read from gg.json, so a
// later Procedure cannot hide the full suite. Only baseline reuses a result: the CI gate must read GitHub each run.
test("baseline runs the full suite, each agent's the changed tests, and each Check but the guide's the CI gate", () => {
  const { flows, procedures } = repositoryFlow.source();
  const { entry, vertices } = flows.default!.ticket;
  const baseline = vertices[entry as string]!.procedure!;
  const commandsOf = (name: string) =>
    procedures[name]!.actions.filter((action) => action.command !== undefined).map(({ id, command, reuse }) => ({
      check: `${name}.${id}`,
      command,
      reuse,
    }));
  assert.deepEqual(commandsOf(baseline), [
    { check: 'base-check.setup', command: 'setup', reuse: undefined },
    { check: 'base-check.test', command: 'test', reuse: 'tree' },
  ]);
  const others = Object.keys(procedures).filter((name) => ![baseline, 'guide-links'].includes(name));
  const expected = others.flatMap((name) => {
    const command = procedures[name]!.actions.some((action) => action.do === 'agent') ? 'test-changed' : 'ci';
    return commandsOf(name).map(({ check }) => ({ check, command, reuse: undefined }));
  });
  assert.deepEqual(others.flatMap(commandsOf), expected);
});

// QA follows test-file with a path, so a probe runs only the test that should catch it (#616 Q2 A).
test("the test command is the full suite, test-changed the changed stage and test-file node's test runner", () => {
  const { commands } = repositoryFlow.source();
  assert.equal(commands.test, 'node scripts/run-suite.ts');
  assert.equal(commands['test-changed'], 'node scripts/run-suite.ts changed');
  assert.equal(commands['test-file'], 'node --test --test-timeout=180000');
});

// QA runs on a head CI passed (#616 Q1 A). The gate skips the merge state on a draft, so it runs again once the PR is
// ready (#608 Q2 A, #580 Q1 A).
test('the CI gate runs on the draft PR before QA and at publish, then on the ready PR', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const gateRuns = repositoryFlow.gateRuns(fixture);
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(gateRuns, [{ draft: true }, { draft: true }, { draft: false }]);
});

test('a CI gate that fails at publish ends at needs-human with its reason on the Ticket, the PR a draft', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const lastLine = 'failed: condition 1, mergeable: PR #7 reads CONFLICTING';
  repositoryFlow.gateRuns(fixture, { failing: 2, lastLine });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(-2), ['publish', 'needs-human']);
  assert.equal(fixture.gh.pr()?.isDraft, true, 'the PR is still a draft');
  assert.equal(repositoryFlow.ticketComments(fixture, lastLine).length, 1, 'one Ticket comment gives the reason');
});

test("a ready PR whose merge is blocked ends at needs-human with the gate's reason on the Ticket", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const lastLine = 'failed: condition 5, merge state: PR #7 reads BLOCKED';
  repositoryFlow.gateRuns(fixture, { failing: 3, lastLine });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(-3), ['publish', 'ready-check', 'needs-human']);
  assert.equal(repositoryFlow.ticketComments(fixture, lastLine).length, 1, 'one Ticket comment gives the reason');
});

// Every Brief lists every Declared Command, so each Persona says which to run (#580 Q2 A) and when ci runs (#616 Q1 A).
test('every Agent is told never to run ci, and each that writes to run test-changed and not test', () => {
  const told = Object.entries(repositoryFlow.source().agents).map(([name, { persona, access }]) => {
    // Persona lines wrap, so each is read as one line.
    const text = readFileSync(new URL(`../../.agents/gg/${persona}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    const testCommand = {
      testChanged: text.includes('The test command is `test-changed`'),
      notTest: /\b(never|do not) run `test`/i.test(text),
      fullTestCommand: text.includes('full test command'),
    };
    return {
      name,
      neverCi: /\bnever run the `ci` command\b/i.test(text),
      gateBeforeQa: /\bthe orchestrator runs it before QA\b/.test(text),
      ...(access === 'workspace-write' ? testCommand : {}),
    };
  });
  const writes = { neverCi: true, gateBeforeQa: true, testChanged: true, notTest: true, fullTestCommand: false };
  assert.deepEqual(told, [
    { name: 'implementer', ...writes },
    { name: 'reviewer', neverCi: true, gateBeforeQa: true },
    { name: 'reviewer-opus', neverCi: true, gateBeforeQa: true },
    { name: 'senior', ...writes },
    { name: 'clarifier', neverCi: true, gateBeforeQa: true },
    { name: 'answerer', neverCi: true, gateBeforeQa: true },
    { name: 'qa', neverCi: true, gateBeforeQa: true },
    { name: 'guide', neverCi: true, gateBeforeQa: true },
  ]);
});

// The Clarify Persona's rule on the Protected Files, as one line, or '' when it has none (#669).
const protectedRule = () =>
  repositoryFlow
    .text('clarifier.md')
    .split(/\n(?=- |\n)/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .find((paragraph) => paragraph.startsWith('- ') && paragraph.includes('Protected Files (')) ?? '';

test('the Clarify Persona lists every Protected File and nothing else', () => {
  const list = /Protected Files \(([^)]*)\)/.exec(protectedRule())?.[1] ?? '';
  const listed = [...list.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  assert.deepEqual(listed.sort(), golden.PROTECTED_PATHS);
});

test('a Ticket that needs a Protected File changed is stopped by Clarify before red, for a person', async (t) => {
  const rule = protectedRule();
  assert.match(rule, /\bclaim `blocked` with reason `needs-input`/);
  assert.match(rule, /`diagnosis`/);
  assert.match(rule, /\bno option that changes one\b/);
  const diagnosis = 'A person must first add the rule to AGENTS.md.';
  const response = { ...clarifyResponse([]), claim: 'blocked', reason: 'needs-input', diagnosis };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture), ['baseline', 'clarify', 'needs-human']);
  assert.equal(repositoryFlow.ticketComments(fixture, diagnosis).length, 1, 'one Ticket comment gives the diagnosis');
});
