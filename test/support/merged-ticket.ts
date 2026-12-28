// A Ticket whose PR a person merged, as gg work done finds it: the PR as GitHub gives it, the Rescue Refs the Ticket's
// record names, and what of the Ticket is left on the machine and on GitHub.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as rescueEffect from '../../lib/effects/rescue.ts';
import * as locks from '../../lib/locks.ts';
import * as record from '../../lib/record.ts';
import * as rescue from '../../lib/rescue.ts';
import * as run from '../../lib/run.ts';
import type * as runContext from '../../lib/run-context.ts';
import type * as work from '../../lib/work.ts';
import * as writeAhead from '../../lib/write-ahead.ts';
import * as caseDatabase from './case-database.ts';
import type * as fakeGh from './fake-gh.ts';
import * as golden from './golden.ts';
import * as runFixture from './run-fixture.ts';

// What of a fixture these helpers read and change; `deps` is what the fixture's own Runs are given.
export interface Source {
  commonDir: string;
  mainRoot: string;
  worktree: string;
  gh: fakeGh.FakeGh;
  deps: runContext.Deps;
}

// The PR of the Ticket's branch in `state`, its head the branch's tip now, or no PR at all.
export async function prIn({ worktree, gh, deps }: Source, state: string | null) {
  const headRefOid = await deps.git.headSha(worktree);
  const opened = gh.prs.get(golden.BRANCH) ?? {
    number: 9,
    isDraft: false,
    url: 'https://github.com/o/r/pull/9',
    body: 'Closes #15',
    headRefName: golden.BRANCH,
  };
  if (state === null) gh.prs.delete(golden.BRANCH);
  else gh.prs.set(golden.BRANCH, { ...opened, state, headRefOid });
}

// Two Rescue Refs the Ticket's record names, one of each kind gg makes: a failure routed to another Vertex, and an
// Interrupted Attempt, which can hold a person's own edit (ADR 0011). Gives each ref's commit, which no branch holds.
export async function leaveRescues({ commonDir, worktree, deps: { git } }: Source): Promise<Record<string, string>> {
  const executionRecord = record.load(commonDir, 'ticket', golden.TICKET)!;
  const head = await git.headSha(worktree);
  const tree = await git.treeOf(worktree, head);
  const rescues: Record<string, string> = {};
  for (const action of ['rescue', rescueEffect.INTERRUPTED_RESCUE]) {
    const actionMarker = golden.markerOf(executionRecord, 'green', 1, action);
    const ref = rescue.rescueRef(actionMarker);
    const commit = await git.rescueCommit(worktree, { tree, parent: head, message: action });
    await git.createRef(worktree, ref, commit);
    const payload = { ref, commit, tree, parent: head, left: { head, index: tree, tree } };
    executionRecord.writeAheadLog.push(
      writeAhead.entryOf('intent', actionMarker, 'rescue', { payload }),
      writeAhead.entryOf('evidence', actionMarker, 'rescue', { evidence: { ref, commit } }),
      writeAhead.entryOf('complete', actionMarker, 'rescue'),
    );
    rescues[ref] = commit;
  }
  record.save(executionRecord);
  return rescues;
}

// Ticket 15 run once by gg run to ready-for-qa, its PR in `pr`, with its worktree and its branch.
export async function readyForQa(
  t: TestContext,
  { pr = 'MERGED', ...options }: { pr?: string | null } & runFixture.RunFixtureOptions = {},
) {
  const fixture = runFixture.fixture(t, options);
  const [first] = await run.runTarget(fixture.options);
  assert.equal(first?.outcome, 'ready-for-qa', String(first?.error));
  const source = { ...fixture, deps: fixture.options.deps };
  await prIn(source, pr);
  return source;
}

// The same Ticket with two Rescue Refs.
export async function withRescues(t: TestContext, options: Parameters<typeof readyForQa>[1] = {}) {
  const source = await readyForQa(t, options);
  return { ...source, rescues: await leaveRescues(source) };
}

export const doneOptions = (
  { commonDir, mainRoot, deps }: Source,
  { close = false, log = () => {} }: Partial<Pick<work.DoneOptions, 'close' | 'log'>> = {},
): work.DoneOptions => ({
  ticket: golden.TICKET,
  commonDir,
  cwd: mainRoot,
  labelPrefix: 'gg',
  deps: { ...deps, locks },
  close,
  log,
});

// What is left of the Ticket on this machine: its worktree's files, the branches checked out in any worktree, its
// branch's tip and what each of `rescues` holds.
export async function onMachine({ mainRoot, worktree, deps: { git } }: Source, rescues: Record<string, string>) {
  return {
    files: existsSync(worktree) ? readdirSync(worktree, { recursive: true, encoding: 'utf8' }).sort() : null,
    checkedOut: (await git.listWorktrees(mainRoot)).map(({ branch }) => branch).sort(),
    branch: await git.refTarget(mainRoot, `refs/heads/${golden.BRANCH}`),
    rescued: await Promise.all(Object.keys(rescues).map((ref) => git.refTarget(mainRoot, ref))),
  };
}
export const NOTHING_LEFT = { files: null, checkedOut: ['main'], branch: null, rescued: [null, null] };

// Each file of a folder with its content, or null when there is no folder.
const contents = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((path) => [path, readFileSync(path, 'utf8')])
    : null;

// All of the Ticket a refusal must leave as it was, by content and not only by name: the machine's, with its worktree's
// HEAD and index, its saved record, and GitHub's labels, comments and closed issues.
export const everything = async (source: Source, rescues: Record<string, string>) => ({
  ...(await onMachine(source, rescues)),
  contents: contents(source.worktree),
  // A person's own folder in the worktree's place has no HEAD to read.
  snapshot: existsSync(join(source.worktree, '.git')) ? await source.deps.git.fingerprint(source.worktree) : null,
  listed: await source.deps.git.listWorktrees(source.mainRoot),
  record: caseDatabase.savedJson(source.commonDir, 'ticket', golden.TICKET),
  labels: [...source.gh.labels].sort(),
  comments: structuredClone(source.gh.comments),
  closed: [...source.gh.closed],
});
