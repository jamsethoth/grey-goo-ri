// A Ticket that waits for a Decision at Vertex approve, whose await-approval declares approved and rejected, for gg
// work approve to answer: the approval Flow's first Run, which `pending` runs, and the options gg work approve takes
// for the Ticket. `pendingAt` does the same for another Flow's fixture, such as this repository's.
import type { TestContext } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import * as labels from '../../lib/labels.ts';
import * as locks from '../../lib/locks.ts';
import type * as runContext from '../../lib/run-context.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import type * as work from '../../lib/work.ts';
import * as approvalFlow from './approval-flow.ts';
import * as executionReads from './execution-reads.ts';
import * as fakeGh from './fake-gh.ts';
import * as golden from './golden.ts';
import * as tempDirectory from './temp-directory.ts';

export const pending = async (t: TestContext) => pendingAt(t, await approvalFlow.approvalFixture(t));

// `fixture`'s first Run, which must end pending at an Approval Request, and the options gg work approve takes for it.
export async function pendingAt<Fixture extends golden.GoldenFixture>(t: TestContext, fixture: Fixture) {
  const first = await interpreter.runExecution(fixture.options);
  if (first.outcome !== 'pending') throw new Error(`the first Run ended ${first.outcome}, not pending`);
  // gg run saves each Flow it pins when a Run starts; the fixture runs the Execution without that start.
  const { pinned } = fixture.options;
  stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, pinned.configuration);
  // The fake records every issue edit under GG_LOGIN, the login gh is signed in as, here the person who approves.
  fixture.gh.permissions.set(fakeGh.GG_LOGIN, 'write');
  const replies = tempDirectory.tempDirectory(t, 'gg-reply-');
  const options: Omit<work.ApproveOptions, 'replace'> = {
    ticket: golden.TICKET,
    outcome: 'approved',
    replyFile: undefined,
    commonDir: fixture.commonDir,
    cwd: fixture.options.cwd,
    labelPrefix: 'gg',
    gh: fixture.options.deps.gh,
  };
  // A reply file holding `text`, as a person writes it.
  const replyFile = (text: string) => {
    const file = join(replies, 'answer.md');
    writeFileSync(file, text);
    return file;
  };
  return { fixture, options, replyFile, missingFile: join(replies, 'no-answer.md') };
}

// What gg work withdraw takes for the Ticket `pendingAt` left waiting: the real ticket lock, and the fixture's GitHub
// and clock as they are now, so a case may first put an out-of-date GitHub in front.
export const withdrawOptions = (fixture: golden.GoldenFixture): work.WithdrawOptions => ({
  ticket: golden.TICKET,
  commonDir: fixture.commonDir,
  cwd: fixture.options.cwd,
  labelPrefix: 'gg',
  gh: fixture.options.deps.gh,
  locks,
  clock: fixture.clock,
});

// What a later Run finds changed on the Ticket since the request.
export type Changes = Partial<Omit<runContext.ExecutionOptions, 'record'>>;

// What gg work approve --replace takes: its gg run is a later Run of the fixture, with `changes`, under the ticket lock
// as gg run's admission holds it. `runs` holds how each such Run ended.
export function replacing(fixture: golden.GoldenFixture, changes: Changes = {}) {
  const runs: string[] = [];
  const run = async () => {
    const lock = await locks.tryAcquire(fixture.commonDir, `ticket-${golden.TICKET}`);
    if (!lock) throw new Error('the ticket lock is still held when gg run starts');
    try {
      runs.push((await approvalFlow.laterRun(fixture, changes)).outcome);
    } finally {
      await locks.release(lock);
    }
  };
  return { runs, replace: { locks, clock: fixture.clock, run } };
}

// A gg run that saves the Decision `decideLabel` gives and stops before it takes the label down (request 3.5).
export async function takeDecision(fixture: golden.GoldenFixture, decideLabel: string) {
  fixture.gh.fail({ matches: (args) => args.includes('--remove-label') && args.includes(decideLabel), status: 502 });
  const { outcome } = await approvalFlow.laterRun(fixture);
  if (outcome !== 'pending') throw new Error(`the Run that took the Decision ended ${outcome}, not pending`);
}

// The Decision gg took at `vertex`'s ask, with its reply, or undefined when it took none.
export const decisionAt = (fixture: Pick<golden.GoldenFixture, 'commonDir'>, vertex: string) =>
  executionReads.loadTicket(fixture).outputs.find((each) => each.vertex === vertex && each.action === 'ask')?.value;

// Every State Label gg never leaves on a waiting Ticket, so a person set it (#718): each gg knows but in-progress, one
// it does not know, and one in another letter case.
export const PERSONS_STATE_LABELS = [
  ...labels.STATE_NAMES.filter((name) => name !== 'in-progress').map((name) => labels.labelsFor('gg').state(name)),
  'gg:state:paused',
  'GG:State:Done',
];

// The GitHub writes the fake saw from call `from` on: comment posts and issue edits.
export const writesSince = (fake: fakeGh.FakeGh, from: number) =>
  fake.calls
    .slice(from)
    .filter(({ args }) => fakeGh.isCommentPost(args) || (args[0] === 'issue' && args[1] === 'edit'))
    .map(({ args }) => args.join(' '));
