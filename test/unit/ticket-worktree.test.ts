import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as record from '../../lib/record.ts';
import type * as runContext from '../../lib/run-context.ts';

const TICKET = 15;

// The wrong-branch hold of a Ticket whose Execution Record names `recorded` (null: no record) and whose worktree, a
// directory that exists, is on `actual`. git allows a backtick in a branch name.
async function wrongBranchHold(recorded: string | null, actual: string | null) {
  const ticketWorktree = await import('../../lib/ticket-worktree.ts');
  const executionRecord = recorded === null ? null : ({ branch: recorded } as record.ExecutionRecord);
  const git = { currentBranch: async () => actual } as unknown as runContext.RunGit;
  const admitted = await ticketWorktree.admitWorktree(executionRecord, git, {
    ticket: TICKET,
    mainRoot: import.meta.dirname,
    path: import.meta.dirname,
    branch: `ticket/${TICKET}-new`,
    base: 'main',
  });
  assert.ok(admitted.hold, 'the Ticket is held');
  return { hold: admitted.hold, next: admitted.next };
}

// CommonMark ends a code span at a backtick run as long as its fence, so a name holding one backtick takes two.
function assertOneSpan(text: string, branch: string) {
  const span = `\`\` ${branch} \`\``;
  assert.ok(text.includes(span), `${branch} is in one code span: ${text}`);
  assert.ok(!text.replaceAll(span, '').includes(branch), `${branch} is nowhere outside its code span: ${text}`);
}

test("a record's branch holding a backtick is one code span in the wrong-branch hold (#687)", async () => {
  const { hold } = await wrongBranchHold('other/a`b', null);
  assertOneSpan(hold, 'other/a`b');
  assert.ok(hold.includes(`Ticket #${TICKET} requires \`ticket/${TICKET}-*\``), hold);
});

test("a worktree's branch holding a backtick is one code span in the wrong-branch hold (#687)", async () => {
  const { hold } = await wrongBranchHold(null, 'other/c`d');
  assertOneSpan(hold, 'other/c`d');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a worktree off its record's branch names both branches, each holding a backtick, in one code span each (#687)", async () => {
  const { hold, next } = await wrongBranchHold(`ticket/${TICKET}-a\`b`, `ticket/${TICKET}-c\`d`);
  assertOneSpan(hold, `ticket/${TICKET}-a\`b`);
  assertOneSpan(hold, `ticket/${TICKET}-c\`d`);
  assert.ok(next, 'the hold says what to do');
  assertOneSpan(next, `ticket/${TICKET}-a\`b`);
});

test("a worktree off its record's branch names both branches in code spans (#687)", async () => {
  const { hold, next } = await wrongBranchHold(`ticket/${TICKET}-add`, `ticket/${TICKET}-other`);
  assert.ok(hold.includes(`\`ticket/${TICKET}-other\``), hold);
  assert.ok(hold.includes(`\`ticket/${TICKET}-add\``), hold);
  assert.equal(next, `Switch the worktree back to \`ticket/${TICKET}-add\` or remove it`);
});
