import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as briefs from '../../lib/briefs.ts';
import type * as referencePaths from '../../lib/reference-paths.ts';
import * as exampleRun from '../support/example-run.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';
import * as repositoryQa from '../support/repository-flow-qa.ts';

// QA in this repository's own Flow (.agents/gg/), run over the fakes: after a passing review and the CI gate, before
// the owner's batch, with a report on the PR (#616).
const { answer, call, forOwner, minor, qaAnswers, qaCheck, qaResponse, reviewResponse } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

const major = (issue: string) => ({ ...minor(issue), severity: 'major' });
// The schema the agent Action of `vertex`'s Procedure answers in.
const schemaOf = (vertex: string) => {
  const action = repositoryFlow.procedureAt(vertex)?.actions.find((step) => step.do === 'agent');
  return JSON.parse(repositoryFlow.text(action?.schema ?? '')) as referencePaths.SchemaNode;
};
const reviewed = (visit: number) => ({
  [call('reviewer', visit, 'review')]: { files: {}, response: reviewResponse('ok') },
});
// An item of a batch with the owner's words for it, as the step that applies the batch lists it, and its Brief line.
interface Settled {
  item: string;
  answer: string;
}
const settledLine = ({ item, answer: words }: Settled) => `- ${item} (owner: "${words}")`;
const fixes = (vertex: string, visit: number, ownerSettled: Settled[] = []) => ({
  [call(vertex, visit, 'fix')]: {
    files: { 'lib/add.mjs': `export const add = (a, b) => a + b; // ${vertex} ${visit}\n` },
    response: repositoryFlow.greenResponse([], [], ownerSettled),
  },
});
const assertBrief = (fixture: repositoryFlow.RepositoryFixture, vertex: string, visit: number, lines: string[]) => {
  const brief = exampleRun.briefOf(fixture, vertex, visit) || '(no such Visit)';
  for (const shown of lines) assert.ok(brief.includes(shown), `${shown} in ${vertex}'s Brief ${visit}:\n${brief}`);
};
// The PR comments gg posted that hold `needle`.
const prComments = (fixture: repositoryFlow.RepositoryFixture, needle: string) =>
  fixture.gh.comments.filter(({ target, body }) => target === 'pr' && body.includes(needle)).map(({ body }) => body);

// The Ticket #616's DoD names: QA finds a blocker, then, once it is fixed, a minor. The fix changes the test file the
// blocker names.
const BLOCKER = {
  class: 'input-types',
  severity: 'blocker',
  file: 'lib/add.mjs',
  issue: 'add joins strings',
  fix: 'Reject strings.',
  testFile: 'test/adds.test.mjs',
};
async function runBlockerThenMinor(t: TestContext) {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, qaResponse('changes', { checks: [qaCheck('add rejects strings', 'fail')], findings: [BLOCKER] })),
    [call('implementer-fix', 1, 'fix')]: {
      files: {
        'lib/add.mjs': 'export const add = (a, b) => a + b; // strings rejected\n',
        'test/adds.test.mjs':
          exampleRun.requires('lib/add.mjs', 'a + b') + exampleRun.requires('lib/add.mjs', 'strings rejected'),
      },
      response: repositoryFlow.greenResponse(),
    },
    ...reviewed(2),
    ...qaAnswers(2, qaResponse('ok', { findings: [{ id: 'A2', ...minor('the error text is vague') }] })),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'accept', 'Leave it.')]);
  return { fixture, result };
}

test("a QA blocker goes to fix, review, the gate and QA run again, and QA's minor goes to the batch", async (t) => {
  const { fixture, result } = await runBlockerThenMinor(t);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'clarify',
    'red',
    'green',
    'reviewer',
    'ci-check',
    'qa',
    'implementer-fix',
    'reviewer',
    'ci-check',
    'qa',
    'owner-review',
    ...repositoryFlow.PASSED,
  ]);
});

test("the fix after QA reads QA's finding, not the passing review's", async (t) => {
  const { fixture } = await runBlockerThenMinor(t);
  const brief = exampleRun.briefOf(fixture, 'implementer-fix', 1) || '(no such Visit)';
  assert.ok(brief.includes('blocker in lib/add.mjs: add joins strings'), `QA's blocker in:\n${brief}`);
  assert.ok(brief.includes('Fix: Reject strings.'), `its fix in:\n${brief}`);
});

test('a fix after QA may change the test file the QA finding names, with no rollback', async (t) => {
  const { fixture } = await runBlockerThenMinor(t);
  const written = readFileSync(`${fixture.worktree}/test/adds.test.mjs`, 'utf8');
  assert.ok(written.includes('strings rejected'), `the named test file keeps the fix's change:\n${written}`);
});

// Q1 A, Q3 A and the Clarify record: a QA pass goes to the batch when QA or the review before it holds a finding or a
// question for the owner, else to publish, a choice alone too (#699 Q2 A); a blocker or major goes to fix, whatever QA
// claims; and no row of the report routes.
function afterQa({ response, review, repeatPassed }: repositoryQa.QaCase) {
  const passing = response.claim === 'ok' && response.findings.every(({ severity }) => severity === 'minor');
  if (!passing) return repeatPassed ? 'implementer-fix' : 'senior-dev';
  const owned = [response.findings, response.forOwner, review.findings, review.forOwner];
  return owned.some((list) => list.length) ? 'owner-review' : 'publish';
}

test('a QA pass goes to the batch when it or the review holds a finding or question; choices alone publish', () => {
  const procedure = repositoryFlow.procedureAt('qa');
  assert.ok(procedure, 'the qa Vertex runs a Procedure');
  const cases = repositoryQa.qaCases();
  assert.equal(cases.length, 1024, "every combination of QA's and the review's fields the routing may read");
  // Each case is a response its schema holds, so a choice is routed from where an Agent can put it.
  const unheld = cases.flatMap(({ response, review }) =>
    [
      briefs.validateResponse(schemaOf('qa'), response).reason,
      briefs.validateResponse(schemaOf('reviewer'), review).reason,
    ].filter((reason) => reason !== null),
  );
  assert.deepEqual([...new Set(unheld)], []);
  const wrong = cases
    .map((qaCase) => ({
      ...qaCase,
      expected: afterQa(qaCase),
      got: repositoryFlow.nextVertex(
        'qa',
        repositoryFlow.visitOutcome(procedure, qaCase.response, {
          failed: qaCase.repeatPassed ? [] : ['repeat'],
          inputs: repositoryQa.inputsAfter(qaCase.review),
        }),
      ),
    }))
    .filter(({ expected, got }) => expected !== got);
  assert.deepEqual(wrong, []);
});

const fixVisits = (fixture: repositoryFlow.RepositoryFixture) =>
  exampleRun.visited(fixture).filter((vertex) => ['implementer-fix', 'senior-dev'].includes(vertex as string));

// QA's Edges have the review's own Bounds, counted apart from the review's.
test("QA's findings go twice to implementer-fix, then to senior-dev", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, qaResponse('changes', { findings: [major('first problem')] })),
    ...fixes('implementer-fix', 1),
    ...reviewed(2),
    ...qaAnswers(2, qaResponse('changes', { findings: [{ id: 'A2', ...major('second problem') }] })),
    ...fixes('implementer-fix', 2),
    ...reviewed(3),
    ...qaAnswers(
      3,
      qaResponse('changes', { findings: [{ id: 'A3', ...major('third problem'), testFile: 'test/adds.test.mjs' }] }),
    ),
    [call('senior-dev', 1, 'fix')]: {
      files: {
        'lib/add.mjs': 'export const add = (a, b) => a + b; // senior\n',
        'test/adds.test.mjs':
          exampleRun.requires('lib/add.mjs', 'a + b') + exampleRun.requires('lib/add.mjs', 'senior'),
      },
      response: repositoryFlow.greenResponse(),
    },
    ...reviewed(4),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(fixVisits(fixture), ['implementer-fix', 'implementer-fix', 'senior-dev']);
  const brief = exampleRun.briefOf(fixture, 'senior-dev', 1);
  assert.ok(brief.includes('major in lib/add.mjs: third problem'), `QA's last finding in:\n${brief}`);
  const written = readFileSync(`${fixture.worktree}/test/adds.test.mjs`, 'utf8');
  assert.ok(written.includes('senior'), `the test file that finding names keeps the fix's change:\n${written}`);
});

test('a QA finding repeated exactly goes to senior-dev once, then ends at needs-human', async (t) => {
  const again = qaResponse('changes', { findings: [major('the same problem')] });
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, again),
    ...fixes('implementer-fix', 1),
    ...reviewed(2),
    ...qaAnswers(2, again),
    ...fixes('senior-dev', 1),
    ...reviewed(3),
    ...qaAnswers(3, again),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.deepEqual(fixVisits(fixture), ['implementer-fix', 'senior-dev']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
});

async function runBlockedQa(t: TestContext, reason: string) {
  const blocked = { ...qaResponse('blocked'), reason, diagnosis: 'QA cannot go on.' };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, blocked),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  return { last: exampleRun.visited(fixture).slice(-2), outcome: result.outcome };
}

test('a QA blocked by a misscoped Ticket ends at needs-replan', async (t) => {
  assert.deepEqual(await runBlockedQa(t, 'misscoped'), { last: ['qa', 'needs-replan'], outcome: 'needs-replan' });
});

test('a QA blocked by its environment ends at needs-human', async (t) => {
  assert.deepEqual(await runBlockedQa(t, 'environment'), { last: ['qa', 'needs-human'], outcome: 'needs-human' });
});

test('a CI gate that fails before QA ends at needs-human with its reason on the Ticket, QA not run', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const lastLine = 'failed: condition 3, the run: run 12 of ci failed';
  repositoryFlow.gateRuns(fixture, { failing: 1, lastLine });
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(-3), ['reviewer', 'ci-check', 'needs-human']);
  assert.equal(repositoryFlow.ticketComments(fixture, lastLine).length, 1, 'one Ticket comment gives the reason');
});

// The review and QA each with a minor and an item for the owner, in one batch the owner applies (Q1 A). QA's item is a
// Definition of done line it could not check (Q3 A). The reply mentions neither the review's minor, settled with the
// answer '', nor its question, which stays open and comes back in a second batch.
const UNCHECKED = forOwner('question', 'not checked: the help text reads well');
const OPEN = forOwner('question', 'should add take a list?');
const SHARED_SETTLED = [
  { item: 'minor in lib/add.mjs: the name add is vague', answer: '' },
  { item: 'minor in lib/add.mjs: the error text is vague', answer: 'Fix the error text' },
  { item: `question: ${UNCHECKED.text}`, answer: 'the help text reads well' },
];
async function runSharedBatch(t: TestContext) {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    [call('reviewer', 1, 'review')]: {
      files: {},
      response: reviewResponse('ok', {
        findings: [minor('the name add is vague')],
        items: [OPEN],
      }),
    },
    ...qaAnswers(1, qaResponse('ok', { findings: [minor('the error text is vague')], items: [UNCHECKED] })),
    ...fixes('apply-decisions', 1, SHARED_SETTLED),
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok', { items: [{ id: 'R2', ...OPEN }] }) },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'Fix the error text; the help text reads well.'),
    answer('owner-review', 'accept', 'Keep the function.'),
  ]);
  return { fixture, result };
}

test("one batch comment shows the review's findings and items, then QA's under a heading that names QA", async (t) => {
  const { fixture } = await runSharedBatch(t);
  const [comment = '', ...more] = repositoryFlow.ticketComments(fixture, 'R1 - the name add is vague');
  assert.equal(more.length, 0, 'one comment holds the batch');
  const asked = repositoryFlow.ticketComments(fixture, OPEN.text);
  assert.equal(asked.length, 2, 'the question the reply left open is in a second batch');
  const [review = '', ...fromQa] = comment.split(/^\*\*.*\bQA\b.*\*\*$/m);
  for (const shown of ['the name add is vague', OPEN.text])
    assert.ok(review.includes(shown), `${shown} before QA's heading in:\n${comment}`);
  for (const shown of ['the error text is vague', UNCHECKED.text, UNCHECKED.evidence])
    assert.ok(fromQa.join('\n').includes(shown), `${shown} under QA's heading in:\n${comment}`);
});

test("apply-decisions' Brief holds QA's findings and items beside the owner's reply", async (t) => {
  const { fixture, result } = await runSharedBatch(t);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const brief = exampleRun.briefOf(fixture, 'apply-decisions', 1) || '(no such Visit)';
  for (const shown of [
    'Fix the error text; the help text reads well.',
    'minor in lib/add.mjs: the name add is vague',
    'minor in lib/add.mjs: the error text is vague',
    `question: ${UNCHECKED.text}`,
  ])
    assert.ok(brief.includes(shown), `${shown} in:\n${brief}`);
});

// So a minor the owner declined, or a line they said they checked, is not asked again.
test("QA's next Brief holds its own earlier findings and items and what the owner settled of them", async (t) => {
  const { fixture } = await runSharedBatch(t);
  assertBrief(fixture, 'qa', 2, [
    'Claim ok: QA says ok.',
    'minor in lib/add.mjs: the error text is vague\n  Fix: Rename it.',
    `question: ${UNCHECKED.text}\n  Evidence: ${UNCHECKED.evidence}`,
    ...SHARED_SETTLED.map(settledLine),
  ]);
});

// Two batches answered by position (D2 A). After the first, QA finds a major and a fix runs, so QA's and the review's
// own earlier responses no longer hold what the reply answered. The second fails on apply-decisions, and the senior
// Agent applies it.
const FIRST_BATCH = [
  { item: 'question: should add reject NaN?', answer: 'yes to the first question' },
  { item: 'minor in lib/add.mjs: the error text is vague', answer: 'leave the minor' },
];
const SECOND_BATCH = [...FIRST_BATCH, { item: 'minor in lib/add.mjs: the usage line is long', answer: 'shorten it' }];
async function runTwoBatches(t: TestContext) {
  const breaks = {
    files: { 'lib/add.mjs': 'export const add = (a, b) => a - b;\n' },
    response: repositoryFlow.greenResponse([], [], FIRST_BATCH),
  };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    [call('reviewer', 1, 'review')]: {
      files: {},
      response: reviewResponse('ok', { items: [forOwner('question', 'should add reject NaN?')] }),
    },
    ...qaAnswers(1, qaResponse('ok', { findings: [minor('the error text is vague')] })),
    ...fixes('apply-decisions', 1, FIRST_BATCH),
    ...reviewed(2),
    ...qaAnswers(2, qaResponse('changes', { findings: [{ id: 'A2', ...major('add joins strings') }] })),
    ...fixes('implementer-fix', 1),
    ...reviewed(3),
    ...qaAnswers(3, qaResponse('ok', { findings: [{ id: 'A3', ...minor('the usage line is long') }] })),
    [call('apply-decisions', 2, 'fix')]: breaks,
    [call('apply-decisions', 2, 'fix', { recovery: 1 })]: { ...breaks, files: {} },
    ...fixes('senior-apply', 1, SECOND_BATCH),
    ...reviewed(4),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'yes to the first question, leave the minor'),
    answer('owner-review', 'apply', 'shorten it'),
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  return fixture;
}

test("after a batch, and after a later fix, QA and the review read each item beside the owner's words", async (t) => {
  const fixture = await runTwoBatches(t);
  for (const vertex of ['qa', 'reviewer'])
    for (const visit of [2, 3]) assertBrief(fixture, vertex, visit, FIRST_BATCH.map(settledLine));
});

test("a second batch's apply steps read what the first settled, and QA reads the senior Agent's list", async (t) => {
  const fixture = await runTwoBatches(t);
  const asked = ['Give in `settled`', ...FIRST_BATCH.map(settledLine)];
  assertBrief(fixture, 'apply-decisions', 2, asked);
  assertBrief(fixture, 'senior-apply', 1, asked);
  for (const vertex of ['qa', 'reviewer']) assertBrief(fixture, vertex, 4, SECOND_BATCH.map(settledLine));
});

// #612 Q4 A: what QA ran and saw, which its summary leaves out.
test("the review after a QA round reads each of QA's checks with its result and what QA observed", async (t) => {
  const checks = [
    qaCheck('add returns the sum'),
    qaCheck('add rejects strings', 'fail'),
    qaCheck('the help text reads well', 'unverified'),
  ];
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, qaResponse('changes', { checks, findings: [BLOCKER] })),
    ...fixes('implementer-fix', 1),
    ...reviewed(2),
  });
  await repositoryFlow.runAnswering(fixture, []);
  assertBrief(fixture, 'reviewer', 2, [
    '- pass: add returns the sum\n  Observed: what add returns the sum gave',
    '- fail: add rejects strings\n  Observed: what add rejects strings gave',
    '- unverified: the help text reads well\n  Observed: what the help text reads well gave',
  ]);
});

// The review holds a changed test file to the reply, which may answer a minor or item of its own or of QA.
test("the review after an applied batch reads its own and QA's findings and items beside the reply", async (t) => {
  const { fixture } = await runSharedBatch(t);
  // Each with its fix or evidence, which the settled list does not give.
  assertBrief(fixture, 'reviewer', 2, [
    'minor in lib/add.mjs: the name add is vague\n  Fix: Rename it.',
    `question: ${OPEN.text}\n  Evidence: `,
    'Claim ok: QA says ok.',
    'minor in lib/add.mjs: the error text is vague\n  Fix: Rename it.',
    `question: ${UNCHECKED.text}\n  Evidence: ${UNCHECKED.evidence}`,
    'Fix the error text; the help text reads well.',
  ]);
});

test("QA's Brief holds the Ticket, Clarify's answers, the change, its test, both reports and test-file", async (t) => {
  const answers = [repositoryFlow.settled('Q1', 'keep the old name', 'Which name?', 'A')];
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    [call('clarify', 1, 'clarify')]: { files: {}, response: repositoryFlow.clarifyResponse([], answers) },
    [call('reviewer', 1, 'review')]: {
      files: {},
      response: reviewResponse('ok', { findings: [minor('the name add is vague')] }),
    },
  });
  await repositoryFlow.runAnswering(fixture, []);
  const brief = exampleRun.briefOf(fixture, 'qa', 1) || '(no such Visit)';
  for (const shown of [
    fixture.options.ticket.body,
    '+export const add = (a, b) => a + b;',
    'negative numbers',
    '- test-file: `node --test --test-timeout=180000`',
    '- Q1 - Which name?: A (owner: "keep the old name")',
    '- R1 minor in lib/add.mjs: the name add is vague',
  ])
    assert.ok(brief.includes(shown), `${shown} in:\n${brief}`);
  // Red's named test, as a list item or a quoted name, and not the path of its file in the diff.
  assert.match(brief, /(?:^- |["`])adds(?:["`]|$)/m);
});

test("the review's and QA's Briefs show the Ticket's change alone when the local main is behind", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const { git } = fixture.options.deps;
  // The branch starts from a commit of origin's main that the local main lacks.
  writeFileSync(join(fixture.worktree, 'merged.txt'), 'already merged\n');
  await git.stageAll(fixture.worktree);
  await git.push(fixture.worktree, 'main', (await git.commitStaged(fixture.worktree, 'merged on origin'))!);
  await repositoryFlow.runAnswering(fixture, []);

  const review = exampleRun.briefOf(fixture, 'reviewer', 1);
  const qa = exampleRun.briefOf(fixture, 'qa', 1);
  assert.match(review, /^\+export const add = /m, "the review's Brief shows the Ticket's change");
  assert.match(qa, /^\+export const add = /m, "QA's Brief shows the Ticket's change");
  assert.doesNotMatch(review, /already merged/, "the review's Brief leaves out what main already holds");
  assert.doesNotMatch(qa, /already merged/, "QA's Brief leaves out what main already holds");
});

test("QA's Brief says why there is no named test when red claims none is needed", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    [call('red', 1, 'red')]: { files: {}, response: exampleRun.noTestResponse() },
  });
  await repositoryFlow.runAnswering(fixture, []);
  assertBrief(fixture, 'qa', 1, ['- (none: claim blocked, reason no-test-needed)']);
});

test("QA's report is one PR comment with a row per check, its result among pass, fail and unverified", async (t) => {
  const checks = [
    qaCheck('add returns the sum'),
    qaCheck('add rejects strings', 'fail'),
    qaCheck('the help text reads well', 'unverified'),
  ];
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.cleanPass(),
    ...qaAnswers(1, qaResponse('ok', { checks, findings: [minor('the error text is vague')], items: [UNCHECKED] })),
  });
  await repositoryFlow.runAnswering(fixture, []);
  const [report = '', ...more] = prComments(fixture, 'QA says ok.');
  assert.equal(more.length, 0, 'one comment holds the report');
  // Each row runs from its item to the next row's, the last to the report's end.
  const starts = checks.map(({ item }) => report.indexOf(item));
  for (const [index, { item, expected, observed, result }] of checks.entries()) {
    const row = report.slice(starts[index], starts[index + 1]);
    for (const shown of [item, expected, observed, result])
      assert.ok(row.includes(shown), `${shown} in the row of ${item}:\n${report}`);
  }
  for (const shown of ['the error text is vague', UNCHECKED.text])
    assert.ok(report.includes(shown), `${shown} in:\n${report}`);
  assert.ok(report.includes('Verdict: ok'), `QA's verdict in:\n${report}`);
});

// Every Procedure with an Agent but the review's sets scratch, so each Agent but the reviewer probes in a copy of the
// worktree (ADR 0039 point 1; #672 Q1 B, Q3 D).
test("of the Flow's Agents every one but the reviewer is sent a scratch directory, and QA is read-only", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const { run } = fixture.harness;
  const sent: { vertex: unknown; access: unknown; scratch: boolean }[] = [];
  fixture.harness.run = (sentCall, hooks) => {
    const { vertex, access, scratch } = sentCall;
    sent.push({ vertex, access, scratch: typeof scratch === 'string' && existsSync(scratch) });
    return run(sentCall, hooks);
  };
  await repositoryFlow.runAnswering(fixture, []);
  assert.deepEqual(sent, [
    { vertex: 'clarify', access: 'read-only', scratch: true },
    { vertex: 'red', access: 'workspace-write', scratch: true },
    { vertex: 'green', access: 'workspace-write', scratch: true },
    { vertex: 'reviewer', access: 'read-only', scratch: false },
    { vertex: 'qa', access: 'read-only', scratch: true },
  ]);
});

// What gg-ticket's QA brief gives this Persona, as Clarify settled it. No Brief names the scratch directory: the Agent
// CLI lists it as an additional working directory.
test("QA's Persona says where it may write, how it probes a test, what it never runs and what the owner gets", () => {
  const { persona } = repositoryFlow.source().agents.qa ?? {};
  // Persona lines wrap, so it is read as one line.
  const text = persona ? repositoryFlow.text(persona).replace(/\s+/g, ' ') : '(no qa Agent)';
  for (const rule of [
    /additional working directory/i,
    /`test-file`/,
    /\bunbroken\b/i,
    /\b(never|do not) run `test`/i,
    /\bheavy probe\b/i,
    /three or more/i,
    /Definition of done line you could not check/i,
    /\bdeclined\b/i,
  ])
    assert.match(text, rule);
});
