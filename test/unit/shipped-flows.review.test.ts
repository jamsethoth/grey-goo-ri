import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as interpreter from '../../lib/interpreter.ts';
import * as exampleRun from '../support/example-run.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import type * as golden from '../support/golden.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';
import * as reviewCases from '../support/review-cases.ts';
import * as shippedFlows from '../support/shipped-flows.ts';

// How the reviewer's Visit routes in each Flow gg ships, this repository's own (.agents/gg/) and the example `gg init`
// writes, when a kind of fault comes back or nothing in the review is new (#334).

// A Finding as a case gives it. The id is this repository's alone: the example's Findings have none.
interface Finding {
  id: string;
  class: string;
  severity: string;
  file: string;
  issue: string;
  fix: string;
  testFile: string;
}
const finding = (severity: string, id: string, className: string, issue: string): Finding => ({
  ...repositoryFlow.minor(issue),
  id,
  class: className,
  severity,
});
const major = finding.bind(null, 'major');
const minor = finding.bind(null, 'minor');

type Reviews = [claim: string, findings: Finding[]][];

interface ShippedFlow {
  name: string;
  config: golden.GoldenConfig;
  fixture: (t: TestContext, responses: fakeHarness.ScriptedResponses) => Promise<golden.GoldenFixture>;
  // The scripted Attempts up to the first review.
  build: () => fakeHarness.ScriptedResponses;
  response: (claim: string, findings: Finding[]) => object;
  fixed: () => object;
  // The Vertices up to the first review, then those after a review that passes with nothing left and with a minor left.
  toReview: string[];
  passed: string[];
  passedWithMinors: string[];
}
const FLOWS: ShippedFlow[] = [
  {
    name: 'this repository',
    config: repositoryFlow.repositoryConfig(),
    fixture: repositoryFlow.repositoryFixture,
    build: repositoryFlow.cleanPass,
    response: (claim, findings) => repositoryFlow.reviewResponse(claim, { findings }),
    fixed: repositoryFlow.greenResponse,
    toReview: ['baseline', 'clarify', 'red', 'green'],
    passed: ['ci-check', 'qa', ...repositoryFlow.PASSED],
    passedWithMinors: ['ci-check', 'qa', 'owner-review'],
  },
  {
    name: 'the example',
    config: exampleRun.exampleConfig(),
    fixture: (t, responses) => exampleRun.exampleFixture(t, { responses }),
    build: exampleRun.firstPass,
    response: (claim, findings) =>
      exampleRun.reviewResponse(claim, { findings: findings.map(({ id: _id, ...held }) => held) }),
    fixed: exampleRun.greenResponse,
    toReview: ['baseline', 'red', 'green'],
    passed: exampleRun.PASSED,
    passedWithMinors: exampleRun.PASSED,
  },
];

// `vertex`'s fix at its Visit `visit` of `flow`, each writing its own line.
const fixes = (flow: ShippedFlow, vertex: string, visit: number) => ({
  [exampleRun.call(vertex, visit, 'fix')]: {
    files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ${vertex} ${visit}\n` },
    response: flow.fixed(),
  },
});

// Runs `flow` with `reviews` as the reviewer's Visits in turn, each later one passing with no Finding, and every fix
// passing. Returns each review's Outcome beside the Vertex it led to, and the Vertices entered from the first review.
async function runReviews(t: TestContext, flow: ShippedFlow, reviews: Reviews) {
  const visits = [1, 2, 3, 4, 5];
  const responses = visits.map((visit) => {
    const [claim, findings] = reviews[visit - 1] ?? ['ok', []];
    return { [exampleRun.call('reviewer', visit, 'review')]: { files: {}, response: flow.response(claim, findings) } };
  });
  const fixed = visits.flatMap((visit) =>
    ['implementer-fix', 'senior-dev'].map((vertex) => fixes(flow, vertex, visit)),
  );
  const fixture = await flow.fixture(t, Object.assign(flow.build(), ...responses, ...fixed));
  await interpreter.runExecution(fixture.options);
  const visited = exampleRun.visited(fixture);
  assert.deepEqual(visited.slice(0, flow.toReview.length), flow.toReview);
  const routed = fixture
    .readEvents()
    .flatMap((event) =>
      event.type === 'visit_end' && event.vertex === 'reviewer' ? [`${event.outcome} -> ${event.next}`] : [],
    );
  return { fixture, routed, after: visited.slice(visited.lastIndexOf('reviewer') + 1) };
}

for (const flow of FLOWS) {
  const [firstPassed] = flow.passed;

  test(`${flow.name}: a second review with the same class and new Findings routes class-repeat`, async (t) => {
    const swept = 'This kind came back: check every case of it.';
    const { fixture, routed, after } = await runReviews(t, flow, [
      ['changes', [major('R1', 'params', 'add takes no strings')]],
      ['changes', [{ ...major('R2', 'params', 'add takes no dates'), fix: swept }]],
    ]);
    assert.deepEqual(routed, ['changes -> implementer-fix', 'class-repeat -> senior-dev', `ok -> ${firstPassed}`]);
    assert.deepEqual(after, flow.passed);
    assert.ok(exampleRun.briefOf(fixture, 'senior-dev', 1).includes(swept), "senior-dev reads the review's fix");
  });

  test(`${flow.name}: a class that comes back a second time ends at needs-human`, async (t) => {
    const { routed, after } = await runReviews(t, flow, [
      ['changes', [major('R1', 'params', 'add takes no strings')]],
      ['changes', [major('R2', 'params', 'add takes no dates')]],
      ['changes', [major('R3', 'params', 'add takes no lists')]],
    ]);
    assert.deepEqual(routed, [
      'changes -> implementer-fix',
      'class-repeat -> senior-dev',
      'class-repeat -> needs-human',
    ]);
    assert.deepEqual(after, ['needs-human']);
  });

  // The second review adds a minor of the first one's class, new in its issue alone or its file alone.
  const known = minor('R1', 'naming', 'a vague name');
  for (const [what, added] of [
    ['issue', { ...known, id: 'R3', issue: 'an unclear name' }],
    ['file', { ...known, id: 'R3', file: 'lib/sum.mjs' }],
  ] as const) {
    test(`${flow.name}: a changes review of only earlier minors routes ok, one of a new ${what} not`, async (t) => {
      const { routed, after } = await runReviews(t, flow, [
        ['changes', [known, major('R2', 'params', 'add takes no strings')]],
        ['changes', [known, added]],
        ['changes', [known, added]],
      ]);
      assert.deepEqual(routed, ['changes -> implementer-fix', 'changes -> implementer-fix', `ok -> ${firstPassed}`]);
      assert.deepEqual(after, flow.passedWithMinors);
    });
  }

  // Q2 A: only a blocker or major brings its class back, and it may be of any earlier review, not only the last.
  test(`${flow.name}: a carried minor is no class-repeat, and a major's class of two reviews ago is`, async (t) => {
    const carried = minor('R1', 'naming', 'a vague name');
    const { routed, after } = await runReviews(t, flow, [
      ['changes', [carried, major('R2', 'params', 'add takes no strings')]],
      ['changes', [carried, major('R3', 'tests', 'no test adds zero')]],
      ['changes', [carried, major('R4', 'params', 'add takes no dates')]],
    ]);
    assert.deepEqual(routed, [
      'changes -> implementer-fix',
      'changes -> implementer-fix',
      'class-repeat -> senior-dev',
      `ok -> ${firstPassed}`,
    ]);
    assert.deepEqual(after, flow.passed);
  });

  // A fresh Session names a class the same only when it is shown the name it gave before.
  test(`${flow.name}: the second review's Brief lists each earlier Finding with its class`, async (t) => {
    const earlier = [major('R1', 'params-gap', 'add takes no strings'), minor('R2', 'vague-naming', 'a vague name')];
    const { fixture } = await runReviews(t, flow, [['changes', earlier]]);
    const items = exampleRun.briefOf(fixture, 'reviewer', 2).split('\n- ');
    assert.deepEqual(
      earlier.filter((given) => !items.some((item) => item.includes(given.issue) && item.includes(given.class))),
      [],
      'the Findings the Brief leaves out or gives no class',
    );
  });

  test(`${flow.name}: every kind of review takes the Outcome and Edge its Findings and Checks give`, () => {
    const edges: Record<string, string> = {
      ok: firstPassed!,
      repeat: 'senior-dev',
      'class-repeat': 'senior-dev',
      retest: 'red',
      changes: 'implementer-fix',
    };
    const cases = reviewCases.reviewCases();
    assert.equal(cases.length, 544, 'every combination of the review fields and Check states the table reads');
    const procedure = flow.config.procedures.review as repositoryFlow.RepositoryProcedure;
    const wrong = cases.flatMap((reviewCase) => {
      const { response, failed } = reviewCase;
      const expected = reviewCases.expectedOutcome(reviewCase);
      const outcome = repositoryFlow.visitOutcome(procedure, response, { failed });
      const got = `${outcome} -> ${repositoryFlow.nextVertex('reviewer', outcome, flow.config.flows)}`;
      return got === `${expected} -> ${edges[expected]}` ? [] : [{ response, failed, expected, got }];
    });
    assert.deepEqual(wrong.slice(0, 1), [], `${wrong.length} of ${cases.length} reviews take another Outcome or Edge`);
  });
}

// Whether each Finding of an answer in `schema` holds a class, a string the Agent may not leave out.
function requiresClass(schema: string) {
  const { properties } = JSON.parse(schema) as {
    properties: { findings: { items: { properties: Record<string, { type?: string }>; required: string[] } } };
  };
  const { items } = properties.findings;
  return items.properties.class?.type === 'string' && items.required.includes('class');
}

// The fix Vertices read the Findings of the review or of QA by one input, so both hold the same fields.
test('every schema whose Findings a Vertex reads requires a class of each', () => {
  const schemas = shippedFlows.findingSchemas();
  assert.deepEqual(
    schemas.map(({ path }) => path),
    ['.agents/gg/qa.schema.json', '.agents/gg/review.schema.json', 'test/fixtures/example/review.schema.json'],
  );
  for (const { path, text } of schemas) {
    assert.ok(requiresClass(text), path);
    assert.ok(!requiresClass(text.replace('"class", ', '')), `${path} with its class optional`);
    assert.ok(!requiresClass(text.replace(/"class": .*/, '')), `${path} with no class`);
  }
});

const unwrapped = (text: string) => text.replace(/\s+/g, ' ');
// The shipped files of `files` that do not hold `rule`.
const withoutRule = (files: shippedFlows.ShippedFile[], rule: string) =>
  files.filter(({ text }) => !unwrapped(text).includes(rule)).map(({ path }) => path);

test('every Brief and Persona that asks for a Finding asks for its class, a short lowercase name', () => {
  const files = shippedFlows.findingTexts();
  assert.equal(files.length, 7, 'the Briefs and Personas of the reviewers and QA');
  const rule =
    'Give each finding a `class`: a short lowercase name for the rule it breaks or the kind of gap it shows.';
  assert.deepEqual(withoutRule(files, rule), []);
});

// Q3 A: senior-dev has the Brief and Agent of an ordinary fix, so only the review's own words ask it for every case.
test('every review Brief reuses an earlier class, and asks the fix of a returned kind to check every case', () => {
  const briefs = shippedFlows.reviewBriefs();
  assert.deepEqual(
    briefs.map(({ path }) => path),
    ['.agents/gg/review.md', 'test/fixtures/example/review.md'],
  );
  assert.deepEqual(withoutRule(briefs, 'Give a finding of the same kind as an earlier one the same `class`.'), []);
  const swept =
    'When a blocker or major finding is of a kind your earlier review gave as a blocker or major, say in its `fix` ' +
    'that the kind came back and that every case of it must be checked.';
  assert.deepEqual(withoutRule(briefs, swept), []);
});
