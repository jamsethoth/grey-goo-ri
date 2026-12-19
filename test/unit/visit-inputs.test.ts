import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as record from '../../lib/record.ts';
import type * as inputs from '../../lib/validate/inputs.ts';
import type * as visit from '../../lib/visit.ts';
import * as visitInputs from '../../lib/visit-inputs.ts';

// A reviewer that reads the owner's latest Decision once, as the clarify and reviewer Vertices do (#747, Q1 A).
const REPLY: Record<string, inputs.ResolvedInput> = {
  reply: { from: ['owner-review.ask.decision'], optional: true, once: true },
};
const ABSENT = { value: null, vertex: null, visit: null, action: null, absent: true };

const output = (vertex: string, visitNumber: number, action: string, value: visit.ActionOutputValue) => ({
  vertex,
  visit: visitNumber,
  action,
  value,
});
const review = (ids: string[]) => ({ response: { forOwner: ids.map((id) => ({ id, text: `item ${id}` })) } });
const decision = (reply: string) => ({ decision: { outcome: reply, actor: 'owner', reply } });

// An Execution Record with `outputs` in Visit order, entering `vertex`'s Visit `visitNumber`.
function entering(outputs: visit.ActionOutput[], vertex: string, visitNumber: number) {
  const executionRecord = record.createExecutionRecord({
    commonDir: 'common',
    repository: 'o/r',
    ticket: 747,
    flow: { name: 'default', entry: 'reviewer' },
    configHash: 'abc123',
    run: 'run-1',
    worktree: 'worktree',
    branch: 'ticket/747',
    base: 'main',
  });
  executionRecord.outputs = outputs;
  executionRecord.visits.set(vertex, visitNumber);
  return executionRecord;
}

test("an input marked once reaches its Vertex's first Visit after the Decision, and is absent at the next", () => {
  // reviewer Visit 1 and qa raised the batch R1 to R3, which the owner accepted; reviewer Visit 2 then raised R4.
  const batch = [
    output('reviewer', 1, 'review', review(['R1', 'R2'])),
    output('qa', 1, 'qa', review(['R3'])),
    output('owner-review', 1, 'ask', decision('accept')),
  ];
  const afterNewItem = [
    ...batch,
    output('reviewer', 2, 'review', review(['R1', 'R2', 'R4'])),
    output('implementer-fix', 1, 'fix', { response: {} }),
  ];

  assert.deepEqual(visitInputs.resolveInputs(entering(batch, 'reviewer', 2), 'reviewer', REPLY).reply, {
    value: { outcome: 'accept', actor: 'owner', reply: 'accept' },
    vertex: 'owner-review',
    visit: 1,
    action: 'ask',
    absent: false,
  });
  assert.deepEqual(visitInputs.resolveInputs(entering(afterNewItem, 'reviewer', 3), 'reviewer', REPLY).reply, ABSENT);
});

test('a Decision made after its Vertex last read one reaches an input marked once at one Visit only', () => {
  const answeredTwice = [
    output('reviewer', 1, 'review', review(['R1'])),
    output('owner-review', 1, 'ask', decision('apply')),
    output('reviewer', 2, 'review', review(['R2'])),
    output('owner-review', 2, 'ask', decision('accept')),
  ];
  const reviewedAgain = [...answeredTwice, output('reviewer', 3, 'review', review(['R3']))];

  assert.deepEqual(visitInputs.resolveInputs(entering(answeredTwice, 'reviewer', 3), 'reviewer', REPLY).reply, {
    value: { outcome: 'accept', actor: 'owner', reply: 'accept' },
    vertex: 'owner-review',
    visit: 2,
    action: 'ask',
    absent: false,
  });
  assert.deepEqual(visitInputs.resolveInputs(entering(reviewedAgain, 'reviewer', 4), 'reviewer', REPLY).reply, ABSENT);
});

test('a Vertex that reads its own response once keeps it after a later Action of the Visit that made it', () => {
  const ownResponse: Record<string, inputs.ResolvedInput> = {
    previous: { from: ['v.agent.response'], optional: true, once: true },
  };
  const visitOne = [
    output('v', 1, 'agent', { response: { summary: 'first' } }),
    output('v', 1, 'check', { evidence: { command: 'test', output: '' } }),
  ];

  assert.deepEqual(visitInputs.resolveInputs(entering(visitOne, 'v', 2), 'v', ownResponse).previous, {
    value: { summary: 'first' },
    vertex: 'v',
    visit: 1,
    action: 'agent',
    absent: false,
  });
});

// A test Flow whose owner-review Vertex reads the reviewer's and QA's outputs, so its Decision answers both.
const READS_REVIEWER_AND_QA = new Map([
  [
    'owner-review',
    {
      inputs: {
        items: { from: ['reviewer.review.response'], optional: false, once: false },
        qaItems: { from: ['qa.qa.response'], optional: false, once: false },
      },
    },
  ],
]);

test('an input marked once is absent once a Vertex its Decision read has a newer Visit', () => {
  // The owner accepted R1 to R3; a resume at QA then raised R5, and a fix routed to the reviewer.
  const qaAgain = [
    output('reviewer', 1, 'review', review(['R1', 'R2'])),
    output('qa', 1, 'qa', review(['R3'])),
    output('owner-review', 1, 'ask', decision('accept')),
    output('qa', 2, 'qa', review(['R5'])),
    output('implementer-fix', 1, 'fix', { response: {} }),
  ];

  const resolved = visitInputs.resolveInputs(
    entering(qaAgain, 'reviewer', 2),
    'reviewer',
    REPLY,
    READS_REVIEWER_AND_QA,
  );

  assert.deepEqual(resolved.reply, ABSENT);
});

test('an input marked once reaches the review after a Decision whose reply another Vertex applied', () => {
  const applied = [
    output('reviewer', 1, 'review', review(['R1'])),
    output('qa', 1, 'qa', review(['R2'])),
    output('owner-review', 1, 'ask', decision('apply')),
    output('apply-decisions', 1, 'fix', { response: {} }),
  ];

  const resolved = visitInputs.resolveInputs(
    entering(applied, 'reviewer', 2),
    'reviewer',
    REPLY,
    READS_REVIEWER_AND_QA,
  );

  assert.deepEqual(resolved.reply, {
    value: { outcome: 'apply', actor: 'owner', reply: 'apply' },
    vertex: 'owner-review',
    visit: 1,
    action: 'ask',
    absent: false,
  });
});

test('an input marked once still reaches the review after a review Visit that saved only its cleanup report', () => {
  // A review Visit whose Harness timed out, failed to log in or gave no readable answer reported nothing (D2 A).
  const failedReview = [
    output('reviewer', 1, 'review', review(['R1'])),
    output('owner-review', 1, 'ask', decision('accept')),
    output('reviewer', 2, 'review', { cleanup: { confirmed: true, survivors: [] } }),
  ];

  const resolved = visitInputs.resolveInputs(entering(failedReview, 'reviewer', 3), 'reviewer', REPLY);

  assert.deepEqual(resolved.reply, {
    value: { outcome: 'accept', actor: 'owner', reply: 'accept' },
    vertex: 'owner-review',
    visit: 1,
    action: 'ask',
    absent: false,
  });
});
