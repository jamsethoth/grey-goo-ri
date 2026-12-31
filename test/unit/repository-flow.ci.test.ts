import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as exampleRun from '../support/example-run.ts';
import type * as fakeHarnessModule from '../support/fake-harness.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// A CI gate that fails before QA in this repository's own Flow (.agents/gg/), run over the fakes: a CI fix, given what
// the gate printed, then the review, the gate and QA again (#782).
const { call, greenResponse, reviewResponse } = { ...repositoryFlow, call: exampleRun.call };

const REASON = 'failed: condition 3, run passed: ci run 4242 concluded failure';
const GATE_OUTPUT = ['failed job: suite (windows-2025)', '✖ add joins strings (3ms)', REASON].join('\n');

const ciFixes = (visit: number, response: object = greenResponse(), files: Record<string, string> = {}) => ({
  [call('ci-fix', visit, 'fix')]: {
    files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ci fix ${visit}\n`, ...files },
    response,
  },
});
const reviewed = (visit: number) => ({
  [call('reviewer', visit, 'review')]: { files: {}, response: reviewResponse('ok') },
});
// Runs a Ticket whose reviews all pass and whose gate fails at each of its runs `failing` gives.
async function runFailingGate(t: TestContext, failing: number[], responses: fakeHarnessModule.ScriptedResponses) {
  const fixture = await repositoryFlow.repositoryFixture(t, { ...repositoryFlow.cleanPass(), ...responses });
  repositoryFlow.gateRuns(fixture, { failing, lastLine: GATE_OUTPUT });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  // The Vertices from the first gate on.
  const visited = exampleRun.visited(fixture);
  return { fixture, result, afterReview: visited.slice(visited.indexOf('ci-check')) };
}

test('a CI gate that fails before QA goes to a CI fix, then the review, the gate and QA', async (t) => {
  const { result, afterReview } = await runFailingGate(t, [1], { ...ciFixes(1), ...reviewed(2) });
  assert.deepEqual(afterReview, [
    'ci-check',
    'ci-fix',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    ...repositoryFlow.PASSED,
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
});

test("the CI fix's Brief holds what the gate printed", async (t) => {
  const { fixture } = await runFailingGate(t, [1], { ...ciFixes(1), ...reviewed(2) });
  const brief = exampleRun.briefOf(fixture, 'ci-fix', 1) || '(no such Visit)';
  assert.ok(brief.includes(GATE_OUTPUT), `the gate's output in:\n${brief}`);
});

test('a CI gate that still fails after two CI fixes ends at needs-human with its reason on the Ticket', async (t) => {
  const { fixture, result, afterReview } = await runFailingGate(t, [1, 2, 3], {
    ...ciFixes(1),
    ...reviewed(2),
    ...ciFixes(2),
    ...reviewed(3),
  });
  const round = ['ci-check', 'ci-fix', 'reviewer'];
  assert.deepEqual(afterReview, [...round, ...round, 'ci-check', 'needs-human']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(repositoryFlow.ticketComments(fixture, REASON).length, 1, 'one Ticket comment gives the reason');
});

test('a CI fix blocked by the environment ends at needs-human with its diagnosis on the Ticket', async (t) => {
  const diagnosis = 'The Windows runner lost its disk.';
  const blocked = { ...greenResponse(), claim: 'blocked', reason: 'environment', diagnosis };
  const { fixture, result, afterReview } = await runFailingGate(t, [1], {
    [call('ci-fix', 1, 'fix')]: { files: {}, response: blocked },
  });
  assert.deepEqual(afterReview, ['ci-check', 'ci-fix', 'needs-human']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(repositoryFlow.ticketComments(fixture, diagnosis).length, 1, 'one Ticket comment gives the diagnosis');
});

// The owner chose no senior CI fix (#782 Q4 A).
test('a CI fix that fails its own Checks, its recovery pass too, ends at needs-human', async (t) => {
  const broken = { files: { 'lib/add.mjs': 'export const add = () => 0;\n' }, response: greenResponse() };
  const { fixture, result, afterReview } = await runFailingGate(t, [1], {
    [call('ci-fix', 1, 'fix')]: broken,
    [call('ci-fix', 1, 'fix', { recovery: 1 })]: broken,
  });
  assert.deepEqual(afterReview, ['ci-check', 'ci-fix', 'needs-human']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  const reason = 'The command Check ci-fix.test failed with no recovery left';
  assert.equal(repositoryFlow.ticketComments(fixture, reason).length, 1, 'one Ticket comment gives the reason');
});

test('a CI fix blocked by a misscoped Ticket ends at needs-replan', async (t) => {
  const diagnosis = 'The ticket asks for two answers to one sum.';
  const blocked = { ...greenResponse(), claim: 'blocked', reason: 'misscoped', diagnosis };
  const { result, afterReview } = await runFailingGate(t, [1], {
    [call('ci-fix', 1, 'fix')]: { files: {}, response: blocked },
  });
  assert.deepEqual(afterReview, ['ci-check', 'ci-fix', 'needs-replan']);
  assert.equal(result.outcome, 'needs-replan', JSON.stringify(result));
});

// No finding names a test after a passing review, so the CI fix names those it changes itself (Q3 B).
test('a CI fix that changes a committed test it names, and adds one, goes on to ready-for-qa', async (t) => {
  const changed = 'test/adds.test.mjs';
  const added = 'test/again.test.mjs';
  const requires = exampleRun.requires('lib/add.mjs', 'a + b') + exampleRun.requires('lib/add.mjs', 'ci fix 1');
  const { fixture, result, afterReview } = await runFailingGate(t, [1], {
    ...ciFixes(1, greenResponse([], [changed, added]), { [changed]: requires, [added]: requires }),
    ...reviewed(2),
  });
  assert.deepEqual(afterReview.slice(0, 3), ['ci-check', 'ci-fix', 'reviewer']);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(
    fixture.readEvents().filter((event) => JSON.stringify(event).includes('integrity-violation')),
    [],
  );
});

// The default Flow's Vertices, each with its Procedure.
const vertices = () =>
  Object.entries(repositoryFlow.source().flows.default!.ticket.vertices).map(([name, vertex]) => ({
    name,
    inputs: vertex.inputs ?? {},
    route: Object.values((vertex.route ?? {}) as Record<string, string | { to?: string; exhausted?: unknown }>),
    procedure: repositoryFlow.procedureAt(name)!,
  }));

// Q2 A: the gates at publish and once the PR is ready stop for the owner.
test('of every Vertex that runs the CI gate, only the one before QA sends its failure to a fix', () => {
  const gates = vertices().filter(({ procedure }) => procedure.actions.some((action) => action.command === 'ci'));
  assert.deepEqual(
    Object.fromEntries(gates.map(({ name }) => [name, repositoryFlow.nextVertex(name, 'failed') ?? 'needs-human'])),
    { 'ci-check': 'ci-fix', publish: 'needs-human', 'ready-check': 'needs-human' },
  );
});

// The Vertices that build and open the PR's change, each with what it hands on: its response and its test evidence.
const buildSteps = () =>
  vertices().flatMap(({ name, inputs, route, procedure }) => {
    const pr = procedure.actions.find((action) => action.do === 'pr-upsert');
    if (!pr || !procedure.actions.some((action) => action.do === 'commit')) return [];
    const { report, green } = pr.with as { report: string; green: string };
    return [{ name, inputs, route, procedure, response: `${name}.${report}`, evidence: `${name}.${green}` }];
  });

// A fix that fails its own Checks may go on to another, which must know what failed and may change tests as it may.
test("each fix a failed gate leads to before the next review reads the gate's output and names its own tests", () => {
  const steps = buildSteps();
  const entered = [repositoryFlow.nextVertex('ci-check', 'failed') ?? 'needs-human'];
  const fixes = new Set(steps.filter(({ name }) => entered.includes(name)));
  // A Set's loop also visits what it adds.
  for (const { route } of fixes)
    for (const target of route.flatMap((value) => (typeof value === 'string' ? [value] : [value.to, value.exhausted])))
      for (const step of steps) if (step.name === target) fixes.add(step);
  const wrong = [...fixes].flatMap(({ name, inputs, procedure }) => {
    const brief = repositoryFlow.text(procedure.actions.find((action) => action.do === 'agent')!.brief as string);
    const gate = Object.keys(inputs).filter((input) => [inputs[input]!.from].flat().includes('ci-check.ci.output'));
    const shown = gate.some((input) => brief.includes(`{{inputs.${input}}}`));
    const { named } = (procedure.tests ?? {}) as { named?: string };
    return shown && named === 'response.testFiles' ? [] : [{ name, gate, shown, tests: procedure.tests }];
  });
  assert.ok(fixes.size > 0, `a failed gate leads to a fix, not to ${entered.join(', ')}`);
  assert.deepEqual(wrong, []);
});

// The latest Visit's output wins, so a list that leaves a build step out hands on an older report or test evidence.
test("an input that reads the implementer fix's report or test evidence reads every build step's", () => {
  const steps = buildSteps();
  const missing = vertices().flatMap(({ name, inputs }) =>
    Object.entries(inputs).flatMap(([input, { from }]) =>
      (['response', 'evidence'] as const).flatMap((kind) => {
        const all = steps.map((step) => step[kind]);
        const read = [from].flat();
        if (!read.includes(steps.find((step) => step.name === 'implementer-fix')![kind])) return [];
        return all.filter((path) => !read.includes(path)).map((path) => `${name}.${input} does not read ${path}`);
      }),
    ),
  );
  assert.deepEqual(missing, []);
  const names = steps.map((step) => step.name);
  assert.ok(names.includes('ci-fix'), `ci-fix is a build step: ${names.join(', ')}`);
});
