// A Ticket that waits for a Decision at Vertex approve, whose await-approval declares approved and rejected, for gg
// work approve to answer: the approval Flow's first Run, which `pending` runs, and the options gg work approve takes
// for the Ticket. `pendingAt` does the same for another Flow's fixture, such as this repository's.
import type { TestContext } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import type * as work from '../../lib/work.ts';
import * as approvalFlow from './approval-flow.ts';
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
  const options: work.ApproveOptions = {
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

// The GitHub writes the fake saw from call `from` on: comment posts and issue edits.
export const writesSince = (fake: fakeGh.FakeGh, from: number) =>
  fake.calls
    .slice(from)
    .filter(({ args }) => fakeGh.isCommentPost(args) || (args[0] === 'issue' && args[1] === 'edit'))
    .map(({ args }) => args.join(' '));
