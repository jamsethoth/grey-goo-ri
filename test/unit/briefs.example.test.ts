import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as briefs from '../../lib/briefs.ts';
import * as exampleSource from '../support/example-source.ts';
import * as shippedFlows from '../support/shipped-flows.ts';

const ticket = {
  number: 7,
  title: 'Add widgets',
  body: '## Definition of done\n- [ ] widgets',
  branch: 'ticket/7-add',
};
const base = { ticket, baseBranch: 'origin/main', commands: { test: 'npm test' }, history: [] };
const redEvidence = { command: 'npm test', output: 'not ok 1 - widgets render' };
const greenInputs = { testFiles: ['test/widgets.test.mjs'], red: redEvidence };
// An example Brief by its file name.
const shipped = (name: string, context: briefs.BriefContext) => briefs.brief(exampleSource.fixtureText(name), context);

// What the example's Briefs say (#120): GLOSSARY terms, the Visit's inputs, and nothing a Procedure does not read.
const VISIT_BRIEFS = { 'red.md': 'RED', 'green.md': 'GREEN', 'fix.md': 'FIX' };

test('the example Briefs use the GLOSSARY terms', () => {
  for (const name of exampleSource.TEMPLATE_NAMES) {
    const brief = exampleSource.fixtureText(name);
    assert.doesNotMatch(brief, /structured result|repo commands|\bphase\b|\brounds?\b/i, name);
  }
  for (const [name, heading] of Object.entries(VISIT_BRIEFS))
    assert.match(exampleSource.fixtureText(name), new RegExp(`^${heading} VISIT for GitHub issue #`), name);
});

test('no example Brief asks for a field nothing reads', () => {
  for (const name of exampleSource.TEMPLATE_NAMES)
    assert.doesNotMatch(exampleSource.fixtureText(name), /your persona asks for one|start "diagnosis" with/, name);
});

test('the tests-fail recovery tells a red agent that needs no test to claim blocked with that reason', async () => {
  const brief = await shipped('tests-fail-recovery.md', { ...base, id: 'red-check', failure: 'unchanged' });
  assert.match(brief, /claim blocked with reason no-test-needed/);
});

test('a History entry is numbered by attemptNumber', async () => {
  const history = [
    { kind: 'red-failed', text: 'one' },
    { kind: 'rescued', text: 'two' },
  ];
  const numbered = await briefs.brief('{{#history}}{{attemptNumber}} {{kind}}\n{{/history}}', {
    history,
  });
  assert.equal(numbered, '1 red-failed\n2 rescued\n');
  for (const name of exampleSource.TEMPLATE_NAMES)
    assert.doesNotMatch(exampleSource.fixtureText(name), /\{\{n\}\}/, name);
});

// A rescued Visit's work, as `<vertex>.rescue` gives it (W3).
const rescued = { ref: 'refs/gg/rescue/15.abc/green/1', diffStat: ' lib/add.mjs | 1 +', output: 'not ok 1 - adds' };

for (const name of ['green.md', 'fix.md']) {
  test(`the ${name} Brief tells the agent to read rescued work with git diff HEAD <ref>`, async () => {
    const brief = await shipped(name, { ...base, inputs: { ...greenInputs, previous: rescued } });
    assert.ok(brief.includes(`git diff HEAD ${rescued.ref}`), brief);
    assert.ok(brief.includes(rescued.diffStat), brief);
  });
}

test("the red Brief shows green's diagnosis when green found the test wrong", async () => {
  const previous = { claim: 'blocked', reason: 'bad-test', diagnosis: 'The test expects a - b.' };
  const brief = await shipped('red.md', { ...base, inputs: { previous } });
  assert.ok(brief.includes('The test expects a - b.'), brief);
  assert.ok(brief.includes('bad-test'), brief);
});

// red's latest report, which says no test failed (N6, N10).
const noTest = {
  claim: 'blocked',
  reason: 'no-test-needed',
  summary: 'No test is needed.',
  tests: [],
  notes: 'The change only renames a constant.',
  diagnosis: 'Nothing observable changes.',
};

test("the green Brief shows red's no-test notes", async () => {
  const brief = await shipped('green.md', { ...base, inputs: { redReport: noTest } });
  assert.ok(brief.includes(noTest.notes), brief);
  assert.ok(brief.includes('no-test-needed'), brief);
});

test('the review Brief judges a no-test claim, flags a nondeterministic test and reads the History', async () => {
  const brief = await shipped('review.md', {
    ...base,
    history: [{ kind: 'rescued', text: 'green stopped with bad-test.' }],
    inputs: { report: { claim: 'ok' }, red: redEvidence, green: redEvidence, redReport: noTest },
    diff: '',
    changedTestFiles: [],
  });
  assert.ok(brief.includes(noTest.notes), brief);
  assert.match(brief, /needsTest: true/);
  assert.match(brief, /sleep, wall-clock time, randomness, network, test order or shared state/);
  assert.ok(brief.includes('green stopped with bad-test.'), brief);
});

// This repository's Green reads the previous report too, but its Brief gets no test (#776): gg's unit tests do not test
// the contents of a configured Flow (#745).
const restatingBriefs = shippedFlows.restatingBriefs().filter(({ path }) => path !== '.agents/gg/green.md');

test('both shipped Flows have a fix Brief, and the example a green one, that reads the previous report', () => {
  assert.deepEqual(
    [...restatingBriefs, ...shippedFlows.reportPersonas()].map(({ path }) => path),
    [
      '.agents/gg/apply.md',
      '.agents/gg/ci-fix.md',
      '.agents/gg/fix.md',
      '.agents/gg/owner-apply.md',
      'test/fixtures/example/fix.md',
      'test/fixtures/example/green.md',
      '.agents/gg/implementer.md',
      'test/fixtures/example/implementer.md',
    ],
  );
});

// The PR description's Summary is the report's `change`, so each Visit after green restates it for the whole branch
// from the previous report (#677 Q2 A).
for (const template of restatingBriefs) {
  test(`the ${template.path} Brief shows the previous report's whole change, to restate as \`change\``, async () => {
    const shown = await briefs.brief(template.text, {
      ...base,
      inputs: { report: { summary: 'Fixed the finding.', change: 'Adds the cart total.' } },
    });
    assert.ok(shown.includes('Adds the cart total.'), shown);
    assert.match(shown, /`change`/);
  });
}

// A Visit writes its whole report again, so one that did not see the last report's QA part would lose the steps a
// review had corrected (#776).
const reported = {
  qa: {
    setup: 'Add a Decision to the configuration.',
    steps: [{ action: 'Approve the batch.', expected: 'The Ticket goes on.' }],
    edgeCases: ['Break only the push.'],
    automated: ['The approval is tested.'],
    manual: ['Read the comment on GitHub.'],
  },
};
for (const template of shippedFlows.exampleReportBriefs()) {
  // A failed Visit's work is on its Rescue Ref, not the branch, and its report is still the previous one.
  test(`the ${template.path} Brief does not say a rescued Visit's change is on the branch`, async () => {
    const report = { ...reported, change: 'Adds the cart total.' };
    const shown = await briefs.brief(template.text, { ...base, inputs: { ...greenInputs, report, previous: rescued } });
    assert.ok(shown.includes('Adds the cart total.'), shown);
    assert.doesNotMatch(shown, /change\s+on\s+this\s+branch/);
  });

  test(`the ${template.path} Brief shows every part of the previous report's QA part`, async () => {
    const shown = await briefs.brief(template.text, { ...base, inputs: { ...greenInputs, report: reported } });
    assert.ok(shown.includes('Add a Decision to the configuration.'), `setup:\n${shown}`);
    assert.ok(shown.includes('Approve the batch.'), `a step's action:\n${shown}`);
    assert.ok(shown.includes('The Ticket goes on.'), `a step's expected result:\n${shown}`);
    assert.ok(shown.includes('Break only the push.'), `edge cases:\n${shown}`);
    assert.ok(shown.includes('The approval is tested.'), `automated:\n${shown}`);
    assert.ok(shown.includes('Read the comment on GitHub.'), `manual:\n${shown}`);
  });

  test(`the ${template.path} Brief says to keep what still holds of the QA part and what may change it`, async () => {
    const shown = await briefs.brief(template.text, { ...base, inputs: { ...greenInputs, report: reported } });
    assert.match(shown, /`qa`/);
    assert.match(shown, /keep\s+what\s+still\s+holds/i);
    assert.match(
      shown,
      /change\s+only\s+what\s+a\s+finding,\s+an\s+owner's\s+answer\s+or\s+this\s+Visit's\s+change\s+makes\s+wrong/i,
    );
  });
}

for (const persona of shippedFlows.reportPersonas()) {
  test(`the ${persona.path} Persona asks for the whole change and each line's out-of-scope flag`, () => {
    assert.match(persona.text, /^- `change`: /m);
    assert.match(persona.text, /`outOfScope`/);
  });

  // The PR description strikes an out-of-scope line, and an issue's own `~~` inside it would leave four tildes that
  // GitHub does not strike (#677 D2 A).
  test(`the ${persona.path} Persona copies an out-of-scope line without the issue's ~~`, () => {
    assert.match(persona.text, /without\s+any `~~`/);
  });
}
