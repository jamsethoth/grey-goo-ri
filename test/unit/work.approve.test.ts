// gg work approve (#708): a person's answer to a live Approval Request, posted as their comment and Decide Label, which
// the next gg run reads as it reads one added on GitHub (ADR 0003).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as approvalAnswer from '../../lib/approval-answer.ts';
import type * as approval from '../../lib/approval.ts';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as terminal from '../../lib/terminal.ts';
import * as work from '../../lib/work.ts';
import * as approvalFlow from '../support/approval-flow.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as exampleRun from '../support/example-run.ts';
import * as executionReads from '../support/execution-reads.ts';
import * as fakeGh from '../support/fake-gh.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import * as outOfDateReads from '../support/out-of-date-reads.ts';
import * as pendingApproval from '../support/pending-approval.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

const { APPROVED_LABEL, AWAIT_LABEL, OWNER, REJECTED_LABEL } = approvalFlow;
type Pending = Awaited<ReturnType<typeof pendingApproval.pending>>;

// The saved record with `change` made to it, as a later Run would have left it.
const changeRecord = ({ fixture }: Pending, change: Partial<record.ExecutionRecord>) =>
  record.save({ ...executionReads.loadTicket(fixture), ...change });

// Every way gg work approve refuses (#708 Clarify), each from the waiting Ticket `pending` builds: the change that
// makes it refuse, the outcome and reply given, and what the refusal must name. A refusal path not listed is a gap.
const REFUSALS: {
  path: string;
  outcome: string;
  reply?: (pending: Pending) => string;
  arrange?: (pending: Pending) => unknown;
  names: string[];
}[] = [
  {
    path: 'the Ticket has no Execution Record',
    outcome: 'approved',
    arrange: ({ fixture }) => caseDatabase.deleteRecord(fixture.commonDir, golden.TICKET),
    names: ['Ticket 15 has no live Approval Request'],
  },
  {
    path: 'the record has ended',
    outcome: 'approved',
    arrange: (pending) =>
      changeRecord(pending, { state: 'needs-human', terminalReason: terminal.resolvedReason(15, OWNER) }),
    names: ['Ticket 15 has no live Approval Request', 'needs-human', 'approved', 'rejected'],
  },
  {
    path: 'the record is active with an end gg has not finished',
    outcome: 'approved',
    arrange: (pending) => changeRecord(pending, { terminalReason: terminal.resolvedReason(15, OWNER) }),
    names: ['Ticket 15 has no live Approval Request', 'approved', 'rejected'],
  },
  {
    path: 'the record holds no Approval Request',
    outcome: 'approved',
    arrange: (pending) => changeRecord(pending, { approvalRequest: null }),
    names: ['Ticket 15 has no live Approval Request'],
  },
  {
    // A Run that stopped after the Await Label and before the request comment (#708 review): no comment, no log entry.
    path: "the request's comment is not posted yet",
    outcome: 'approved',
    arrange: (pending) =>
      changeRecord(pending, {
        writeAheadLog: executionReads
          .loadTicket(pending.fixture)
          .writeAheadLog.filter((entry) => !entry.actionMarker.includes(':ask.comment.')),
      }),
    names: ['Ticket 15 has no live Approval Request', 'request comment', 'approved', 'rejected'],
  },
  {
    path: 'the Await Label is not on the Ticket',
    outcome: 'approved',
    arrange: ({ fixture }) => fixture.gh.humanRemovesLabel(AWAIT_LABEL, OWNER),
    names: ['Ticket 15 has no live Approval Request', AWAIT_LABEL, 'approved', 'rejected'],
  },
  {
    path: 'the request does not declare the outcome',
    outcome: 'maybe',
    names: ['maybe is not an outcome', 'approved', 'rejected'],
  },
  {
    path: 'a Decide Label already answers the request',
    outcome: 'rejected',
    arrange: ({ fixture }) => fixture.gh.humanAddsLabel(APPROVED_LABEL, OWNER),
    names: [APPROVED_LABEL, "already answers Ticket 15's request", 'approved', 'rejected'],
  },
  {
    path: 'a Decide Label already answers the request, and the outcome is not declared',
    outcome: 'maybe',
    arrange: ({ fixture }) => fixture.gh.humanAddsLabel(APPROVED_LABEL, OWNER),
    names: [APPROVED_LABEL, "already answers Ticket 15's request", 'approved', 'rejected'],
  },
  {
    path: 'the reply file is blank',
    outcome: 'approved',
    reply: (pending) => pending.replyFile(' \n'),
    names: ['--reply-file'],
  },
  {
    path: 'the reply file cannot be read',
    outcome: 'approved',
    reply: (pending) => pending.missingFile,
    names: ['no-answer.md'],
  },
  ...pendingApproval.PERSONS_STATE_LABELS.map((label) => ({
    path: `a person set the ${label} label`,
    outcome: 'approved',
    arrange: ({ fixture }: Pending) => fixture.gh.humanAddsLabel(label, OWNER),
    names: ['a person set', label, 'approved', 'rejected'],
  })),
  {
    // Told that the request is already answered, the gg-answer skill would run gg on the person's Ticket (#718).
    path: 'a person set a State Label and a Decide Label already answers the request',
    outcome: 'approved',
    arrange: ({ fixture }) => {
      fixture.gh.humanAddsLabel(APPROVED_LABEL, OWNER);
      fixture.gh.humanAddsLabel('gg:state:done', OWNER);
    },
    names: ['a person set', 'gg:state:done', 'approved', 'rejected'],
  },
  {
    path: 'a person set a State Label and took the Await Label off',
    outcome: 'approved',
    arrange: ({ fixture }) => {
      fixture.gh.humanRemovesLabel(AWAIT_LABEL, OWNER);
      fixture.gh.humanAddsLabel('gg:state:done', OWNER);
    },
    names: ['a person set', 'gg:state:done', 'approved', 'rejected'],
  },
];

for (const { path, outcome, reply, arrange, names } of REFUSALS)
  test(`gg work approve refuses when ${path}, posting no comment and no label`, async (t) => {
    const pending = await pendingApproval.pending(t);
    const { fixture, options } = pending;
    arrange?.(pending);
    const labelsBefore = [...fixture.gh.labels].sort();
    const callsBefore = fixture.gh.calls.length;
    // A reply that would be posted, unless the path is the reply's own, so a comment posted before a refusal shows.
    const replyFile = reply ? reply(pending) : pending.replyFile('Ship it.');
    await assert.rejects(work.approve({ ...options, outcome, replyFile }), (refusal: Error) => {
      assert.deepEqual(
        names.filter((name) => !refusal.message.includes(name)),
        [],
        `the refusal names each of ${names.join(', ')}: ${refusal.message}`,
      );
      return true;
    });
    assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), [], 'nothing is written to GitHub');
    assert.deepEqual([...fixture.gh.labels].sort(), labelsBefore, "the Ticket's labels are as they were");
  });

// #712: --replace checks the new answer before it takes the old one back, so on a request already answered it refuses
// for every reason above but the answer it replaces, and the old answer stands.
const REPLACE_REFUSALS: typeof REFUSALS = [
  ...REFUSALS.filter(({ path }) => !path.startsWith('a Decide Label already answers')),
  {
    path: 'gg run has taken the old answer',
    outcome: 'approved',
    arrange: ({ fixture }) => pendingApproval.takeDecision(fixture, REJECTED_LABEL),
    names: ['Ticket 15', 'taken', 'gg run 15'],
  },
];

for (const { path, outcome, reply, arrange, names } of REPLACE_REFUSALS)
  test(`gg work approve --replace refuses when ${path}, leaving the old answer and running nothing`, async (t) => {
    const pending = await pendingApproval.pending(t);
    const { fixture, options } = pending;
    fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
    await arrange?.(pending);
    const labelsBefore = [...fixture.gh.labels].sort();
    const callsBefore = fixture.gh.calls.length;
    const replyFile = reply ? reply(pending) : pending.replyFile('Ship it.');
    const { runs, replace } = pendingApproval.replacing(fixture);
    await assert.rejects(work.approve({ ...options, outcome, replyFile, replace }), (refusal: Error) => {
      assert.deepEqual(
        names.filter((name) => !refusal.message.includes(name)),
        [],
        `the refusal names each of ${names.join(', ')}: ${refusal.message}`,
      );
      return true;
    });
    assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), [], 'nothing is written to GitHub');
    assert.deepEqual([...fixture.gh.labels].sort(), labelsBefore, 'the old answer stands');
    assert.deepEqual(runs, [], 'gg run is not started');
  });

test('gg work approve --replace refuses while the ticket lock is held, and the old answer stands', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  const callsBefore = fixture.gh.calls.length;
  const { runs, replace } = pendingApproval.replacing(fixture);
  const held = await locks.tryAcquire(fixture.commonDir, 'ticket-15');
  assert.ok(held, 'the case holds the ticket lock');
  try {
    await assert.rejects(work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.'), replace }), {
      message:
        'another process holds the ticket-15 lock, so Ticket 15 may be running; answer it once that process ends',
    });
  } finally {
    // Before the temp directory goes: Windows will not remove an open lock file.
    await locks.release(held);
  }
  assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), []);
  assert.deepEqual(runs, [], 'gg run is not started');
});

// The way out of a wrong answer, for the owner's session to follow (#712 Q1 C).
test('the refusal of a second answer names the commands that take the first back or replace it', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(APPROVED_LABEL, OWNER);
  await assert.rejects(work.approve({ ...options, outcome: 'rejected' }), (refusal: Error) => {
    assert.ok(refusal.message.includes('gg work withdraw 15'), refusal.message);
    assert.ok(refusal.message.includes('--replace'), refusal.message);
    return true;
  });
});

// GitHub matches label names in any case, and a missing State Label says nothing of a person's (#718).
test('gg work approve answers a Ticket whose in-progress label is in another letter case', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  fixture.gh.labels.delete('gg:state:in-progress');
  fixture.gh.humanAddsLabel('GG:State:In-Progress', OWNER);
  await work.approve({ ...options, outcome: 'approved' });
  assert.ok(fixture.gh.labels.has(APPROVED_LABEL));
});

test('gg work approve answers a Ticket that carries no State Label', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  fixture.gh.humanRemovesLabel('gg:state:in-progress', OWNER);
  assert.deepEqual([...fixture.gh.labels], [AWAIT_LABEL]);
  await work.approve({ ...options, outcome: 'approved' });
  assert.ok(fixture.gh.labels.has(APPROVED_LABEL));
});

// gg reads the comments when it takes the label, so the comment goes first (#708 Clarify).
test("gg work approve posts the reply file's text as a comment, then adds the outcome's Decide Label", async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  const callsBefore = fixture.gh.calls.length;
  const text = await work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.') });
  const [posted, ...others] = pendingApproval.writesSince(fixture.gh, callsBefore);
  assert.match(posted ?? '', /issues\/15\/comments/, 'the comment is the first write');
  assert.deepEqual(others, [`issue edit 15 --add-label ${APPROVED_LABEL}`], 'then the label, alone');
  assert.equal(fixture.gh.comments.at(-1)?.body, 'Ship it.');
  assert.ok(fixture.gh.labels.has(APPROVED_LABEL));
  assert.match(text, /issuecomment-\d+/, 'it prints the comment it posted');
  assert.ok(text.includes(APPROVED_LABEL), `it prints the label it added: ${text}`);
});

// gg cuts the comments it writes at 262,144 bytes; the owner's own words are GitHub's to refuse (#774 Q4 A).
test("gg work approve posts the owner's reply whole, past the limit gg's own comments are cut to (#774)", async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  const reply = 'My answer. '.repeat(30_000).trim();
  await work.approve({ ...options, outcome: 'approved', replyFile: replyFile(reply) });
  assert.ok(fixture.gh.comments.at(-1)?.body === reply, 'the reply is posted as it was given');
});

// The owner's own comment on GitHub can already be the whole answer (#708 Q2 A).
test('gg work approve with no reply file adds only the Decide Label', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  const callsBefore = fixture.gh.calls.length;
  const text = await work.approve({ ...options, outcome: 'rejected', replyFile: undefined });
  assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), [
    `issue edit 15 --add-label ${REJECTED_LABEL}`,
  ]);
  assert.ok(text.includes(REJECTED_LABEL), `it prints the label it added: ${text}`);
});

test('the next gg run routes on the Decision gg work approve gave, with the reply file as its reply', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  await work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.') });
  const result = await approvalFlow.laterRun(fixture);
  assert.equal(result.outcome, 'ready-for-qa', 'approved routes on to publish');
  const output = executionReads
    .loadTicket(fixture)
    .outputs.find((each) => each.vertex === 'approve' && each.action === 'ask');
  assert.deepEqual(output?.value, { decision: { outcome: 'approved', actor: fakeGh.GG_LOGIN, reply: 'Ship it.' } });
});

// #712 Q1 C, Q2 A: the old answer is taken back, gg run asks again, and the new answer goes to the new request, so the
// old answer's comment, which comes before it, is no part of the reply.
test('after gg work approve --replace, the next gg run routes on the new answer and its reply alone', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  await work.approve({ ...options, outcome: 'rejected', replyFile: replyFile('Not yet.') });
  const { runs, replace } = pendingApproval.replacing(fixture);
  await work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.'), replace });
  assert.deepEqual(runs, ['pending'], 'one gg run asks again, and takes no Decision');
  const result = await approvalFlow.laterRun(fixture);
  assert.equal(result.outcome, 'ready-for-qa', 'approved routes on to publish');
  assert.deepEqual(pendingApproval.decisionAt(fixture, 'approve'), {
    decision: { outcome: 'approved', actor: fakeGh.GG_LOGIN, reply: 'Ship it.' },
  });
});

test('gg work approve --replace prints the answer it took back, the new request and the new label', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  await work.approve({ ...options, outcome: 'rejected' });
  const { replace } = pendingApproval.replacing(fixture);
  const text = await work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.'), replace });
  assert.ok(text.includes(REJECTED_LABEL), text);
  assert.ok(text.includes(':approve:1:2'), `it names the request it answered: ${text}`);
  assert.ok(text.includes(APPROVED_LABEL), text);
});

// gg run may have taken the old answer and asked again since, and the owner has not read that request.
test('gg work approve --replace of a request with no answer refuses, and writes nothing', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  const callsBefore = fixture.gh.calls.length;
  const { runs, replace } = pendingApproval.replacing(fixture);
  await assert.rejects(
    work.approve({ ...options, outcome: 'approved', replace }),
    /Ticket 15 has no answer to replace/,
  );
  assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), []);
  assert.deepEqual(runs, []);
});

// #712: the owner answered what the first request covered, so a Ticket that changed since is theirs to read again. Each
// input the Approval Digest covers, changed after the request, and what the refusal names: gg run holds a Ticket
// whose branch moved, and asks again for the others.
const DIGEST_CHANGES: Record<
  keyof approval.DigestInput,
  { change: (fixture: golden.GoldenFixture) => pendingApproval.Changes; names: string[] }
> = {
  head: {
    change: (fixture) => {
      fixture.fakeGit!.commit(fixture.worktree, 'a human commit');
      return {};
    },
    names: ['it is held'],
  },
  body: {
    change: ({ options }) => ({ ticket: { ...options.ticket, body: 'The body, edited.' } }),
    names: ['changed since', ':approve:1:2'],
  },
  configHash: {
    change: ({ options }) => ({ pinned: { ...options.pinned, hash: 'another-hash' } }),
    names: ['changed since', ':approve:1:2'],
  },
};

for (const [input, { change, names }] of Object.entries(DIGEST_CHANGES))
  test(`gg work approve --replace gives no answer to a Ticket whose ${input} changed since the request`, async (t) => {
    const { fixture, options, replyFile } = await pendingApproval.pending(t);
    fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
    const { replace } = pendingApproval.replacing(fixture, change(fixture));
    await assert.rejects(
      work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.'), replace }),
      (err: Error) => {
        assert.deepEqual(
          [...names, `took back ${REJECTED_LABEL}`].filter((name) => !err.message.includes(name)),
          [],
          err.message,
        );
        return true;
      },
    );
    assert.equal(fixture.gh.labels.has(APPROVED_LABEL), false, 'the new answer is not given');
    const replies = fixture.gh.comments.filter(({ body }) => body === 'Ship it.');
    assert.deepEqual(replies, [], 'the new reply is not posted');
  });

// #712's accepted cost: once the old answer is gone a failure leaves none, so it says so.
test('gg work approve --replace whose gg run throws says the old answer is gone', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  const { replace } = pendingApproval.replacing(fixture);
  const run = async () => {
    throw new Error('gg run could not start');
  };
  await assert.rejects(
    work.approve({
      ...options,
      outcome: 'approved',
      replyFile: replyFile('Ship it.'),
      replace: { ...replace, run },
    }),
    (err: Error) => {
      assert.ok(err.message.includes('gg run could not start'), err.message);
      assert.ok(err.message.includes(`took back ${REJECTED_LABEL}`), err.message);
      return true;
    },
  );
  assert.deepEqual([...fixture.gh.labels], [], 'no answer stands');
});

test('gg work approve --replace whose gg run ends the Ticket says so, and gives no answer', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  fixture.gh.fail({ matches: (args) => fakeGh.isCommentPost(args), status: 422 });
  const { runs, replace } = pendingApproval.replacing(fixture);
  await assert.rejects(
    work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.'), replace }),
    (err: Error) => {
      assert.match(err.message, /Ticket 15 has no live Approval Request: it is fault/, err.message);
      assert.ok(err.message.includes(`took back ${REJECTED_LABEL}`), err.message);
      return true;
    },
  );
  assert.deepEqual(runs, ['needs-human']);
  assert.equal(fixture.gh.labels.has(APPROVED_LABEL), false);
});

// A gg run on GitHub's out-of-date answer (#663) would take the answer just withdrawn, so none starts.
test('gg work approve --replace starts no gg run while GitHub still shows the old answer', async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.humanAddsLabel(REJECTED_LABEL, OWNER);
  outOfDateReads.answer(fixture, { stale: Infinity });
  const { runs, replace } = pendingApproval.replacing(fixture);
  await assert.rejects(
    work.approve({
      ...options,
      gh: fixture.options.deps.gh,
      outcome: 'approved',
      replyFile: replyFile('Ship it.'),
      replace,
    }),
    /GitHub still shows gg:decide:approve:rejected/,
  );
  assert.deepEqual(runs, []);
  assert.equal(fixture.gh.labels.has(APPROVED_LABEL), false);
});

// The comment has landed, so a rerun would post it twice: the person adds the label by hand instead (#708 Clarify).
test("a Decide Label that fails after the comment is posted names the comment's link and the label", async (t) => {
  const { fixture, options, replyFile } = await pendingApproval.pending(t);
  fixture.gh.fail({ matches: (args) => args[0] === 'issue' && args.includes(APPROVED_LABEL), status: 502 });
  await assert.rejects(
    work.approve({ ...options, outcome: 'approved', replyFile: replyFile('Ship it.') }),
    (err: Error) => {
      assert.match(err.message, /issuecomment-\d+/, err.message);
      assert.ok(err.message.includes(APPROVED_LABEL), err.message);
      return true;
    },
  );
  assert.equal(fixture.gh.labels.has(APPROVED_LABEL), false);
});

// A record whose Pinned Configuration gg cannot read declares no outcome approve can match (#708 QA).
test('gg work approve names no outcome when it cannot read the Pinned Configuration, writing nothing', async (t) => {
  const { fixture, options } = await pendingApproval.pending(t);
  const callsBefore = fixture.gh.calls.length;
  const database = { load: stateDatabase.load, loadPinnedConfiguration: () => null };
  await assert.rejects(
    approvalAnswer.answer({ ...options, outcome: 'approved', reply: undefined, database }),
    new RegExp(
      "approved is not an outcome of Ticket 15's request; " +
        String.raw`its request \S+ at Vertex approve declares no outcome gg can read$`,
    ),
  );
  assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), []);
});

// #710: the reply check an await-approval declares, run by gg work approve over this repository's Flow before it posts.
const { call, choice, clarifyResponse, forOwner, minor, question, reviewResponse } = {
  ...repositoryFlow,
  call: exampleRun.call,
};

// Each ask of this repository's Flow whose await-approval declares a reply check: its Vertex, its Decisions and the
// outcomes the check covers.
function checkedAsks() {
  const written = repositoryFlow.source();
  return Object.entries(written.flows.default!.ticket.vertices).flatMap(([vertex, { procedure }]) =>
    (written.procedures[procedure ?? '']?.actions ?? [])
      .filter((action) => action.do === 'await-approval' && action.reply !== undefined)
      .map((action) => ({
        vertex,
        decisions: action.decisions as string[],
        outcomes: (action.reply as { outcomes: string[] }).outcomes,
      })),
  );
}

// For each checked ask: the scripted Attempts that bring a first Run to a pending end there, and two replies: one
// that leaves out `missing`, and one that names each id its request holds and an id it lacks.
const CHECKED_ASKS: Record<
  string,
  {
    responses: fakeHarness.ScriptedResponses;
    partial: string;
    missing: string[];
    extra: string;
  }
> = {
  'owner-questions': {
    responses: {
      [call('clarify', 1, 'clarify')]: {
        files: {},
        response: clarifyResponse([question('Q1', 'naming'), question('Q2', 'bound')]),
      },
    },
    partial: 'Q2 B',
    missing: ['Q1'],
    extra: 'q1a q2b, as Q3 was',
  },
  'owner-review': {
    responses: {
      [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
      ...repositoryFlow.buildPass(
        reviewResponse('ok', {
          findings: [minor('the name add is vague')],
          items: [forOwner('question', 'which bound?')],
          choices: [choice('kept add in one file')],
        }),
      ),
    },
    partial: 'R1 fix; R2 ten',
    missing: ['R3'],
    extra: 'R1 fix; R2 ten; R3 keep; R4 fix',
  },
  'owner-fix': {
    responses: {
      [call('clarify', 1, 'clarify')]: { files: {}, response: clarifyResponse([]) },
      ...repositoryFlow.buildPass(
        reviewResponse('changes', {
          findings: [{ ...minor('floats sum wrong'), severity: 'major', ownerDecides: true }],
          items: [{ ...forOwner('question', 'which rounding?'), findings: ['R1'] }],
          choices: [choice('kept add in one file')],
        }),
      ),
    },
    partial: 'R2 A',
    missing: ['R3'],
    extra: 'R2 A; R3 keep; R4 fix',
  },
};

// This repository's Flow, its first Run pending at `vertex`'s request.
const pendingAtAsk = async (t: TestContext, vertex: string) =>
  pendingApproval.pendingAt(t, await repositoryFlow.repositoryFixture(t, CHECKED_ASKS[vertex]?.responses ?? {}));
type PendingAsk = Awaited<ReturnType<typeof pendingAtAsk>>;

// gg work approve's answer of `outcome` with `reply` as its reply file (none when undefined): its refusal's message,
// null when it answered, and the GitHub writes it made.
async function approveWith({ fixture, options, replyFile }: PendingAsk, outcome: string, reply: string | undefined) {
  const callsBefore = fixture.gh.calls.length;
  const given = reply === undefined ? undefined : replyFile(reply);
  const refusal = await work.approve({ ...options, outcome, replyFile: given }).then(
    () => null,
    (err: unknown) => (err as Error).message,
  );
  return { refusal, writes: pendingApproval.writesSince(fixture.gh, callsBefore) };
}

// #710 DoD 2: every ask that declares a check, reached through the Flow, refuses a reply that leaves out an id, naming
// which and writing nothing, then posts a reply that names each, as before, though it also names an id the request
// lacks (D6 A).
test('at every ask that declares a reply check, approve refuses only a reply missing an id', async (t) => {
  const asks = checkedAsks();
  assert.deepEqual(
    asks.map(({ vertex }) => vertex),
    ['owner-questions', 'owner-fix', 'owner-review'],
    'the asks are found from the Flow',
  );
  const problems: string[] = [];
  for (const { vertex, outcomes } of asks) {
    const ask = CHECKED_ASKS[vertex];
    if (!ask) {
      problems.push(`${vertex}: no scripted Run reaches it`);
      continue;
    }
    for (const outcome of outcomes) {
      const pending = await pendingAtAsk(t, vertex);
      const partial = await approveWith(pending, outcome, ask.partial);
      if (partial.refusal === null) problems.push(`${vertex} ${outcome}: "${ask.partial}" was posted`);
      else if (ask.missing.some((id) => !partial.refusal?.includes(id)))
        problems.push(`${vertex} ${outcome}: "${ask.partial}" refused without naming ${ask.missing.join(', ')}`);
      if (partial.writes.length)
        problems.push(`${vertex} ${outcome}: "${ask.partial}" wrote ${partial.writes.join(' | ')}`);
      const { refusal, writes } = await approveWith(pending, outcome, ask.extra);
      if (refusal !== null) problems.push(`${vertex} ${outcome}: "${ask.extra}" was refused: ${refusal}`);
      else if (writes.at(-1) !== `issue edit 15 --add-label gg:decide:${vertex}:${outcome}` || writes.length !== 2)
        problems.push(`${vertex} ${outcome}: "${ask.extra}" wrote ${writes.join(' | ')}, not its comment and label`);
    }
  }
  assert.deepEqual(problems, []);
});

// #710 DoD 3: an outcome the check does not cover, in this Flow `asked`, `replan` and `accept`, posts a reply
// naming no id.
test('at every ask that declares a reply check, an outcome it does not cover posts without the check', async (t) => {
  const uncovered = checkedAsks().flatMap(({ vertex, decisions, outcomes }) =>
    decisions.filter((decision) => !outcomes.includes(decision)).map((decision) => ({ vertex, decision })),
  );
  assert.deepEqual(
    uncovered,
    [
      { vertex: 'owner-questions', decision: 'asked' },
      { vertex: 'owner-questions', decision: 'replan' },
      { vertex: 'owner-fix', decision: 'asked' },
      { vertex: 'owner-review', decision: 'asked' },
      { vertex: 'owner-review', decision: 'accept' },
    ],
    'the outcomes are found from the Flow',
  );
  const problems: string[] = [];
  for (const { vertex, decision } of uncovered) {
    const { refusal, writes } = await approveWith(await pendingAtAsk(t, vertex), decision, 'Later.');
    if (refusal !== null) problems.push(`${vertex} ${decision}: refused: ${refusal}`);
    else if (writes.length !== 2) problems.push(`${vertex} ${decision}: wrote ${writes.join(' | ')}`);
  }
  assert.deepEqual(problems, []);
});

// Each outcome each ask of this repository's Flow declares, found from the Flow.
const declaredAnswers = () =>
  Object.entries(repositoryFlow.source().flows.default!.ticket.vertices).flatMap(([vertex]) =>
    (repositoryFlow.procedureAt(vertex)?.actions ?? [])
      .filter((action) => action.do === 'await-approval')
      .flatMap((action) => (action.decisions as string[]).map((decision) => ({ vertex, decision }))),
  );

// #712: every answer gg work approve can give can be taken back, and the next gg run asks again, running no Agent.
test('at every ask, gg work withdraw takes back each outcome the ask declares', async (t) => {
  const answers = declaredAnswers();
  assert.deepEqual(
    answers.map(({ vertex, decision }) => `${vertex} ${decision}`),
    [
      'owner-questions answered',
      'owner-questions asked',
      'owner-questions replan',
      'owner-fix apply',
      'owner-fix asked',
      'owner-review apply',
      'owner-review asked',
      'owner-review accept',
    ],
    'the answers are found from the Flow',
  );
  const problems: string[] = [];
  for (const { vertex, decision } of answers) {
    const pending = await pendingAtAsk(t, vertex);
    const { fixture } = pending;
    const labelOf = `gg:decide:${vertex}:${decision}`;
    const given = await approveWith(pending, decision, CHECKED_ASKS[vertex]?.extra);
    if (given.refusal !== null) problems.push(`${labelOf}: approve refused it: ${given.refusal}`);
    const agentCalls = fixture.harness.calls.length;
    await work.withdraw(pendingApproval.withdrawOptions(fixture));
    if (fixture.gh.labels.has(labelOf)) problems.push(`${labelOf}: it is still on the Ticket`);
    const { outcome } = await approvalFlow.laterRun(fixture);
    if (outcome !== 'pending') problems.push(`${labelOf}: the next gg run ended ${outcome}, not pending`);
    if (pendingApproval.decisionAt(fixture, vertex)) problems.push(`${labelOf}: the next gg run took a Decision`);
    if (fixture.harness.calls.length !== agentCalls) problems.push(`${labelOf}: the next gg run ran an Agent`);
    if (!fixture.gh.labels.has(`gg:await:${vertex}`)) problems.push(`${labelOf}: the next gg run did not ask again`);
  }
  assert.deepEqual(problems, []);
});

// #712 Q2 A: the new request comes after every comment on the Ticket, so gg run will read none of them as the reply.
test('gg work approve --replace checks the reply file alone, not the comments of the old answer', async (t) => {
  const { fixture, options, replyFile } = await pendingAtAsk(t, 'owner-review');
  fixture.gh.humanComments('R1 fix; R2 ten; R3 keep', fakeGh.HUMAN_LOGIN);
  fixture.gh.humanAddsLabel('gg:decide:owner-review:apply', fakeGh.HUMAN_LOGIN);
  const callsBefore = fixture.gh.calls.length;
  const { runs, replace } = pendingApproval.replacing(fixture);
  const partial = { ...options, outcome: 'apply', replyFile: replyFile('R2 five; R3 keep'), replace };
  await assert.rejects(work.approve(partial), (refusal: Error) => {
    assert.match(refusal.message, /leaves out R1,/, refusal.message);
    assert.doesNotMatch(refusal.message, /your comment/, 'it offers no way that --replace does not read');
    return true;
  });
  assert.deepEqual(pendingApproval.writesSince(fixture.gh, callsBefore), []);
  assert.ok(fixture.gh.labels.has('gg:decide:owner-review:apply'), 'the old answer stands');
  assert.deepEqual(runs, [], 'gg run is not started');
});

test('gg work approve --replace with no reply file leaves out every id the old comments name', async (t) => {
  const { fixture, options } = await pendingAtAsk(t, 'owner-review');
  fixture.gh.humanComments('R1 fix; R2 ten; R3 keep', fakeGh.HUMAN_LOGIN);
  fixture.gh.humanAddsLabel('gg:decide:owner-review:apply', fakeGh.HUMAN_LOGIN);
  const { runs, replace } = pendingApproval.replacing(fixture);
  await assert.rejects(work.approve({ ...options, outcome: 'apply', replace }), /leaves out R1, R2, R3/);
  assert.ok(fixture.gh.labels.has('gg:decide:owner-review:apply'), 'the old answer stands');
  assert.deepEqual(runs, [], 'gg run is not started');
});

// #710 Q2 A: the reply checked is every comment gg run will read as the reply: the person's comments on the Ticket
// after the request, then the reply file. A file that answers only part is refused alone, and passes once the person's
// comment answers the rest.
test("the reply checked is the person's comments after the request, then the reply file", async (t) => {
  const pending = await pendingAtAsk(t, 'owner-review');
  const alone = await approveWith(pending, 'apply', 'R2 ten; R3 keep');
  assert.match(alone.refusal ?? '(posted)', /\bR1\b/, 'the file alone leaves out R1');
  assert.deepEqual(alone.writes, []);
  pending.fixture.gh.humanComments('R1 fix', fakeGh.HUMAN_LOGIN);
  const withComment = await approveWith(pending, 'apply', 'R2 ten; R3 keep');
  assert.equal(withComment.refusal, null);
  assert.equal(withComment.writes.at(-1), 'issue edit 15 --add-label gg:decide:owner-review:apply');
});

// The gg-answer skill's no-file path (#708 Q2 A): with no comment after the request every id is missing, since the
// batch comment gg posted before it is no reply; once the person's comment answers, approve adds only the label.
test("with no reply file, the person's comment after the request is the reply checked", async (t) => {
  const pending = await pendingAtAsk(t, 'owner-review');
  const unanswered = await approveWith(pending, 'apply', undefined);
  assert.match(unanswered.refusal ?? '(posted)', /R1\b.*R2\b.*R3\b/s, 'every id is missing');
  assert.deepEqual(unanswered.writes, []);
  pending.fixture.gh.humanComments('R1 fix; R2 ten; R3 keep', fakeGh.HUMAN_LOGIN);
  const answered = await approveWith(pending, 'apply', undefined);
  assert.equal(answered.refusal, null);
  assert.deepEqual(answered.writes, ['issue edit 15 --add-label gg:decide:owner-review:apply']);
});

// #710 Q2 A, review r3 F1: the person's comment before the request answers nothing, so every id is still missing.
test("a person's comment before the request is not the reply checked", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, CHECKED_ASKS['owner-review']?.responses ?? {});
  fixture.gh.humanComments('R1 fix; R2 ten; R3 keep', fakeGh.HUMAN_LOGIN);
  const pending = await pendingApproval.pendingAt(t, fixture);
  const unanswered = await approveWith(pending, 'apply', undefined);
  assert.match(unanswered.refusal ?? '(posted)', /R1\b.*R2\b.*R3\b/s, 'every id is missing');
  assert.deepEqual(unanswered.writes, []);
});

// The reply approve checked is the reply the next gg run records with the Decision.
test('the next gg run reads the reply a checked approve posted', async (t) => {
  const pending = await pendingAtAsk(t, 'owner-review');
  const { refusal } = await approveWith(pending, 'apply', 'R1 fix; R2 ten; R3 keep');
  assert.equal(refusal, null);
  await approvalFlow.laterRun(pending.fixture);
  const output = executionReads
    .loadTicket(pending.fixture)
    .outputs.find((each) => each.vertex === 'owner-review' && each.action === 'ask');
  assert.deepEqual(output?.value, {
    decision: { outcome: 'apply', actor: fakeGh.GG_LOGIN, reply: 'R1 fix; R2 ten; R3 keep' },
  });
});
