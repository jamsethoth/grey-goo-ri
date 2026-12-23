import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as interpreter from '../../lib/interpreter.ts';
import * as exampleRun from '../support/example-run.ts';
import * as exampleSource from '../support/example-source.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// How the reviewer's Visit routes in the example `gg init` writes, when a kind of fault comes back or nothing in the
// review is new (#334).

const finding = (severity: string, className: string, issue: string) => ({
  class: className,
  severity,
  file: 'lib/add.mjs',
  issue,
  fix: 'Rename it.',
  testFile: '',
});
type Finding = ReturnType<typeof finding>;
const major = finding.bind(null, 'major');
const minor = finding.bind(null, 'minor');

type Reviews = [claim: string, findings: Finding[], needsTest?: boolean][];

// `vertex`'s fix at its Visit `visit`, each writing its own line.
const fixes = (vertex: string, visit: number) => ({
  [exampleRun.call(vertex, visit, 'fix')]: {
    files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ${vertex} ${visit}\n` },
    response: exampleRun.greenResponse(),
  },
});

// The red and green Visits `visit` that a review's request for a test leads to. green passes every test red has added.
const retests = (visit: number) => {
  const added = Array.from({ length: visit - 1 }, (_, index) => `case-${index + 2}`);
  const name = `case-${visit}`;
  return {
    [exampleRun.call('red', visit, 'red')]: {
      files: { [`test/${name}.test.mjs`]: exampleRun.requires('lib/add.mjs', name) },
      response: exampleRun.redResponse([name]),
    },
    [exampleRun.call('green', visit, 'green')]: {
      files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ${added.join(' ')}\n` },
      response: exampleRun.greenResponse(),
    },
  };
};

// Runs the example with `reviews` as the reviewer's Visits in turn, each later one passing with no Finding, and every
// fix and added test passing. Returns each review's Outcome beside the Vertex it led to, and the Vertices entered after
// the last one.
async function runReviews(t: TestContext, reviews: Reviews) {
  const visits = [1, 2, 3, 4, 5];
  const responses = visits.map((visit) => {
    const [claim, findings, needsTest = false] = reviews[visit - 1] ?? ['ok', []];
    return {
      [exampleRun.call('reviewer', visit, 'review')]: {
        files: {},
        response: exampleRun.reviewResponse(claim, { findings, needsTest }),
      },
    };
  });
  const fixed = visits.flatMap((visit) => ['implementer-fix', 'senior-dev'].map((vertex) => fixes(vertex, visit)));
  const fixture = await exampleRun.exampleFixture(t, {
    responses: Object.assign(exampleRun.firstPass(), ...responses, ...fixed, ...visits.slice(1).map(retests)),
  });
  await interpreter.runExecution(fixture.options);
  const visited = exampleRun.visited(fixture);
  assert.deepEqual(visited.slice(0, 3), ['baseline', 'red', 'green']);
  const routed = fixture
    .readEvents()
    .flatMap((event) =>
      event.type === 'visit_end' && event.vertex === 'reviewer' ? [`${event.outcome} -> ${event.next}`] : [],
    );
  return { fixture, routed, after: visited.slice(visited.lastIndexOf('reviewer') + 1) };
}

test('a second review with the same class and new Findings routes class-repeat', async (t) => {
  const swept = 'This kind came back: check every case of it.';
  const { fixture, routed, after } = await runReviews(t, [
    ['changes', [major('params', 'add takes no strings')]],
    ['changes', [{ ...major('params', 'add takes no dates'), fix: swept }]],
  ]);
  assert.deepEqual(routed, ['changes -> implementer-fix', 'class-repeat -> senior-dev', 'ok -> publish']);
  assert.deepEqual(after, exampleRun.PASSED);
  assert.ok(exampleRun.briefOf(fixture, 'senior-dev', 1).includes(swept), "senior-dev reads the review's fix");
});

test('a class that comes back a second time ends at needs-human', async (t) => {
  const { routed, after } = await runReviews(t, [
    ['changes', [major('params', 'add takes no strings')]],
    ['changes', [major('params', 'add takes no dates')]],
    ['changes', [major('params', 'add takes no lists')]],
  ]);
  assert.deepEqual(routed, ['changes -> implementer-fix', 'class-repeat -> senior-dev', 'class-repeat -> needs-human']);
  assert.deepEqual(after, ['needs-human']);
});

// The second review adds a minor of the first one's class, new in its issue alone or its file alone.
const known = minor('naming', 'a vague name');
for (const [what, added] of [
  ['issue', { ...known, issue: 'an unclear name' }],
  ['file', { ...known, file: 'lib/sum.mjs' }],
] as const) {
  test(`a changes review of only earlier minors routes ok, one of a new ${what} not`, async (t) => {
    const { routed, after } = await runReviews(t, [
      ['changes', [known, major('params', 'add takes no strings')]],
      ['changes', [known, added]],
      ['changes', [known, added]],
    ]);
    assert.deepEqual(routed, ['changes -> implementer-fix', 'changes -> implementer-fix', 'ok -> publish']);
    assert.deepEqual(after, exampleRun.PASSED);
  });
}

// The second review asks for the first time, and the third repeats the second whole.
test('a changes review of only earlier minors goes to red each time it asks for a test', async (t) => {
  const { routed, after } = await runReviews(t, [
    ['changes', [known, major('params', 'add takes no strings')]],
    ['changes', [known], true],
    ['changes', [known], true],
  ]);
  assert.deepEqual(routed, ['changes -> implementer-fix', 'retest -> red', 'retest -> red', 'ok -> publish']);
  assert.deepEqual(after, exampleRun.PASSED);
});

// Q2 A: only a blocker or major brings its class back, and it may be of any earlier review, not only the last.
test("a carried minor is no class-repeat, and a major's class of two reviews ago is", async (t) => {
  const { routed, after } = await runReviews(t, [
    ['changes', [known, major('params', 'add takes no strings')]],
    ['changes', [known, major('tests', 'no test adds zero')]],
    ['changes', [known, major('params', 'add takes no dates')]],
  ]);
  assert.deepEqual(routed, [
    'changes -> implementer-fix',
    'changes -> implementer-fix',
    'class-repeat -> senior-dev',
    'ok -> publish',
  ]);
  assert.deepEqual(after, exampleRun.PASSED);
});

// A fresh Session names a class the same only when it is shown the name it gave before.
test("the second review's Brief lists each earlier Finding with its class", async (t) => {
  const earlier = [major('params-gap', 'add takes no strings'), minor('vague-naming', 'a vague name')];
  const { fixture } = await runReviews(t, [['changes', earlier]]);
  const items = exampleRun.briefOf(fixture, 'reviewer', 2).split('\n- ');
  assert.deepEqual(
    earlier.filter((given) => !items.some((item) => item.includes(given.issue) && item.includes(given.class))),
    [],
    'the Findings the Brief leaves out or gives no class',
  );
});

interface ReviewCase {
  response: ReturnType<typeof exampleRun.reviewResponse> & { findings: Finding[] };
  // The ids of the repeat Checks that failed.
  failed: string[];
}

// Whether a review with Findings of `severities` can fail the Checks `failed` names. With no Finding, none is an
// earlier one; a class comes back only in a blocker or major; and a list that repeats whole holds only earlier ones.
function possible(severities: string[], failed: string[]) {
  if (failed.includes('new-findings') && !severities.length) return false;
  if (failed.includes('class-repeat') && severities.every((severity) => severity === 'minor')) return false;
  return !failed.includes('repeat') || !severities.length || failed.includes('new-findings');
}

// Every combination of the review fields the `passed` table reads, with each state its three repeat Checks may be in
// for that review.
function reviewCases(): ReviewCase[] {
  const flags = [true, false];
  const findingSets = [[], ['minor'], ['major'], ['minor', 'blocker']];
  const failedSets = repositoryFlow
    .product<string[]>([
      [[], ['repeat']],
      [[], ['class-repeat']],
      [[], ['new-findings']],
    ])
    .map((ids) => ids.flat());
  return repositoryFlow
    .product<unknown>([['ok', 'changes'], flags, flags, findingSets, flags, failedSets])
    .filter(([, , , severities, , failed]) => possible(severities as string[], failed as string[]))
    .map(([claim, definitionOfDoneMet, redGreenEvidenceOk, severities, needsTest, failed]) => ({
      response: exampleRun.reviewResponse(claim as string, {
        definitionOfDoneMet,
        redGreenEvidenceOk,
        needsTest,
        findings: (severities as string[]).map((severity) => finding(severity, 'naming', `${severity} issue`)),
      }) as ReviewCase['response'],
      failed: failed as string[],
    }));
}

// The Outcome of such a review. With no blocker or major it passes when it claims ok; when it reports only minors an
// earlier review gave, it goes back for a missing test, or else passes. In any other review a repeated list comes
// before a class that came back, and that before a missing test.
function expectedOutcome({ response, failed }: ReviewCase) {
  const reviewPass =
    response.definitionOfDoneMet &&
    response.redGreenEvidenceOk &&
    response.findings.every(({ severity }) => severity === 'minor');
  if (reviewPass && response.claim === 'ok') return 'ok';
  if (reviewPass && failed.includes('new-findings')) return response.needsTest ? 'retest' : 'ok';
  if (failed.includes('repeat')) return 'repeat';
  if (failed.includes('class-repeat')) return 'class-repeat';
  return response.needsTest ? 'retest' : 'changes';
}

test('every kind of review takes the Outcome and Edge its Findings and Checks give', () => {
  const edges: Record<string, string> = {
    ok: 'publish',
    repeat: 'senior-dev',
    'class-repeat': 'senior-dev',
    retest: 'red',
    changes: 'implementer-fix',
  };
  const { procedures, flows } = exampleRun.exampleConfig();
  const cases = reviewCases();
  assert.equal(cases.length, 272, 'every combination of the review fields and Check states the table reads');
  const wrong = cases.flatMap((reviewCase) => {
    const { response, failed } = reviewCase;
    const expected = expectedOutcome(reviewCase);
    const outcome = repositoryFlow.visitOutcome(procedures.review as repositoryFlow.RepositoryProcedure, response, {
      failed,
    });
    const got = `${outcome} -> ${repositoryFlow.nextVertex('reviewer', outcome, flows)}`;
    return got === `${expected} -> ${edges[expected]}` ? [] : [{ response, failed, expected, got }];
  });
  assert.deepEqual(wrong.slice(0, 1), [], `${wrong.length} of ${cases.length} reviews take another Outcome or Edge`);
});

// Whether each Finding of an answer in `schema` holds a class, a string the Agent may not leave out.
function requiresClass(schema: string) {
  const { properties } = JSON.parse(schema) as {
    properties: { findings: { items: { properties: Record<string, { type?: string }>; required: string[] } } };
  };
  const { items } = properties.findings;
  return items.properties.class?.type === 'string' && items.required.includes('class');
}

test('the review schema requires a class of each Finding', () => {
  const schema = exampleSource.fixtureText('review.schema.json');
  assert.ok(requiresClass(schema));
  assert.ok(!requiresClass(schema.replace('"class", ', '')), 'with its class optional');
  assert.ok(!requiresClass(schema.replace(/"class": .*/, '')), 'with no class');
});

const unwrapped = (name: string) => exampleSource.fixtureText(name).replace(/\s+/g, ' ');

// A file that asks an Agent for a Finding names its `testFile`.
test('every Brief and Persona that asks for a Finding asks for its class, a short lowercase name', () => {
  const asking = [...exampleSource.TEMPLATE_NAMES, ...exampleSource.PERSONA_NAMES].filter((name) =>
    unwrapped(name).includes('`testFile`'),
  );
  assert.deepEqual(asking, ['review.md', 'reviewer.md']);
  const rule =
    'Give each finding a `class`: a short lowercase name for the rule it breaks or the kind of gap it shows.';
  assert.deepEqual(
    asking.filter((name) => !unwrapped(name).includes(rule)),
    [],
  );
});

// Q3 A: senior-dev has the Brief and Agent of an ordinary fix, so only the review's own words ask it for every case.
test('the review Brief reuses an earlier class, and asks the fix of a returned kind to check every case', () => {
  const brief = unwrapped('review.md');
  assert.ok(brief.includes('Give a finding of the same kind as an earlier one the same `class`.'));
  const swept =
    'When a blocker or major finding is of a kind your earlier review gave as a blocker or major, say in its `fix` ' +
    'that the kind came back and that every case of it must be checked.';
  assert.ok(brief.includes(swept));
});
