import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as labels from '../../lib/labels.ts';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as corruptRecords from '../support/corrupt-records.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as mergedTicket from '../support/merged-ticket.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';
import * as unvisitedExecution from '../support/unvisited-execution.ts';

const loaded = (fixture: runFixture.RunFixture) => record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!;
const stateLabelsOf = (fixture: runFixture.RunFixture) =>
  [...fixture.gh.labels].filter((name) => labels.labelsFor('gg').parse(name)?.family === 'state');

function doneOptions(fixture: runFixture.RunFixture): work.DoneOptions {
  return {
    ticket: runFixture.TICKET,
    commonDir: fixture.commonDir,
    cwd: fixture.mainRoot,
    labelPrefix: 'gg',
    deps: { ...fixture.options.deps, locks },
    close: true,
    log: (line) => fixture.logs.push(line),
  };
}

// The Ticket's record moved to `state`, as an earlier Run or a person left it.
function landedIn(fixture: runFixture.RunFixture, state: string) {
  const executionRecord = loaded(fixture);
  executionRecord.state = state;
  record.save(executionRecord);
}

// Every record state an Execution lands in, and the ones each verb takes (owner, 2026-11-06). Each also takes a
// ready-for-qa Ticket: gg work resume so a branch merged with main after it is reviewed again (#640), and gg work done
// so one whose PR is merged is closed out (#825).
const RECORD_STATES = ['active', ...labels.END_STATES, 'held', 'fault', 'abandoned', 'done'];
const RESUMABLE = [...stoppedTicket.STOPPED, 'ready-for-qa'];

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg work done takes a Ticket whose PR is merged in each stopped state or ready-for-qa and refuses every other state', async (t) => {
  assert.deepEqual(
    RECORD_STATES.filter((state) => !RESUMABLE.includes(state)),
    ['active', 'done'],
    'the states done refuses',
  );
  for (const state of RECORD_STATES) {
    const resolving = await stoppedTicket.faulted(t);
    stoppedTicket.commitByHand(resolving, 'Finished by hand.\n');
    await mergedTicket.prIn({ ...resolving, deps: resolving.options.deps }, 'MERGED');
    landedIn(resolving, state);
    const refusal = await work.done(doneOptions(resolving)).then(
      () => null,
      (err: Error) => err.message,
    );
    if (RESUMABLE.includes(state)) {
      assert.equal(refusal, null, `done takes ${state}`);
      assert.equal(loaded(resolving).state, 'done', `done takes ${state}`);
    } else {
      assert.match(refusal ?? '', new RegExp(`Ticket 15 is ${state}; gg work done takes`), `done refuses ${state}`);
    }
  }
});

// The states a refusal names, in any order: the list after "takes a Ticket that is", split at commas and "or".
const namedIn = (refusal: string) =>
  (/takes a Ticket that is (.+)$/.exec(refusal)?.[1] ?? '')
    .split(/, | or /)
    .filter(Boolean)
    .sort();

test('gg work resume takes a stopped or ready-for-qa Ticket and refuses the rest, naming what it takes', async (t) => {
  assert.deepEqual(
    RECORD_STATES.filter((state) => !RESUMABLE.includes(state)),
    ['active', 'done'],
    'the states resume refuses',
  );
  for (const state of RECORD_STATES) {
    const resuming = await stoppedTicket.faulted(t);
    landedIn(resuming, state);
    const [result] = await run.runTarget({ ...resuming.options, resume: { vertex: 'green' } });
    const resumed = resuming.readEvents().filter((event) => event.type === 'ticket_resumed');
    if (RESUMABLE.includes(state)) {
      assert.equal(resumed.length, 1, `resume takes ${state}: ${String(result?.error)}`);
      continue;
    }
    const refusal = String(result?.error);
    assert.match(refusal, new RegExp(`Ticket 15 is ${state}; gg work resume takes`), `resume refuses ${state}`);
    assert.equal(resumed.length, 0, `resume refuses ${state}`);
    assert.deepEqual(namedIn(refusal), [...RESUMABLE].sort(), `the refusal of ${state} names each state resume takes`);
  }
});

// Ticket 15 with a record `arrange` changes, abandoned and then run again: the new Execution ends ready-for-qa under an
// id of its own, and the abandoned row holds the JSON it had before the abandon (#818). `keptAs` is the id it is kept
// under when that is not its Execution's.
async function assertRunsAnew(
  t: TestContext,
  name: string,
  { arrange, keptAs }: { arrange: (fixture: runFixture.RunFixture) => void; keptAs?: string },
) {
  const fixture = runFixture.fixture(t);
  const { commonDir, mainRoot, worktree, options } = fixture;
  await options.deps.git.ensureWorktree({ mainRoot, path: worktree, branch: runFixture.BRANCH, base: 'main' });
  const seeded = unvisitedExecution.unvisitedExecution(fixture);
  record.save(seeded);
  arrange(fixture);
  const saved = fixture.loadRow();
  const { gh } = options.deps;
  await work.abandon({ ticket: runFixture.TICKET, commonDir, cwd: mainRoot, labelPrefix: 'gg', gh, locks });
  const [result] = await run.runTarget(options);
  assert.equal(result?.outcome, 'ready-for-qa', `${name}: ${String(result?.error)}`);
  assert.notEqual(loaded(fixture).execution, seeded.execution, `${name}: the Execution is a new one`);
  assert.deepEqual(
    caseDatabase.abandonedJson(commonDir, runFixture.TICKET),
    { [keptAs ?? seeded.execution]: saved },
    `${name}: the new Execution leaves the abandoned record as it was`,
  );
}

test('after gg work abandon in any record state, gg run starts a new Execution and keeps the record', async (t) => {
  for (const state of RECORD_STATES) await assertRunsAnew(t, state, { arrange: (fixture) => landedIn(fixture, state) });
});

test('after gg work abandon of a corrupt record, gg run starts a new Execution and keeps the record', async (t) => {
  for (const corruption of corruptRecords.CORRUPTIONS)
    await assertRunsAnew(t, corruption.name, {
      arrange: ({ commonDir }) => corruptRecords.plant(commonDir, runFixture.TICKET, corruption),
      keptAs: '15.corrupt',
    });
});

// The commands that take the Ticket on from each state (#818): gg run an active one, gg work resume or gg work done an
// ended one, and none a done one.
const nextCommands = (state: string) => {
  if (state === 'active') return ['gg run 15'];
  return RESUMABLE.includes(state) ? ['gg work resume 15', 'gg work done 15'] : [];
};

test('gg work restore brings back a record in each state as it was, naming the commands its state takes', async (t) => {
  for (const state of RECORD_STATES) {
    const fixture = runFixture.fixture(t);
    const { commonDir, mainRoot, options } = fixture;
    record.save(unvisitedExecution.unvisitedExecution(fixture));
    landedIn(fixture, state);
    const saved = fixture.loadRow();
    caseDatabase.keepAsAbandoned(commonDir, runFixture.TICKET, loaded(fixture).execution);
    const where = { ticket: runFixture.TICKET, commonDir, cwd: mainRoot, labelPrefix: 'gg' };
    const text = await work.restore({ ...where, gh: options.deps.gh, locks }).catch(String);
    assert.equal(fixture.loadRow(), saved, `${state}: the record is current again, its JSON untouched`);
    assert.ok(text.includes(` of Flow default, ${state} at red.`), text);
    assert.deepEqual(text.match(/gg (?:run|work resume|work done) 15/g) ?? [], nextCommands(state), text);
  }
});

// GitHub refuses the ready-for-qa comment, so the Ticket stops at a fault with nothing of the Flow left to run. Its
// comment names the Vertex whose Visit led to the end, and the resume it gives reports the end again (#815 Q2 D).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('the resume a fault at the ready-for-qa comment names ends the Ticket ready-for-qa, its comment and label set (#815)', async (t) => {
  const fixture = runFixture.fixture(t);
  fixture.gh.fail({ matches: (args) => fakeGh.isCommentPost(args, runFixture.TICKET), status: 422 });
  const [first] = await run.runTarget(fixture.options);
  assert.equal(first?.fault, true, JSON.stringify(first));
  assert.equal(loaded(fixture).state, 'fault');
  assert.equal(loaded(fixture).terminalStop?.interrupted?.terminal, 'ready-for-qa', 'the refused comment was its end');
  const faultComment = fixture.comments().at(-1) ?? '';
  assert.match(faultComment, /failed with class invalid \(HTTP 422\)/);
  const named =
    /To have gg go on, commit or discard any changes in the worktree, then run `gg work resume 15 --at ([\w-]+)`/.exec(
      faultComment,
    )?.[1];
  assert.equal(named, 'publish', `the fault comment names the Vertex that led to the end: ${faultComment}`);
  const calls = fixture.harness.calls.length;
  const [second] = await run.runTarget({ ...fixture.options, resume: { vertex: named! } });
  assert.equal(second?.outcome, 'ready-for-qa', String(second?.error));
  assert.equal(loaded(fixture).state, 'ready-for-qa');
  assert.equal(fixture.harness.calls.length, calls, 'the resume calls no agent');
  assert.ok(
    fixture.comments().some((body) => body.startsWith('### gg: ready-for-qa')),
    'the ready-for-qa comment is posted',
  );
  assert.deepEqual(stateLabelsOf(fixture), ['gg:state:ready-for-qa'], 'ready-for-qa is on and needs-human is gone');
});

const reviewOk = (visit: number) => ({
  [keys.responseKey({ vertex: 'reviewer', visit, action: 'review' })]: reviewFlow.reviewed(reviewFlow.review('ok')),
});

// main moved after the Ticket reached ready-for-qa, and a person merged it into the branch and pushed it: gg reviews
// the merge, and the second ready-for-qa end sets its State Label as the first did (#640).
test('gg work resume at reviewer after a pushed merge of main ends a ready-for-qa Ticket ready-for-qa', async (t) => {
  const fixture = runFixture.fixture(t, {
    fullFlow: true,
    responses: { ...structuredClone(golden.firstVisitResponses), ...reviewOk(1), ...reviewOk(2) },
  });
  const [first] = await run.runTarget(fixture.options);
  assert.equal(first?.outcome, 'ready-for-qa', String(first?.error));
  assert.deepEqual(stateLabelsOf(fixture), ['gg:state:ready-for-qa'], 'the first end labels the Ticket ready-for-qa');
  // shortcut: the fake git makes no merges, so a commit of main's change stands in for the merge commit.
  writeFileSync(join(fixture.worktree, 'MAIN.md'), 'main moved\n');
  fixture.fakeGit!.commit(fixture.worktree, 'Merge main');
  const head = await fixture.options.deps.git.headSha(fixture.worktree);
  await fixture.options.deps.git.push(fixture.worktree, runFixture.BRANCH, head);
  const [second] = await run.runTarget({ ...fixture.options, resume: { vertex: 'reviewer' } });
  assert.equal(second?.outcome, 'ready-for-qa', String(second?.error));
  assert.equal(loaded(fixture).state, 'ready-for-qa');
  assert.equal(loaded(fixture).visits.get('reviewer'), 2, 'the reviewer reviews the merge');
  assert.deepEqual(stateLabelsOf(fixture), ['gg:state:ready-for-qa'], 'ready-for-qa is on and in-progress is gone');
});
