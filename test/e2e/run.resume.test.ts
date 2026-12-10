import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as events from '../../lib/events.ts';
import * as record from '../../lib/record.ts';
import * as writeAhead from '../../lib/write-ahead.ts';
import * as run from '../../lib/run.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as executionContext from '../support/execution-context.ts';
import * as gitShell from '../support/git-shell.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as reviewFlow from '../support/review-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as suiteRuns from '../support/suite-runs.ts';

const { BRANCH, TICKET } = runFixture;

test('an in-progress ticket with a recoverable record is resumed', async (t) => {
  const fixture = runFixture.fixture(t, { git: 'real', labels: [executionContext.IN_PROGRESS_LABEL] });
  // The push of the green commit was intended but never made.
  const seeded = await runFixture.crashBeforePush(fixture);
  assert.equal(seeded.state, 'active');
  assert.deepEqual(
    writeAhead.openIntents(seeded).map((entry) => entry.effect),
    ['push'],
    'the push is the open intent',
  );

  const results = await run.runTarget(fixture.options);
  assert.equal(run.runExitCode(results), 0);
  assert.equal(fixture.harness.calls.length, 2, 'the resume continues at the cursor; no agent call is repeated');
  const final = record.load(fixture.commonDir, 'ticket', TICKET) as record.ExecutionRecord;
  assert.equal(final.execution, seeded.execution, 'the same Execution is resumed');
  assert.equal(final.state, 'ready-for-qa');
  assert.equal(
    gitShell.sh(fixture.mainRoot, 'ls-remote', 'origin', `refs/heads/${BRANCH}`).split('\t')[0],
    gitShell.sh(fixture.worktree, 'rev-parse', 'HEAD'),
  );
  // The resume's Events belong to this Run; the markers keep the Run that wrote them, so no effect is redone.
  const runEvents = fixture.readEvents();
  const start = runEvents.findIndex((event) => event.type === 'run_start');
  const resumed = runEvents
    .slice(start)
    .filter((event) => ['action', 'ticket_start', 'ticket_end'].includes(event.type)) as (
    events.ActionEvent | events.TicketStartEvent | events.TicketEndEvent
  )[];
  assert.ok(
    resumed.some((event) => event.type === 'action'),
    'the resume records Action Events',
  );
  assert.deepEqual(
    [...new Set(resumed.map((event) => event.run))],
    [(runEvents[start] as events.RunStartEvent).run],
    'every resumed Event carries the new Run id',
  );
  assert.equal(
    fixture.gh.calls.filter((call) => call.args[0] === 'pr' && call.args[1] === 'create').length,
    1,
    'one PR is opened',
  );
});

// The held call left its work uncommitted, which no open intent explains: its own validation judges that, not
// admission.
test('a later Run resumes a Pending cleanup hold however dirty its worktree', async (t) => {
  const fixture = runFixture.fixture(t, { git: 'real', integrity: 'real' });
  let held = false;
  suiteRuns.editRuns(fixture, (ran) => {
    if (held || ran.code !== 0) return ran;
    held = true;
    const cleanup = { confirmed: false, survivors: [], reason: 'refused', containment: { kind: 'job' } };
    return { ...ran, cleanup };
  });
  const [first] = await run.runTarget(fixture.options);
  assert.equal(first!.outcome, 'pending', fixture.logs.join('\n'));
  assert.notEqual(gitShell.sh(fixture.worktree, 'status', '--porcelain'), '', 'the work is uncommitted');

  const [later] = await run.runTarget(fixture.options);
  assert.equal(later!.outcome, 'ready-for-qa', fixture.logs.join('\n'));
});

test('a Pending cleanup hold on a merge conflict is held: nothing can be fingerprinted', async (t) => {
  const fixture = runFixture.fixture(t, { git: 'real', integrity: 'real' });
  let held = false;
  suiteRuns.editRuns(fixture, (ran) => {
    if (held || ran.code !== 0) return ran;
    held = true;
    const cleanup = { confirmed: false, survivors: [], reason: 'refused', containment: { kind: 'job' } };
    return { ...ran, cleanup };
  });
  assert.equal((await run.runTarget(fixture.options))[0]!.outcome, 'pending');
  runFixture.conflict(fixture.worktree);

  const [later] = await run.runTarget(fixture.options);
  assert.equal(later!.state, 'needs-human', fixture.logs.join('\n'));
  assert.ok(fixture.logs.some((line) => line.includes('merge conflict')));
});

const reviewKey = (visit: number) => keys.responseKey({ vertex: 'reviewer', visit, action: 'review' });

// A Ticket its first review stopped, whose branch then gained main's newest commit outside this repository, as GitHub's
// "Update branch" merges it. Only the branch is pulled, so this repository's copy of origin's main lacks that commit.
async function mainMergedElsewhere(t: TestContext) {
  const fixture = runFixture.fixture(t, {
    git: 'real',
    fullFlow: true,
    responses: {
      ...structuredClone(golden.firstVisitResponses),
      [reviewKey(1)]: reviewFlow.reviewed(reviewFlow.review('blocked', [], { diagnosis: 'Merge main first.' })),
      [reviewKey(2)]: reviewFlow.reviewed(reviewFlow.review('ok')),
    },
  });
  const [first] = await run.runTarget(fixture.options);
  assert.equal(first!.outcome, 'needs-human', fixture.logs.join('\n'));

  const elsewhere = join(fixture.root, 'elsewhere');
  gitShell.sh(fixture.root, 'clone', '-q', gitShell.sh(fixture.mainRoot, 'remote', 'get-url', 'origin'), elsewhere);
  gitShell.sh(elsewhere, 'config', 'user.name', 'person');
  gitShell.sh(elsewhere, 'config', 'user.email', 'person@example.invalid');
  gitShell.sh(elsewhere, 'checkout', '-q', 'main');
  writeFileSync(join(elsewhere, 'merged.txt'), 'already merged\n');
  gitShell.sh(elsewhere, 'add', '-A');
  gitShell.sh(elsewhere, 'commit', '-qm', 'merged on origin');
  gitShell.sh(elsewhere, 'checkout', '-q', BRANCH);
  gitShell.sh(elsewhere, 'merge', '-q', '--no-edit', 'main');
  gitShell.sh(elsewhere, 'push', '-q', 'origin', 'main', BRANCH);
  gitShell.sh(fixture.worktree, 'pull', '-q', '--ff-only', 'origin', BRANCH);
  return fixture;
}

test("a resumed review's Brief leaves out the main that was merged into the Ticket's branch elsewhere", async (t) => {
  const fixture = await mainMergedElsewhere(t);
  const [resumed] = await run.runTarget({ ...fixture.options, resume: { vertex: 'reviewer' } });

  assert.equal(resumed!.outcome, 'ready-for-qa', fixture.logs.join('\n'));
  const brief = fixture.harness.calls.at(-1)!.brief!;
  assert.match(brief, /^\+export const add = /m, "the Ticket's change");
  assert.doesNotMatch(brief, /already merged/, 'not what main gained');
});

test("a resumed Ticket's diff stats leave out the main that was merged into its branch elsewhere", async (t) => {
  const fixture = await mainMergedElsewhere(t);
  const [resumed] = await run.runTarget({ ...fixture.options, resume: { vertex: 'publish' } });

  assert.equal(resumed!.outcome, 'ready-for-qa', fixture.logs.join('\n'));
  const end = fixture.readEvents().findLast((event): event is events.TicketEndEvent => event.type === 'ticket_end')!;
  assert.equal(end.diffStats!.files, 2, 'lib/add.mjs and its test, not merged.txt');
});

test('a stop names a tracked edit that assume-unchanged hides, and leaves the flag (#675)', async (t) => {
  const fixture = runFixture.fixture(t, {
    git: 'real',
    integrity: 'real',
    labels: [executionContext.IN_PROGRESS_LABEL],
  });
  const { mainRoot, worktree } = fixture;
  await fixture.options.deps.git.ensureWorktree({ mainRoot, path: worktree, branch: BRANCH, base: 'main' });
  fixture.options.cwd = worktree;
  const [tracked] = gitShell.sh(worktree, 'ls-files').split('\n');
  gitShell.sh(worktree, 'update-index', '--assume-unchanged', tracked!);
  writeFileSync(join(worktree, tracked!), 'a hidden edit\n');
  // A row the reader refuses, so admission holds the Ticket at needs-human.
  stateDatabase
    .open(fixture.commonDir)
    .prepare("INSERT INTO records (kind, n, json) VALUES ('ticket', ?, ?)")
    .run(TICKET, '{ "schemaVersion": 1, "log": [');
  await run.runTarget(fixture.options);
  const [hold] = fixture.comments();
  assert.ok(hold?.includes(tracked!), `the hold's comment names ${tracked}: ${JSON.stringify(fixture.comments())}`);
  assert.match(gitShell.sh(worktree, 'ls-files', '-v', tracked!), /^h /, 'the flag stays');
});

// Each worktree state an Agent can leave at a stop, and the paths the stop's comment then names, by how it names them
// (#675 D1 D): a move as both paths, a staged change whose file was put back, an edit an index flag hides, and an
// unresolved merge beside an untracked file.
const UNTRACKED = 'untracked';
const CHANGED = 'changed and not committed';
const LEFT_STATES: { state: string; leave: (worktree: string, [first]: string[]) => string[][] }[] = [
  {
    state: 'an untracked file',
    leave: (worktree) => {
      writeFileSync(join(worktree, 'u.txt'), 'u\n');
      return [['u.txt', UNTRACKED]];
    },
  },
  {
    state: 'an unstaged edit',
    leave: (worktree, [first]) => {
      writeFileSync(join(worktree, first!), 'edit\n');
      return [[first!, CHANGED]];
    },
  },
  {
    state: 'an unstaged deletion',
    leave: (worktree, [first]) => {
      rmSync(join(worktree, first!));
      return [[first!, CHANGED]];
    },
  },
  {
    state: 'a move, not staged',
    leave: (worktree, [first]) => {
      renameSync(join(worktree, first!), join(worktree, 'moved.txt'));
      return [
        [first!, CHANGED],
        ['moved.txt', UNTRACKED],
      ];
    },
  },
  {
    state: 'a staged move',
    leave: (worktree, [first]) => {
      gitShell.sh(worktree, 'mv', first!, 'moved.txt');
      return [
        [first!, CHANGED],
        ['moved.txt', CHANGED],
      ];
    },
  },
  {
    state: 'a staged change whose file was put back',
    leave: (worktree, [first]) => {
      const bytes = readFileSync(join(worktree, first!));
      writeFileSync(join(worktree, first!), 'staged\n');
      gitShell.sh(worktree, 'add', first!);
      writeFileSync(join(worktree, first!), bytes);
      return [[first!, CHANGED]];
    },
  },
  {
    state: 'an edit assume-unchanged hides',
    leave: (worktree, [first]) => {
      gitShell.sh(worktree, 'update-index', '--assume-unchanged', first!);
      writeFileSync(join(worktree, first!), 'hidden\n');
      return [[first!, CHANGED]];
    },
  },
  {
    state: 'an edit skip-worktree hides',
    leave: (worktree, [first]) => {
      gitShell.sh(worktree, 'update-index', '--skip-worktree', first!);
      writeFileSync(join(worktree, first!), 'hidden\n');
      return [[first!, CHANGED]];
    },
  },
  {
    state: 'an assume-unchanged file not edited',
    leave: (worktree, [first]) => {
      gitShell.sh(worktree, 'update-index', '--assume-unchanged', first!);
      return [];
    },
  },
  {
    state: 'an unresolved merge beside an untracked file',
    leave: (worktree) => {
      runFixture.conflict(worktree);
      writeFileSync(join(worktree, 'u.txt'), 'u\n');
      return [
        ['conflict.txt', CHANGED],
        ['u.txt', UNTRACKED],
      ];
    },
  },
];

test('a stop names every path each worktree state leaves, and how (#675)', async (t) => {
  const named: Record<string, string[][]> = {};
  const expected: Record<string, string[][]> = {};
  for (const { state, leave } of LEFT_STATES) {
    const fixture = runFixture.fixture(t, {
      git: 'real',
      integrity: 'real',
      labels: [executionContext.IN_PROGRESS_LABEL],
    });
    const { mainRoot, worktree } = fixture;
    await fixture.options.deps.git.ensureWorktree({ mainRoot, path: worktree, branch: BRANCH, base: 'main' });
    fixture.options.cwd = worktree;
    expected[state] = leave(worktree, gitShell.sh(worktree, 'ls-files').split('\n')).sort();
    // A row the reader refuses, so admission holds the Ticket at needs-human.
    stateDatabase
      .open(fixture.commonDir)
      .prepare("INSERT INTO records (kind, n, json) VALUES ('ticket', ?, ?)")
      .run(TICKET, '{ "schemaVersion": 1, "log": [');
    await run.runTarget(fixture.options);
    const [hold = ''] = fixture.comments();
    named[state] = [...hold.matchAll(/^- `(.+)`, (.+)$/gm)].map(([, path, how]) => [path!, how!]).sort();
  }
  assert.deepEqual(named, expected);
});
