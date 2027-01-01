import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as admission from '../../lib/admission.ts';
import * as briefs from '../../lib/briefs.ts';
import type * as fallback from '../../lib/fallback.ts';
import type * as referencePaths from '../../lib/reference-paths.ts';
import * as work from '../../lib/work.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as batchDecisions from '../support/batch-decisions.ts';
import * as exampleRun from '../support/example-run.ts';
import * as golden from '../support/golden.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// The owner's decisions batch in this repository's own Flow (.agents/gg/), run over the fakes: what stops the Ticket
// for it, the ids the owner answers by, and a reply that does not fit them (#699).
const { answer, applies, call, choice, clarifyResponse, forOwner, minor, reviewResponse, unclearReply } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

// #824 Q1 A, which reverses #699 Q2 A: the owner may reverse a choice, so choices alone stop the Ticket too, and the
// owner has been asked about each one the PR description lists.
test('a review and QA that hold only choices ask the owner about each before publish', async (t) => {
  const reviewChoice = choice('placed each row beside the recorder it serves');
  const qaChoice = choice('probed the help text on a copy of the fixture');
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { choices: [reviewChoice] })),
    ...repositoryFlow.qaAnswers(1, repositoryFlow.qaResponse('ok', { choices: [qaChoice] })),
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'accept', 'Keep both.')]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(-7), ['qa', 'owner-review', ...repositoryFlow.PASSED]);
  const [batch = '(no batch comment)'] = repositoryFlow.ticketComments(fixture, reviewChoice.text);
  const body = fixture.gh.pr()?.body ?? '(no PR)';
  for (const { text } of [reviewChoice, qaChoice]) {
    assert.ok(batch.includes(text), `${text} in the batch:\n${batch}`);
    assert.ok(body.includes(text), `${text} in the PR description:\n${body}`);
  }
});

// #824: no way to publish, which the guide's steps lead to (#786), carries an item the owner was not asked about: QA's
// `ok` holds none (repository-flow.qa.test.ts), and `accept` answers a batch that lists them all. A Bound's
// `exhausted` is a way too.
test("only QA's ok and an accepted batch lead to publish, through the reading guide's steps", () => {
  const { routes, vertices } = repositoryFlow.source().flows.default!.ticket;
  const ways = Object.entries(vertices).flatMap(([name, { route, exhausted }]) =>
    Object.entries({ ...routes, ...(route as object), exhausted: exhausted ?? null })
      .filter(([, target]) => /"(guide(-links)?|publish)"/.test(JSON.stringify(target)))
      .map(([outcome]) => `${name} ${outcome}`),
  );
  const intoGuide = ways.filter((way) => !way.startsWith('guide'));
  assert.deepEqual(intoGuide.sort(), ['owner-review accept', 'qa ok']);
});

// A batch with an item in every list the review and QA give the owner (#699 Q3 A), answered by its ids.
const EVERY_LIST = {
  review: reviewResponse('ok', {
    findings: [minor('the name add is vague')],
    items: [forOwner('question', 'should add reject NaN?')],
    choices: [choice('chose a plain function over a class')],
  }),
  qa: repositoryFlow.qaResponse('ok', {
    findings: [minor('the error text is vague')],
    items: [forOwner('question', 'not checked: the help text reads well')],
    choices: [choice('kept the usage line to one line')],
  }),
};
async function runEveryList(t: Parameters<typeof repositoryFlow.repositoryFixture>[0]) {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(EVERY_LIST.review),
    ...repositoryFlow.qaAnswers(1, EVERY_LIST.qa),
    ...applies(1),
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const reply = 'R1 fix, R2 yes, R3 keep, A1 fix, A2 checked, A3 keep';
  const { result } = await repositoryFlow.runAnswering(fixture, [answer('owner-review', 'apply', reply)]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  const [comment = '(no batch comment)', ...more] = repositoryFlow.ticketComments(fixture, 'the name add is vague');
  assert.equal(more.length, 0, 'one comment holds the batch');
  return { fixture, comment };
}

// Every item of the responses' lists that carry an id, read from the responses themselves so a list added later is
// held too: its id, and the words a line shows it by, a finding's issue or an item's text.
const batchItems = (...responses: object[]) =>
  responses
    .flatMap((response) => Object.entries(response))
    .filter((entry): entry is [string, Record<string, string>[]] => {
      const [, value] = entry as [string, unknown];
      return Array.isArray(value) && value.some((item) => item?.id);
    })
    .flatMap(([list, items]) =>
      items.map(({ id, issue, text, evidence }) => ({
        id: id!,
        words: (issue ?? text)!,
        list: list as batchDecisions.BatchList,
        evidence,
      })),
    );
// The index of the first line of `text` that shows `item` by its id and its words, or -1.
const lineOf = (text: string, { id, words }: { id: string; words: string }) =>
  text.split('\n').findIndex((line) => new RegExp(`\\b${id}\\b`).test(line) && line.includes(words));

test("each batch item shows the id the owner answers by, and apply-decisions' Brief the same id", async (t) => {
  const { fixture, comment } = await runEveryList(t);
  const brief = exampleRun.briefOf(fixture, 'apply-decisions', 1) || '(no such Visit)';
  const items = batchItems(EVERY_LIST.review, EVERY_LIST.qa);
  assert.equal(items.length, 6, 'a finding, a question and a choice of the review and of QA');
  const unshown = items.flatMap((item) => [
    ...(lineOf(comment, item) < 0 ? [`${item.id} ${item.words} in the batch comment`] : []),
    ...(lineOf(brief, item) < 0 ? [`${item.id} ${item.words} in apply-decisions' Brief`] : []),
  ]);
  assert.deepEqual(unshown, [], `${comment}\n---\n${brief}`);
});

// The lists of the batch, `inputs.<name>` each, read from the comment's Reply line, so a list added later is held too.
const replyLists = () => {
  const replyLine = repositoryFlow
    .text('batch-comment.md')
    .split('\n')
    .find((line) => line.startsWith('`Reply:'));
  return [...(replyLine ?? '').matchAll(/\{\{#(inputs\.\w+)\}\}/g)].map(([, list]) => list!);
};

// Each of the responses' items with what the owner decides it from, and the block of `text` that shows it: from its
// own line to the next item's. An item `text` does not show has an empty block.
function decisionBlocks(text: string, ...responses: Record<string, unknown>[]) {
  const lines = text.split('\n');
  const shown = batchItems(...responses).map((item) => ({ ...item, line: lineOf(text, item) }));
  return shown.map(({ id, list, evidence, line }) => {
    const next = Math.min(lines.length, ...shown.map((other) => other.line).filter((other) => other > line));
    const given = batchDecisions.decision(id, list);
    return { id, ...given, evidence: evidence ?? given.evidence, block: lines.slice(line, line < 0 ? -1 : next) };
  });
}

// #717 Q1 A: the owner may answer with an option's letter alone, so the step that applies it reads what it means.
test("apply-decisions' Brief lists each batch item's options by id and text", async (t) => {
  const { fixture } = await runEveryList(t);
  const brief = exampleRun.briefOf(fixture, 'apply-decisions', 1) || '(no such Visit)';
  const items = decisionBlocks(brief, EVERY_LIST.review, EVERY_LIST.qa);
  assert.equal(items.length, replyLists().length, 'an item in each list the Reply line renders');
  const unlisted = items.flatMap(({ id, options, recommendation, block }) =>
    options
      .map((option) => `- ${option.id}: ${option.text}`)
      .concat(`Recommended: ${recommendation}`)
      .filter((expected) => !block.some((line) => line.trim() === expected))
      .map((expected) => `${id}: ${expected}`),
  );
  assert.deepEqual(unlisted, [], brief);
});

// #699 Q4 A: the owner answers each item on one line, which the step that applies it can hold the reply to.
test('the decisions batch ends with a reply line that names every id, after every item', async (t) => {
  const { comment } = await runEveryList(t);
  const items = batchItems(EVERY_LIST.review, EVERY_LIST.qa);
  const lines = comment.split('\n');
  const replyLine = lines.findLastIndex((line) => items.every(({ id }) => new RegExp(`\\b${id}\\b`).test(line)));
  assert.ok(replyLine >= 0, `a line names ${items.map(({ id }) => id).join(', ')} in:\n${comment}`);
  assert.ok(
    items.every((item) => lineOf(comment, item) < replyLine),
    `the reply line comes after every item in:\n${comment}`,
  );
});

// #699 Q3 A: an item keeps its id wherever a template shows it, so the owner and each Agent name it alike. Every
// section over a review's or QA's list, in every template; the implementer's own report.forOwner carries no id.
test('every template section over review or QA items shows each item by its id', () => {
  const section =
    /\{\{#([\w.]*(?:findings|forOwner|choices|items|qaFindings|qaItems|qaChoices))\}\}([\s\S]*?)\{\{\/\1\}\}/g;
  const templates = readdirSync(new URL('../../.agents/gg/', import.meta.url)).filter((name) => name.endsWith('.md'));
  const unshown = templates.flatMap((name) =>
    [...repositoryFlow.text(name).matchAll(section)]
      .filter(([, list, body]) => !list!.endsWith('report.forOwner') && !body!.includes('{{id}}'))
      .map(([, list]) => `${name} ${list}`),
  );
  assert.deepEqual(unshown, []);
});

// #699 Q3 A: QA leaves out what the review already gives the owner, so an item both raise is shown once.
test("QA's Brief lists the review's findings, questions and choices by id, to leave out", async (t) => {
  const { fixture } = await runEveryList(t);
  const brief = exampleRun.briefOf(fixture, 'qa', 1) || '(no such Visit)';
  const section = brief.slice(brief.indexOf('leave them out')).split('\n## ')[0]!;
  const items = batchItems(EVERY_LIST.review);
  assert.equal(items.length, 3, "the review's finding, question and choice");
  assert.deepEqual(
    items.filter((item) => lineOf(section, item) < 0).map(({ id, words }) => `${id} ${words}`),
    [],
    brief,
  );
});

// #717: what an Agent that fills a list of the batch answers in and is told, found from gg.json: each list the Reply
// line renders is an input of the Vertex that posts it, read from the responses of other Vertices' agent Actions: the
// review's or QA's, and the one that answers the owner's question (#771).
function batchSources() {
  const written = repositoryFlow.source();
  const { vertices } = written.flows.default!.ticket;
  const agents: Record<string, fallback.Listed & { persona: string }> = written.agents;
  const ask = Object.values(vertices).find(({ procedure }) =>
    written.procedures[procedure!]!.actions.some((action) => action.body === 'batch-comment.md'),
  )!;
  return replyLists().flatMap((rendered) =>
    [ask.inputs![rendered.replace('inputs.', '')]!.from].flat().map((path) => {
      const [producer, actionId, , list] = path.split('.') as [string, string, string, string];
      const { use, procedure } = vertices[producer]!;
      const action = written.procedures[procedure!]!.actions.find(({ id }) => id === actionId)!;
      const names = [use!, ...(agents[use!]!.fallback ?? []).map((entry) => entry.use)];
      const prompts = [action.brief as string, ...names.map((name) => agents[name]!.persona)];
      return { rendered, list, schema: action.schema!, prompts };
    }),
  );
}

// #717 Done when (1): a field the schema does not require is one an Agent may leave out of the owner's table.
test("each batch list's schema requires its items' options, recommendation and evidence", () => {
  const missing = batchSources().flatMap(({ rendered, list, schema }) => {
    const item = (JSON.parse(repositoryFlow.text(schema)) as referencePaths.SchemaNode).properties![list]!.items!;
    const option = item.properties!.options?.items;
    return [
      ...['options', 'recommendation', 'evidence'].filter((field) => !item.required!.includes(field)),
      ...['id', 'text', 'why', 'benefit', 'cost'].filter((field) => !option?.required?.includes(field)),
    ].map((field) => `${schema} ${rendered} ${field}`);
  });
  assert.deepEqual(missing, []);
});

// Every Vertex whose writing Agent reads the owner's batch decision applies it.
const batchAppliers = (written = repositoryFlow.source()) =>
  Object.entries(written.flows.default!.ticket.vertices).filter(
    ([, vertex]) =>
      written.agents[vertex.use ?? '']?.access === 'workspace-write' &&
      Object.values(vertex.inputs ?? {}).some(({ from }) => [from].flat().includes('owner-review.ask.decision')),
  );

// #717 Q1 A: the next review and QA read `settled` in place of the batch, so the option a letter picks is named there.
test("every Vertex that applies the batch reply is told to give the picked option's id and text in settled", () => {
  const written = repositoryFlow.source();
  const prompts = batchAppliers().flatMap(([, vertex]) => [
    written.procedures[vertex.procedure!]!.actions.find((action) => action.do === 'agent')!.brief as string,
    written.agents[vertex.use!]!.persona,
  ]);
  // The paragraph or list item that says what `settled` holds.
  const asks = /`settled`(?:(?!\n\n|\n- `)[^])*?\boption's\s+id\s+and\s+text\b/;
  assert.deepEqual(
    [...new Set(prompts)].map((name) => ({ name, told: asks.test(repositoryFlow.text(name)) })),
    [
      { name: 'apply.md', told: true },
      { name: 'implementer.md', told: true },
    ],
  );
});

// #699 Q4 A: by configuration, not gg code. Each Vertex that applies the batch holds the reply to its ids.
test("every Vertex that applies the owner's batch reply sends an unclear reply back to owner-review", () => {
  const written = repositoryFlow.source();
  const appliers = batchAppliers(written);
  assert.deepEqual(appliers.map(([name]) => name).sort(), ['apply-decisions', 'senior-apply']);
  const response = unclearReply('The reply leaves out R1.');
  const routed = appliers.map(([name, vertex]) => {
    const procedure = written.procedures[vertex.procedure!]!;
    const agentAction = procedure.actions.find((action) => action.do === 'agent')!;
    const schema = JSON.parse(repositoryFlow.text(agentAction.schema!)) as referencePaths.SchemaNode;
    return {
      name,
      held: briefs.validateResponse(schema, response).reason,
      next: repositoryFlow.nextVertex(name, repositoryFlow.visitOutcome(procedure, response)),
      told: repositoryFlow.text(agentAction.brief as string).includes('`unclear-reply`'),
    };
  });
  assert.deepEqual(
    routed,
    appliers.map(([name]) => ({ name, held: null, next: 'reply-unclear', told: true })),
  );
});

// #805: only an answering step splits a reply into what is kept and what is still open, so an unclear reply passes
// through its own request's before gg asks again.
test('every Vertex an unclear reply goes to sends it to the answering step of the same request', () => {
  const { vertices } = repositoryFlow.source().flows.default!.ticket;
  const unclear = Object.keys(vertices).flatMap((name) => repositoryFlow.nextVertex(name, 'unclear-reply') ?? []);
  const sent = [...new Set(unclear)].sort().map((name) => {
    const next = repositoryFlow.nextVertex(name, 'ok') ?? '';
    const replies = [name, next].map((vertex) => vertices[vertex]?.inputs?.reply?.from);
    return { name, next, procedure: vertices[next]?.procedure, replies };
  });
  assert.deepEqual(sent, [
    {
      name: 'fix-unclear',
      next: 'answer-fix',
      procedure: 'answer',
      replies: ['owner-fix.ask.decision', 'owner-fix.ask.decision'],
    },
    {
      name: 'reply-unclear',
      next: 'answer-owner',
      procedure: 'answer',
      replies: ['owner-review.ask.decision', 'owner-review.ask.decision'],
    },
  ]);
});

// #710: each ask declares the reply check `gg work approve` runs. The reply check an ask's await-approval declares.
const replyCheckOf = (procedure: string) =>
  repositoryFlow.source().procedures[procedure]?.actions.find((action) => action.do === 'await-approval')?.reply;

// The clarify record's rule: the batch's reply names every list its Reply line renders; `accept` publishes as it is, so
// only `apply` is checked.
test("ask-batch's reply check covers apply over every list the batch comment's Reply line renders", () => {
  const rendered = replyLists();
  assert.equal(rendered.length, 6, `six lists in ${rendered.join(', ')}`);
  const declared = replyCheckOf('ask-batch') as { ids?: string[]; outcomes?: string[] } | undefined;
  assert.deepEqual(
    { ids: [...(declared?.ids ?? [])].sort(), outcomes: declared?.outcomes },
    { ids: [...rendered].sort(), outcomes: ['apply'] },
  );
});

// #710 Q3 A: the questions asked, not the settled ones the comment also shows; `replan` rewrites the Ticket, unchecked.
test("ask-questions' reply check covers answered over the questions asked", () => {
  assert.deepEqual(replyCheckOf('ask-questions'), { ids: ['inputs.questions.questions'], outcomes: ['answered'] });
});

test('a reply the apply step finds unclear goes back to the owner with why; the next is applied', async (t) => {
  const why = 'The reply leaves out R1.';
  const review = reviewResponse('ok', { findings: [minor('the name add is vague')] });
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(review),
    [call('apply-decisions', 1, 'fix')]: { files: {}, response: unclearReply(why) },
    ...batchDecisions.leavesOpen(1, review.findings),
    ...applies(2),
    [call('reviewer', 2, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'R9 fix'),
    answer('owner-review', 'apply', 'R1 fix'),
  ]);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(exampleRun.visited(fixture).slice(8), [
    'owner-review',
    'apply-decisions',
    'reply-unclear',
    'answer-owner',
    'owner-review',
    'apply-decisions',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    ...repositoryFlow.PASSED,
  ]);
  assert.equal(repositoryFlow.ticketComments(fixture, why).length, 1, 'one Ticket comment says why');
});

// The review's Visit `visit` passing with one minor, `issue` under `id`.
const minorReview = (visit: number, id: string, issue: string) => ({
  [call('reviewer', visit, 'review')]: {
    files: {},
    response: reviewResponse('ok', { findings: [{ id, ...minor(issue) }] }),
  },
});

// #613 Q3 set at most 2 batches; #699 Q4 A raises it to 3, so a reply sent back does not take the last. A fourth
// passing review with something for the owner stops the Ticket, so nothing goes ready unasked (#824 Q2 A).
test('a choice found after three applied batches holds the Ticket for a person, its PR a draft', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('first minor')] })),
    ...applies(1),
    ...minorReview(2, 'R2', 'second minor'),
    ...applies(2),
    ...minorReview(3, 'R3', 'third minor'),
    ...applies(3),
    [call('reviewer', 4, 'review')]: {
      files: {},
      response: reviewResponse('ok', { choices: [{ id: 'R4', ...choice('kept add in one file') }] }),
    },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'R1 fix'),
    answer('owner-review', 'apply', 'R2 fix'),
    answer('owner-review', 'apply', 'R3 fix'),
  ]);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.equal(fixture.gh.pr()?.isDraft, true, 'the PR is not marked ready');
  const batch = ['owner-review', 'apply-decisions', 'reviewer', 'ci-check', 'size-qa', 'qa'];
  assert.deepEqual(exampleRun.visited(fixture), [
    'baseline',
    'clarify',
    'red',
    'green',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    ...batch,
    ...batch,
    ...batch,
    'needs-human',
  ]);
});

// The gg-answer skill resumes a Ticket the spent batch Bound stopped at owner-review, so what it held is asked after
// all (#824 Q2 A).
test('gg work resume at owner-review asks the owner about what the spent batch Bound held', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('minor 1')] })),
    ...Object.assign(
      {},
      ...[1, 2, 3].map((batch) => ({
        ...applies(batch),
        ...minorReview(batch + 1, `R${batch + 1}`, `minor ${batch + 1}`),
      })),
    ),
  });
  const replies = ['R1 fix', 'R2 fix', 'R3 fix'].map((reply) => answer('owner-review', 'apply', reply));
  const { result: stopped } = await repositoryFlow.runAnswering(fixture, replies);
  assert.equal(stopped.outcome, 'needs-human', JSON.stringify(stopped));
  assert.equal(repositoryFlow.ticketComments(fixture, 'minor 4').length, 0, 'the held minor is not asked');
  const { deps, events, pinned, log } = fixture.options;
  const context = {
    repo: { gitCommonDir: fixture.commonDir, mainRoot: fixture.mainRoot },
    config: { labelPrefix: 'gg' },
    flows: new Map([[pinned.flow.name, pinned]]),
    runId: 'resuming-run',
    resume: { ticket: golden.TICKET, vertex: 'owner-review' },
    ...{ deps, events, log },
  };
  await work.resume(context as unknown as admission.AdmissionContext, golden.TICKET);
  const resumed = await approvalFlow.laterRun(fixture);
  assert.equal(resumed.outcome, 'pending', JSON.stringify(resumed));
  assert.equal(repositoryFlow.ticketComments(fixture, 'minor 4').length, 1, 'the held minor is asked');
});

// #699 D1 A: the batch Bound (3, then needs-human, #824 Q2 A) sits on QA's route into owner-review, and the ask Bound
// on the route back from an unclear reply (3, #771 Q3 A), so an unclear reply to the last batch is asked again, and a
// spent ask holds for a person.
async function runUnclearThirdBatch(t: Parameters<typeof repositoryFlow.repositoryFixture>[0], replies: string[]) {
  const third = reviewResponse('ok', { findings: [{ id: 'R3', ...minor('third minor') }] });
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
    ...repositoryFlow.buildPass(reviewResponse('ok', { findings: [minor('first minor')] })),
    ...applies(1),
    ...minorReview(2, 'R2', 'second minor'),
    ...applies(2),
    ...minorReview(3, 'R3', 'third minor'),
    ...Object.assign(
      {},
      ...replies.map((reply, index) =>
        reply === 'R3 fix'
          ? applies(index + 3)
          : {
              [call('apply-decisions', index + 3, 'fix')]: {
                files: {},
                response: unclearReply('The reply leaves out R3.'),
              },
              ...batchDecisions.leavesOpen(index + 1, third.findings),
            },
      ),
    ),
    [call('reviewer', 4, 'review')]: { files: {}, response: reviewResponse('ok') },
  });
  const { result } = await repositoryFlow.runAnswering(fixture, [
    answer('owner-review', 'apply', 'R1 fix'),
    answer('owner-review', 'apply', 'R2 fix'),
    ...replies.map((reply) => answer('owner-review', 'apply', reply)),
  ]);
  return { result, tail: exampleRun.visited(fixture).slice(-13) };
}

test('an unclear reply to the third batch is asked again and the clear one applied, not published', async (t) => {
  const { result, tail } = await runUnclearThirdBatch(t, ['R9 fix', 'R3 fix']);
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
  assert.deepEqual(tail, [
    'reply-unclear',
    'answer-owner',
    'owner-review',
    'apply-decisions',
    'reviewer',
    'ci-check',
    'size-qa',
    'qa',
    ...repositoryFlow.PASSED,
  ]);
});

test('a fourth unclear reply to the third batch holds the Ticket for a person', async (t) => {
  const { result, tail } = await runUnclearThirdBatch(t, ['R9 fix', 'R9 fix', 'R9 fix', 'R9 fix']);
  assert.equal(result.outcome, 'needs-human', JSON.stringify(result));
  assert.deepEqual(tail.slice(-4), ['owner-review', 'apply-decisions', 'reply-unclear', 'needs-human']);
});
