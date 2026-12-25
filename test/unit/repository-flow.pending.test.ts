import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as approvalFlow from '../support/approval-flow.ts';
import * as batchDecisions from '../support/batch-decisions.ts';
import * as exampleRun from '../support/example-run.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// What `gg run` prints when this repository's own Flow (.agents/gg/), run over the fakes, stops for an Approval
// Request: the Flow's comments to the owner and how to answer them (#709).
const { call, clarifyResponse, minor, reviewResponse } = { ...repositoryFlow, call: exampleRun.call };

// Each Approval Request this repository's Flow raises: a Vertex whose Procedure has an await-approval Action, with the
// Outcomes that Action declares.
function approvalRequests() {
  const written = repositoryFlow.source();
  return Object.entries(written.flows.default!.ticket.vertices).flatMap(([vertex, { procedure }]) =>
    (written.procedures[procedure ?? '']?.actions ?? [])
      .filter((action) => action.do === 'await-approval')
      .map((action) => ({ vertex, decisions: action.decisions as string[] })),
  );
}

// The scripted Attempts that bring a first Run to its pending end at each Approval Request's Vertex.
const REACHES: Record<string, fakeHarness.ScriptedResponses> = {
  'owner-questions': repositoryFlow.clarifyAsks(1),
  'owner-review': {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('the name add is vague')] })),
  },
  'owner-fix': {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(
      reviewResponse('changes', {
        findings: [{ ...minor('floats sum wrong'), severity: 'major', ownerDecides: true }],
        items: [{ ...repositoryFlow.forOwner('question', 'which rounding?'), findings: ['R1'] }],
      }),
    ),
  },
};

// A comment's body as `gg run` prints it: without the Action Marker line it ends with.
const withoutMarker = (body: string) => body.replace(/\s*<!-- gg-action [^\n]* -->\s*$/, '');
// The line that says how to answer with `gg work approve`, and where in `printed` it starts (-1 for none).
const APPROVE_LINE = /^.*\bgg work approve\b.*$/m;
const approveLine = (printed: string) => APPROVE_LINE.exec(printed)?.[0] ?? '';
const approveLineAt = (printed: string) => printed.search(APPROVE_LINE);

// #709 Done when (1), Q1 B: the owner decides from what gg run prints, so each request prints the Flow's comment to
// the owner, never gg's own request or a PR comment, then the command that answers it with each declared Outcome.
test("every Approval Request the Flow raises prints the Flow's comment, then the gg work approve line", async (t) => {
  const requests = approvalRequests();
  assert.ok(requests.length > 0, 'the Flow raises an Approval Request');
  const problems: string[] = [];
  for (const { vertex, decisions } of requests) {
    const fixture = await repositoryFlow.repositoryFixture(t, REACHES[vertex] ?? {});
    const { result } = await repositoryFlow.runAnswering(fixture, []);
    const printed = fixture.logs.join('\n');
    const stoppedAt = exampleRun.visited(fixture).at(-1);
    if (result.outcome !== 'pending' || stoppedAt !== vertex) {
      problems.push(`${vertex}: no scripted Run stops there (it ended ${result.outcome} at ${stoppedAt})`);
      continue;
    }
    const flowComments = repositoryFlow.ticketComments(fixture, '').filter((body) => withoutMarker(body).trim());
    const [flowComment = ''] = flowComments;
    if (flowComments.length !== 1) {
      problems.push(`${vertex}: ${flowComments.length} Flow comments with text, the case expects one`);
      continue;
    }
    const shown = printed.indexOf(withoutMarker(flowComment));
    if (shown < 0) problems.push(`${vertex}: the Flow's comment is not printed`);
    if (printed.includes('gg-action')) problems.push(`${vertex}: an Action Marker is printed`);
    const others = fixture.gh.comments
      .filter(({ target, body }) => target === 'pr' || body.includes('### gg: Approval Request'))
      .filter(({ body }) => printed.includes(withoutMarker(body)));
    if (others.length) problems.push(`${vertex}: ${others.length} comments other than the Flow's Ticket comment`);
    const line = approveLine(printed);
    if (!line) problems.push(`${vertex}: no line names gg work approve`);
    else if (approveLineAt(printed) < shown)
      problems.push(`${vertex}: the gg work approve line comes before the comment`);
    for (const word of [String(golden.TICKET), ...decisions])
      if (line && !new RegExp(`\\b${word}\\b`).test(line)) problems.push(`${vertex}: the line lacks ${word}`);
  }
  assert.deepEqual(problems, []);
});

// #709 Q1 B: after an unclear reply gg posts why, then the batch again; both print, and the batch already answered
// before the last Decision does not.
test('a request after an unclear reply prints why the reply did not fit, then the batch, then the line', async (t) => {
  const why = 'The reply leaves out R1.';
  const review = reviewResponse('ok', { findings: [minor('the name add is vague')] });
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(review),
    [call('apply-decisions', 1, 'fix')]: { files: {}, response: repositoryFlow.unclearReply(why) },
    ...batchDecisions.leavesOpen(1, review.findings),
  });
  await repositoryFlow.runAnswering(fixture, []);
  fixture.gh.humanComments('R9 fix', approvalFlow.OWNER);
  fixture.gh.humanAddsLabel('gg:decide:owner-review:apply', approvalFlow.OWNER);
  const printedFrom = fixture.logs.length;
  const result = await approvalFlow.laterRun(fixture);
  const printed = fixture.logs.slice(printedFrom).join('\n');
  assert.equal(result.outcome, 'pending', JSON.stringify(result));
  const [reason = '(no reason comment)'] = repositoryFlow.ticketComments(fixture, why);
  const [, secondBatch = '(no second batch)'] = repositoryFlow.ticketComments(fixture, 'the name add is vague');
  const reasonAt = printed.indexOf(withoutMarker(reason));
  const batchAt = printed.indexOf(withoutMarker(secondBatch), reasonAt + 1);
  assert.ok(reasonAt >= 0, `the reason is printed in:\n${printed}`);
  assert.ok(batchAt > reasonAt, `the batch is printed after the reason in:\n${printed}`);
  assert.ok(approveLineAt(printed) > batchAt, `the gg work approve line comes last in:\n${printed}`);
  assert.equal(printed.split('### gg: decisions for the owner').length - 1, 1, `one batch is printed in:\n${printed}`);
});

// Each comment template the Flow posts just before an await-approval Action, with the Outcomes that Action declares.
function requestCommentTemplates() {
  return Object.entries(repositoryFlow.source().procedures).flatMap(([procedure, { actions }]) =>
    actions.flatMap((action, index) => {
      const before = actions[index - 1];
      if (action.do !== 'await-approval' || before?.do !== 'comment') return [];
      return [{ procedure, body: before.body as string, decisions: action.decisions as string[] }];
    }),
  );
}

// #709 Done when (2): the owner answers from the comment as gg run prints it, with gg work approve and an Outcome, so
// each comment names each Outcome as the word the command takes, and no Decide Label points at gg's own request.
test('each comment the Flow posts before an Approval Request names each Outcome by its word, no Decide Label', () => {
  const templates = requestCommentTemplates();
  assert.deepEqual(
    templates.map(({ procedure, body }) => `${procedure}: ${body}`),
    ['ask-questions: questions-comment.md', 'ask-batch: batch-comment.md', 'ask-fix: owner-fix-comment.md'],
    'the templates are found from the Flow',
  );
  const problems = templates.flatMap(({ body, decisions }) => {
    const template = repositoryFlow.text(body);
    return [
      ...decisions
        .filter((decision) => !template.includes(`\`${decision}\``))
        .map((decision) => `lacks \`${decision}\``),
      ...(/decide label/i.test(template) ? ['names a Decide Label'] : []),
      ...(/:decide:/.test(template) ? ['names a gg:decide: label'] : []),
    ].map((problem) => `${body} ${problem}`);
  });
  assert.deepEqual(problems, []);
});
