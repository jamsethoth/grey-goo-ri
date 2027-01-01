import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as record from '../../lib/record.ts';
import type * as inputs from '../../lib/validate/inputs.ts';
import type * as visit from '../../lib/visit.ts';
import * as visitInputs from '../../lib/visit-inputs.ts';
import * as visitScope from '../../lib/visit-scope.ts';
import * as startedCall from '../support/started-call.ts';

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

// A step that asks about QA's open items, which stay open until either step that carries out an answer commits (#799,
// Q1 B).
const OPEN_ITEMS: Record<string, inputs.ResolvedInput> = {
  items: {
    from: ['qa.qa.response.forOwner'],
    optional: true,
    once: false,
    until: ['owner-apply.commit', 'apply-decisions.commit'],
  },
};
const commit = (files: string[]) => ({ files });

test('an input with until keeps its value past every other output, and is absent once a named one is newer', () => {
  const stillOpen = [
    output('qa', 1, 'qa', review(['A1'])),
    output('implementer-fix', 1, 'commit', commit(['lib/add.ts'])),
    output('reviewer', 2, 'review', review(['R1'])),
    output('owner-fix', 1, 'ask', decision('unclear')),
    // The reply was unclear, so owner-apply stopped before its commit.
    output('owner-apply', 1, 'fix', { response: {} }),
  ];
  const carriedOut = [
    ...stillOpen,
    output('owner-apply', 2, 'fix', { response: {} }),
    output('owner-apply', 2, 'commit', commit(['lib/add.ts'])),
  ];

  assert.deepEqual(visitInputs.resolveInputs(entering(stillOpen, 'owner-fix', 2), 'owner-fix', OPEN_ITEMS).items, {
    value: [{ id: 'A1', text: 'item A1' }],
    vertex: 'qa',
    visit: 1,
    action: 'qa',
    absent: false,
  });
  assert.deepEqual(
    visitInputs.resolveInputs(entering(carriedOut, 'owner-fix', 2), 'owner-fix', OPEN_ITEMS).items,
    ABSENT,
  );
});

test('any one of the Action outputs until names ends the value, a commit of no file included', () => {
  const carriedOut = [
    output('qa', 1, 'qa', review(['A1'])),
    output('apply-decisions', 1, 'commit', commit([])),
    output('reviewer', 2, 'review', review([])),
  ];

  const resolved = visitInputs.resolveInputs(entering(carriedOut, 'owner-fix', 1), 'owner-fix', OPEN_ITEMS);

  assert.deepEqual(resolved.items, ABSENT);
});

test('a value made after the output that ended the last one is read until the next', () => {
  const raisedAgain = [
    output('qa', 1, 'qa', review(['A1'])),
    output('owner-apply', 1, 'commit', commit(['lib/add.ts'])),
    output('qa', 2, 'qa', review(['A2'])),
  ];
  const carriedOutAgain = [...raisedAgain, output('owner-apply', 2, 'commit', commit(['lib/add.ts']))];

  assert.deepEqual(visitInputs.resolveInputs(entering(raisedAgain, 'owner-fix', 1), 'owner-fix', OPEN_ITEMS).items, {
    value: [{ id: 'A2', text: 'item A2' }],
    vertex: 'qa',
    visit: 2,
    action: 'qa',
    absent: false,
  });
  assert.deepEqual(
    visitInputs.resolveInputs(entering(carriedOutAgain, 'owner-fix', 1), 'owner-fix', OPEN_ITEMS).items,
    ABSENT,
  );
});

test("an agent Action until names ends the value by its response, not by a failed call's cleanup report", () => {
  // A Harness that timed out or failed to log in reported nothing (#747, D2 A).
  const untilFixed: Record<string, inputs.ResolvedInput> = {
    items: { from: ['qa.qa.response.forOwner'], optional: true, once: false, until: ['implementer-fix.fix'] },
  };
  const failedFix = [
    output('qa', 1, 'qa', review(['A1'])),
    output('implementer-fix', 1, 'fix', { cleanup: { confirmed: true, survivors: [] } }),
  ];
  const fixed = [...failedFix, output('implementer-fix', 2, 'fix', { response: {} })];

  assert.deepEqual(visitInputs.resolveInputs(entering(failedFix, 'reviewer', 2), 'reviewer', untilFixed).items, {
    value: [{ id: 'A1', text: 'item A1' }],
    vertex: 'qa',
    visit: 1,
    action: 'qa',
    absent: false,
  });
  assert.deepEqual(visitInputs.resolveInputs(entering(fixed, 'reviewer', 2), 'reviewer', untilFixed).items, ABSENT);
});

test('an input with both once and until is absent once either ends it', () => {
  const both: Record<string, inputs.ResolvedInput> = {
    items: { from: ['qa.qa.response.forOwner'], optional: true, once: true, until: ['owner-apply.commit'] },
  };
  const readOnce = [output('qa', 1, 'qa', review(['A1'])), output('owner-fix', 1, 'ask', decision('unclear'))];
  const carriedOut = [
    output('qa', 1, 'qa', review(['A1'])),
    output('owner-apply', 1, 'commit', commit(['lib/add.ts'])),
  ];

  assert.deepEqual(visitInputs.resolveInputs(entering(readOnce, 'owner-fix', 2), 'owner-fix', both).items, ABSENT);
  assert.deepEqual(visitInputs.resolveInputs(entering(carriedOut, 'owner-fix', 1), 'owner-fix', both).items, ABSENT);
});

// make's Visit 1 as gg records it: the outputs of each of `passes` in turn, an Action named again replacing its own.
function recorded(passes: [action: string, value: visit.ActionOutputValue][]) {
  const executionRecord = entering([], 'read', 1);
  for (const [action, value] of passes)
    visitScope.recordOutput(executionRecord, { vertex: 'make', visit: 1, action, recovery: 0 }, value);
  return executionRecord;
}
const FIRST_ANSWER_FAILS: [string, visit.ActionOutputValue][] = [
  ['make', { response: { text: 'old' } }],
  ['test', { output: 'not ok 1' }],
];

test("until ends a recovery pass's answer when its Check reports again, not by the failure before the pass", () => {
  const untilChecked: Record<string, inputs.ResolvedInput> = {
    answer: { from: ['make.make.response.text'], optional: true, once: false, until: ['make.test'] },
  };
  const answerAfter = (...passes: [string, visit.ActionOutputValue][]) =>
    visitInputs.resolveInputs(recorded([...FIRST_ANSWER_FAILS, ...passes]), 'read', untilChecked).answer;

  // An Integrity Violation stopped the recovery pass, so the Check did not run again.
  assert.deepEqual(answerAfter(['make', { response: { text: 'new' } }]), {
    value: 'new',
    vertex: 'make',
    visit: 1,
    action: 'make',
    absent: false,
  });
  assert.deepEqual(
    answerAfter(['make', { response: { text: 'new' } }], ['test', { evidence: { command: 'test', output: 'ok 1' } }]),
    ABSENT,
  );
  // A recovery pass whose call failed saves only its cleanup report, so the answer is the one the Check failed.
  assert.deepEqual(answerAfter(['make', { cleanup: { confirmed: true, survivors: [] } }]), ABSENT);
});

test("an input from two Actions of one Vertex reads a recovery pass's answer over the failed Check before it", () => {
  const latest: Record<string, inputs.ResolvedInput> = {
    latest: { from: ['make.make.response.text', 'make.test.output'], optional: true, once: false },
  };

  const executionRecord = recorded([...FIRST_ANSWER_FAILS, ['make', { response: { text: 'new' } }]]);

  assert.equal(visitInputs.resolveInputs(executionRecord, 'read', latest).latest?.value, 'new');
});

// A Vertex that reads which commit the last review started from (#785, Q3 C).
const LAST_READ: Record<string, inputs.ResolvedInput> = {
  lastRead: { from: ['reviewer.review.startCommit'], optional: true, once: false },
};
const reviewCall = (visitNumber: number, head: string, attempt = 1) =>
  startedCall.startedCall({ vertex: 'reviewer', visit: visitNumber, action: 'review', attempt }, head);
const fixCall = startedCall.startedCall({ vertex: 'implementer-fix', visit: 1, action: 'fix' }, 'fix-start');

test("an input reads the commit an Agent's call started from, the latest answered Visit's", () => {
  const executionRecord = entering(
    [
      output('reviewer', 1, 'review', review(['R1'])),
      output('implementer-fix', 1, 'fix', { response: {} }),
      output('reviewer', 2, 'review', review(['R2'])),
    ],
    'reviewer',
    3,
  );
  executionRecord.writeAheadLog = [reviewCall(1, 'first'), fixCall, reviewCall(2, 'second')];

  assert.deepEqual(visitInputs.resolveInputs(executionRecord, 'reviewer', LAST_READ).lastRead, {
    value: 'second',
    vertex: 'reviewer',
    visit: 2,
    action: 'review',
    absent: false,
  });
});

test('a Visit whose call gave no answer has no start commit, so the answered Visit before it is read', () => {
  const executionRecord = entering(
    [
      output('reviewer', 1, 'review', review(['R1'])),
      output('reviewer', 2, 'review', { cleanup: { confirmed: true, survivors: [] } }),
    ],
    'reviewer',
    3,
  );
  executionRecord.writeAheadLog = [reviewCall(1, 'first'), reviewCall(2, 'second')];

  assert.deepEqual(visitInputs.resolveInputs(executionRecord, 'reviewer', LAST_READ).lastRead, {
    value: 'first',
    vertex: 'reviewer',
    visit: 1,
    action: 'review',
    absent: false,
  });
});

test('a call made again in one Visit gives the commit its last Attempt started from', () => {
  const executionRecord = entering([output('reviewer', 1, 'review', review(['R1']))], 'reviewer', 2);
  executionRecord.writeAheadLog = [reviewCall(1, 'interrupted'), reviewCall(1, 'answered', 2)];

  assert.equal(visitInputs.resolveInputs(executionRecord, 'reviewer', LAST_READ).lastRead?.value, 'answered');
});
