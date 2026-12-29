// gg work withdraw (#712): a person takes back their answer to a live Approval Request before gg run takes the
// Decision. The answer's comment stays on the Ticket, and the next gg run asks again (Q2 A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as terminal from '../../lib/terminal.ts';
import * as work from '../../lib/work.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as golden from '../support/golden.ts';
import * as outOfDateReads from '../support/out-of-date-reads.ts';
import * as pendingApproval from '../support/pending-approval.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const { APPROVED_LABEL, AWAIT_LABEL, OWNER, REJECTED_LABEL } = approvalFlow;
const { withdrawOptions, writesSince } = pendingApproval;
const IN_PROGRESS = 'gg:state:in-progress';

type Fixture = golden.GoldenFixture;
const changeRecord = (fixture: Fixture, change: Partial<record.ExecutionRecord>) =>
  record.save({ ...executionReads.loadTicket(fixture), ...change });

// Every way gg work withdraw refuses but the held lock and the missing State Database (below), each from an answered
// request: the change that makes it refuse, and what the refusal must name. A refusal path not listed is a gap.
const REFUSALS: { path: string; arrange: (fixture: Fixture) => unknown; names: string[] }[] = [
  {
    path: 'the Ticket has no Execution Record',
    arrange: (fixture) => caseDatabase.deleteRecord(fixture.commonDir, golden.TICKET),
    names: ['Ticket 15 has no live Approval Request'],
  },
  {
    path: 'the record has ended',
    arrange: (fixture) =>
      changeRecord(fixture, { state: 'needs-human', terminalReason: terminal.resolvedReason(15, OWNER) }),
    names: ['Ticket 15 has no live Approval Request', 'needs-human'],
  },
  {
    path: 'the record is active with an end gg has not finished',
    arrange: (fixture) => changeRecord(fixture, { terminalReason: terminal.resolvedReason(15, OWNER) }),
    names: ['Ticket 15 has no live Approval Request', 'gg run 15'],
  },
  {
    path: 'the record holds no Approval Request',
    arrange: (fixture) => changeRecord(fixture, { approvalRequest: null }),
    names: ['Ticket 15 has no live Approval Request'],
  },
  {
    path: "the request's comment is not posted yet",
    arrange: (fixture) =>
      changeRecord(fixture, {
        writeAheadLog: executionReads
          .loadTicket(fixture)
          .writeAheadLog.filter((entry) => !entry.actionMarker.includes(':ask.comment.')),
      }),
    names: ['Ticket 15 has no live Approval Request', 'request comment'],
  },
  {
    // As a withdrawal leaves it, so a second one is refused here too.
    path: 'the Await Label is not on the Ticket',
    arrange: (fixture) => fixture.gh.humanRemovesLabel(AWAIT_LABEL, OWNER),
    names: ['Ticket 15 has no live Approval Request', AWAIT_LABEL],
  },
  {
    path: 'the request has no answer',
    arrange: (fixture) => fixture.gh.humanRemovesLabel(REJECTED_LABEL, OWNER),
    names: ['Ticket 15', 'no answer'],
  },
  {
    path: "only another Vertex's Decide Label is on the Ticket",
    arrange: (fixture) => {
      fixture.gh.humanRemovesLabel(REJECTED_LABEL, OWNER);
      fixture.gh.humanAddsLabel('gg:decide:elsewhere:approved', OWNER);
    },
    names: ['Ticket 15', 'no answer'],
  },
  {
    // A recorded consumption is completed, never read again (request 3.5), though its label is still on.
    path: 'gg run has taken the Decision',
    arrange: (fixture) => pendingApproval.takeDecision(fixture, REJECTED_LABEL),
    names: ['Ticket 15', 'taken', 'gg run 15'],
  },
  ...pendingApproval.PERSONS_STATE_LABELS.map((label) => ({
    path: `a person set the ${label} label`,
    arrange: (fixture: Fixture) => fixture.gh.humanAddsLabel(label, OWNER),
    names: ['a person set', label],
  })),
];

for (const { path, arrange, names } of REFUSALS)
  test(`gg work withdraw refuses when ${path}, changing nothing`, async (t) => {
    const { fixture } = await pendingApproval.pending(t);
    fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
    await arrange(fixture);
    const labelsBefore = [...fixture.gh.labels].sort();
    const recordBefore = record.load(fixture.commonDir, 'ticket', golden.TICKET);
    const callsBefore = fixture.gh.calls.length;
    await assert.rejects(work.withdraw(withdrawOptions(fixture)), (refusal: Error) => {
      assert.deepEqual(
        names.filter((name) => !refusal.message.includes(name)),
        [],
        `the refusal names each of ${names.join(', ')}: ${refusal.message}`,
      );
      return true;
    });
    assert.deepEqual(writesSince(fixture.gh, callsBefore), [], 'nothing is written to GitHub');
    assert.deepEqual([...fixture.gh.labels].sort(), labelsBefore, "the Ticket's labels are as they were");
    assert.deepEqual(record.load(fixture.commonDir, 'ticket', golden.TICKET), recordBefore, 'the record is as it was');
  });

test('gg work withdraw refuses while the ticket lock is held, and the answer stands', async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  const held = await locks.tryAcquire(fixture.commonDir, `ticket-${golden.TICKET}`);
  assert.ok(held, 'the case holds the ticket lock');
  try {
    await assert.rejects(work.withdraw(withdrawOptions(fixture)), {
      message:
        'another process holds the ticket-15 lock, so Ticket 15 may be running; withdraw it once that process ends',
    });
  } finally {
    // Before the temp directory goes: Windows will not remove an open lock file.
    await locks.release(held);
  }
  assert.ok(fixture.gh.labels.has(REJECTED_LABEL));
});

// Only gg init creates the State Database (#150); the lock would leave its file behind.
test('gg work withdraw refuses a missing State Database before it takes the ticket lock', async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  const commonDir = tempDirectory.tempDirectory(t, 'gg-work-');
  await assert.rejects(work.withdraw({ ...withdrawOptions(fixture), commonDir }), {
    message: `no State Database at ${join(commonDir, 'gg', 'gg.db')}: run gg init`,
  });
  assert.equal(existsSync(join(commonDir, 'gg')), false, 'no gg directory: no lock file and no database');
});

test('gg work withdraw takes answer and request off in one write, and says what is next', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(IN_PROGRESS, OWNER);
  await work.approve({ ...options, outcome: 'rejected', replyFile: replyFile('Not yet.') });
  const commentsBefore = fixture.gh.comments.map(({ body }) => body);
  const callsBefore = fixture.gh.calls.length;
  const text = await work.withdraw(withdrawOptions(fixture));
  assert.equal(writesSince(fixture.gh, callsBefore).length, 1, 'one label update, and no comment');
  assert.deepEqual([...fixture.gh.labels], [IN_PROGRESS]);
  assert.deepEqual(
    fixture.gh.comments.map(({ body }) => body),
    commentsBefore,
    "the answer's comment stays on the Ticket",
  );
  assert.ok(text.startsWith(`gg work withdraw took back ${REJECTED_LABEL}`), text);
  assert.ok(text.includes('gg run 15'), `it names the command that asks again: ${text}`);
});

// GitHub matches label names in any case, and any Decide Label for the Vertex stops gg work approve, whoever added it
// and whatever it names.
test("gg work withdraw takes back every Decide Label for the request's Vertex, and no other's", async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel('GG:Decide:Approve:Approved', OWNER);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, fakeGh.HUMAN_LOGIN);
  fixture.gh.humanAddsLabel('gg:decide:approve:maybe', OWNER);
  fixture.gh.humanAddsLabel('gg:decide:elsewhere:approved', OWNER);
  fixture.gh.humanAddsLabel('bug', OWNER);
  fixture.gh.humanAddsLabel(IN_PROGRESS, OWNER);
  await work.withdraw(withdrawOptions(fixture));
  assert.deepEqual([...fixture.gh.labels].sort(), ['bug', 'gg:decide:elsewhere:approved', IN_PROGRESS]);
});

test('after gg work withdraw, gg run asks again and routes on the next answer and its reply alone', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  await work.approve({ ...options, outcome: 'rejected', replyFile: replyFile('Not yet.') });
  await work.withdraw(withdrawOptions(fixture));
  const asked = await approvalFlow.laterRun(fixture);
  assert.equal(asked.outcome, 'pending', 'the withdrawn answer routes nowhere');
  assert.equal(pendingApproval.decisionAt(fixture, 'approve'), undefined);
  assert.equal(approvalFlow.requestComments(fixture).length, 2, 'gg run asks again');
  await work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.') });
  const result = await approvalFlow.laterRun(fixture);
  assert.equal(result.outcome, 'ready-for-qa', 'approved routes on to publish');
  assert.deepEqual(pendingApproval.decisionAt(fixture, 'approve'), {
    decision: { outcome: 'approved', actor: fakeGh.GG_LOGIN, reply: 'Ship it.' },
  });
});

test('gg work withdraw whose label update fails says so, and the answer stands', async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(APPROVED_LABEL, OWNER);
  fixture.gh.fail({ matches: (args) => args[0] === 'issue' && args.includes(APPROVED_LABEL), status: 502 });
  await assert.rejects(work.withdraw(withdrawOptions(fixture)), /label update .* failed: /);
  assert.deepEqual([...fixture.gh.labels].sort(), [AWAIT_LABEL, APPROVED_LABEL]);
});

// A gg run on GitHub's out-of-date answer would take the answer just withdrawn, so withdraw waits as
// gg work resume does (#663).
test("gg work withdraw waits while the first 3 of GitHub's reads still show the answer", async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  const watched = outOfDateReads.answer(fixture, { stale: 3 });
  const text = await work.withdraw(withdrawOptions(fixture));
  assert.ok(text.includes(REJECTED_LABEL), text);
  assert.deepEqual(watched.waits, [1000, 2000, 4000], 'it waits on the clock between its reads, and no longer');
});

test('gg work withdraw fails when GitHub still shows the answer at the end of the wait', async (t) => {
  const { fixture } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  const watched = outOfDateReads.answer(fixture, { stale: Infinity });
  await assert.rejects(work.withdraw(withdrawOptions(fixture)), (err: Error) => {
    assert.ok(err.message.includes(`GitHub still shows ${REJECTED_LABEL}`), err.message);
    assert.ok(err.message.includes('7 s after gg removed it'), err.message);
    return true;
  });
  assert.deepEqual(watched.waits, [1000, 2000, 4000]);
});
