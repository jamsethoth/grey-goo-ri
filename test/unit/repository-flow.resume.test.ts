import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as run from '../../lib/run.ts';
import * as addSuite from '../support/add-suite.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as batchDecisions from '../support/batch-decisions.ts';
import * as exampleRun from '../support/example-run.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';
import * as runFixture from '../support/run-fixture.ts';

// This repository's own Flow (.agents/gg/) when a person merges main into a Ticket that has had a batch, and resumes it
// at `reviewer`, as the gg-answer skill does (#722).
const { call, choice, clarifyResponse, forOwner, qaAnswers, qaResponse, reviewResponse } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

type Responses = fakeHarness.ScriptedResponses;
const reviews = (visit: number, lists: batchDecisions.BatchLists) => ({
  [call('reviewer', visit, 'review')]: { files: {}, response: reviewResponse('ok', lists) },
});
// `gg run` over the fakes, with this repository's configuration, an owner who may decide and a QA that
// passes.
function ticketRun(t: TestContext, responses: Responses) {
  const fixture = runFixture.fixture(t, {
    responses: {
      [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
      ...repositoryFlow.buildPass(reviewResponse('ok')),
      ...qaAnswers(1, qaResponse('ok')),
      ...qaAnswers(2, qaResponse('ok')),
      ...responses,
    },
  });
  const { files, ...configured } = repositoryFlow.repositoryConfig();
  Object.assign(fixture.options.config.repository, configured);
  Object.assign(fixture.options.config.files, { repository: files });
  fixture.gh.permissions.set(approvalFlow.OWNER, 'write');
  const suite = exampleRun.requiresSuite({ worktree: fixture.worktree });
  const runShell: typeof suite.runShell = async (command, options) =>
    command.startsWith('node scripts/ci-gate.ts')
      ? { code: 0, output: 'passed', containment: 'job', cleanup: addSuite.CONFIRMED }
      : suite.runShell(command, options);
  fixture.options.deps.exec = { ...fixture.exec, ...suite, runShell };
  return fixture;
}
async function answered(fixture: runFixture.RunFixture, decision: string, reply: string) {
  fixture.gh.humanComments(reply, approvalFlow.OWNER);
  fixture.gh.humanAddsLabel(`gg:decide:owner-review:${decision}`, approvalFlow.OWNER);
  return run.runTarget(fixture.options);
}
// A merge of main pushed to the Ticket's branch, the gg run that stops a Ticket that waits, and gg work resume.
async function mergedAndResumed(fixture: runFixture.RunFixture, { waits = false, resumeNote = '' } = {}) {
  writeFileSync(join(fixture.worktree, 'FROM-MAIN.md'), 'main moved\n');
  fixture.fakeGit!.commit(fixture.worktree, 'Merge main');
  const { git } = fixture.options.deps;
  await git.push(fixture.worktree, runFixture.BRANCH, await git.headSha(fixture.worktree));
  if (waits) await run.runTarget(fixture.options);
  const printedFrom = fixture.logs.length;
  const resume = { vertex: 'reviewer', ...(resumeNote && { resumeNote }) };
  const [result] = await run.runTarget({ ...fixture.options, resume });
  return { result, printed: fixture.logs.slice(printedFrom).join('\n') };
}

const item = (id: string, text: string) => ({
  id,
  ...batchDecisions.decision(id, 'forOwner'),
  ...forOwner('question', text),
});
const NAN = item('R1', 'should add reject NaN?');
const STRINGS = item('R2', 'should add reject strings?');
const batchesIn = (text: string) => text.split('### gg: decisions for the owner').length - 1;

// #722: a dropped request has no Decision, so every batch since the last one was printed, the dropped one first.
test('a batch that a newer one replaced, with no Decision between, is not printed again', async (t) => {
  const fixture = ticketRun(t, { ...reviews(1, { items: [NAN] }), ...reviews(2, { items: [NAN, STRINGS] }) });
  await run.runTarget(fixture.options);
  const { result, printed } = await mergedAndResumed(fixture, { waits: true });
  assert.equal(result?.outcome, 'pending', JSON.stringify(result));
  assert.ok(printed.includes(STRINGS.text), `the newest batch is printed in:\n${printed}`);
  assert.equal(batchesIn(printed), 1, `one batch is printed in:\n${printed}`);
});

// #709 Q1 B, which #722 narrows: only a batch is replaced by a newer one; why the last reply did not fit still prints.
test('why a reply did not fit prints before the newest batch, without the batch that one replaced', async (t) => {
  const why = 'The reply leaves out R1.';
  const fixture = ticketRun(t, {
    ...reviews(1, { items: [NAN] }),
    [call('apply-decisions', 1, 'fix')]: { files: {}, response: repositoryFlow.unclearReply(why) },
    ...reviews(2, { items: [NAN, STRINGS] }),
  });
  await run.runTarget(fixture.options);
  await answered(fixture, 'apply', 'R1 as you like');
  const { result, printed } = await mergedAndResumed(fixture, { waits: true });
  assert.equal(result?.outcome, 'pending', JSON.stringify(result));
  const reasonAt = printed.indexOf(why);
  assert.ok(reasonAt >= 0 && reasonAt < printed.indexOf(STRINGS.text), `the reason, then the batch in:\n${printed}`);
  assert.equal(batchesIn(printed), 1, `one batch is printed in:\n${printed}`);
});

// #722 Q4 A: gg gives the latest Decision with no sign of what it answered, and QA none at all, so the Resume Note
// names the items an accept covered and each Brief says that it covers no other.
test('after an accept, the resumed review and QA read which items it answered and no other', async (t) => {
  const note = 'The owner accepted the batch as it is; that answers R1, R2 and A1.';
  const vague = choice('chose a plain function over a class');
  const fixture = ticketRun(t, {
    ...reviews(1, { items: [NAN, STRINGS] }),
    ...qaAnswers(1, qaResponse('ok', { choices: [vague] })),
    ...reviews(2, {
      settled: [NAN, STRINGS].map(({ id, text }) => ({ id, text, state: 'answered', why: 'The owner accepted it.' })),
    }),
    ...qaAnswers(
      2,
      qaResponse('ok', { settled: [{ id: 'A1', text: vague.text, state: 'answered', why: 'The owner accepted it.' }] }),
    ),
  });
  await run.runTarget(fixture.options);
  await answered(fixture, 'accept', 'Accept');
  const { result } = await mergedAndResumed(fixture, { resumeNote: note });
  assert.equal(result?.outcome, 'ready-for-qa', JSON.stringify(result));
  const unread = ['reviewer', 'qa'].flatMap((vertex) => {
    const brief = exampleRun.briefOf(fixture, vertex, 2).replace(/\s+/g, ' ');
    return [note, 'an accept answers only the items a Resume Note names']
      .filter((words) => !brief.toLowerCase().includes(words.toLowerCase()))
      .map((words) => `${vertex}: ${words}`);
  });
  assert.deepEqual(unread, []);
});
