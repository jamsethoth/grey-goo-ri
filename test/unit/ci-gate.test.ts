import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesGlob, resolve } from 'node:path';
import * as ciGate from '../../scripts/ci-gate.ts';
import * as fakeCi from '../support/fake-ci.ts';

const { MINUTE, BRANCH, HEAD } = fakeCi;

test('with no arguments the gate takes ci, the waits and caps #608 states, and a 28-minute deadline', () => {
  assert.deepEqual(ciGate.parseArguments([]), {
    workflow: 'ci',
    dispatchAfterMinutes: 5,
    findCapMinutes: 20,
    pollMinutes: 1,
    unstableWaitMinutes: 20,
    deadlineMinutes: 28,
  });
});

// Every wait and cap is an argument, none hard-coded (#608): one case per option the gate declares.
for (const [option, flag] of Object.entries(ciGate.FLAGS) as [keyof ciGate.GateOptions, string][]) {
  const value = option === 'workflow' ? 'build' : '7';
  test(`${flag} ${value} sets ${option} and leaves every other option at its default`, () => {
    assert.deepEqual(ciGate.parseArguments([flag, value]), {
      ...ciGate.DEFAULTS,
      [option]: option === 'workflow' ? 'build' : 7,
    });
  });
}

test('a wait of no minutes is a usage error naming its argument', () => {
  assert.throws(() => ciGate.parseArguments(['--poll', '0']), {
    name: 'GateUsageError',
    message: '--poll takes a positive number of minutes, not 0',
  });
});

// A flag never takes the next flag as its value, text or number (#608 batch 1 F6).
for (const flag of Object.values(ciGate.FLAGS)) {
  test(`${flag} followed by another flag is a usage error naming ${flag}`, () => {
    assert.throws(() => ciGate.parseArguments([flag, '--poll']), {
      name: 'GateUsageError',
      message: `${flag} takes a value`,
    });
  });
}

test('an unknown argument exits 2 with the usage', async () => {
  const world = fakeCi.fakeCi();
  const result = await ciGate.main(['--wait', '5'], world.deps);
  assert.equal(result.code, 2);
  assert.equal(result.lines.at(-1), ciGate.USAGE);
  assert.deepEqual(world.calls, [], 'no gh call before the arguments are read');
});

test('the gate script is a test path, so an agent cannot change what the gate runs', () => {
  const settings = JSON.parse(readFileSync(new URL('../../.agents/gg/gg.json', import.meta.url), 'utf8')) as {
    testPaths: string[];
  };
  assert.ok(
    settings.testPaths.some((pattern) => matchesGlob('scripts/ci-gate.ts', pattern)),
    `testPaths ${settings.testPaths.join(', ')}`,
  );
});

// The waits are configuration, so each is written out where the repository sets it (#518 D1 A).
test("this repository's ci command runs the gate with every argument written out, at the gate's defaults", () => {
  const settings = JSON.parse(readFileSync(new URL('../../.agents/gg/gg.json', import.meta.url), 'utf8')) as {
    commands: Record<string, string>;
  };
  const [program, script, ...argv] = (settings.commands.ci ?? '').split(' ');
  assert.deepEqual([program, script], ['node', 'scripts/ci-gate.ts'], JSON.stringify(settings.commands));
  assert.deepEqual(argv.filter((word) => word.startsWith('--')).sort(), Object.values(ciGate.FLAGS).sort());
  assert.deepEqual(ciGate.parseArguments(argv), ciGate.DEFAULTS);
});

test('a mergeable PR at the head whose run passed passes the gate', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 0 })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

// Condition 1: the PR reads MERGEABLE with the branch's head SHA.

test('a PR in conflict fails condition 1, naming what mergeable reads', async () => {
  const world = fakeCi.fakeCi({ pr: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 1, mergeable: PR #12 reads CONFLICTING');
});

test('a PR whose head is not the branch head fails condition 1, naming both', async () => {
  const world = fakeCi.fakeCi({ pr: { headRefOid: 'dead0001' } });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(
    result.lines.at(-1),
    `failed: condition 1, mergeable: PR #12's head is dead0001, not the branch's ${HEAD}`,
  );
});

// Condition 2: the head's run, found by workflow name and SHA in the unfiltered run list, dispatched when none lists.

test('the head run is found among other workflows and other heads, and their failures do not count', async () => {
  const world = fakeCi.fakeCi({
    runs: [
      fakeCi.ciRun({ databaseId: 1, workflowName: 'CodeQL', event: 'dynamic', completedAt: 0, conclusion: 'failure' }),
      fakeCi.ciRun({ databaseId: 2, headSha: 'dead0001', completedAt: 0, conclusion: 'failure' }),
      fakeCi.ciRun({ databaseId: 3, completedAt: 0 }),
    ],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

test('a head run listed before the dispatch delay is found with no dispatch', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ listedAt: 2, completedAt: 6 })] });
  const result = await ciGate.main(['--dispatch-after', '3'], world.deps);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
  assert.deepEqual(world.dispatches(), []);
});

test('with no head run by the dispatch delay the gate dispatches once on the branch and passes on it', async () => {
  const world = fakeCi.fakeCi({ runs: [] });
  const result = await ciGate.main(['--dispatch-after', '3'], world.deps);
  assert.deepEqual(world.dispatches(), [{ args: ['workflow', 'run', 'ci', '--ref', BRANCH], minute: 3 }]);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

test('the gate finds and dispatches the workflow its argument names, not ci', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 0 })] });
  const result = await ciGate.main(['--workflow', 'build'], world.deps);
  assert.deepEqual(world.dispatches(), [{ args: ['workflow', 'run', 'build', '--ref', BRANCH], minute: 5 }]);
  assert.equal(result.code, 0);
});

test('after the dispatch, a pull_request run of the head that lists first is the one found', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ listedAt: 7, completedAt: 9 })], dispatchedRun: null });
  const result = await ciGate.main([], world.deps);
  assert.equal(world.dispatches().length, 1);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

test('no head run within the find cap fails condition 2, naming the workflow, the head and the cap', async () => {
  const world = fakeCi.fakeCi({ runs: [], dispatchedRun: null });
  const result = await ciGate.main(['--find-cap', '12'], world.deps);
  assert.equal(world.dispatches().length, 1);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), `failed: condition 2, run found: no ci run for ${HEAD} within 12 minutes`);
  assert.equal(world.minute(), 12);
});

test('the gate sleeps the poll interval between reads, finding and watching alike', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ listedAt: 5, completedAt: 10 })] });
  const result = await ciGate.main(['--poll', '4'], world.deps);
  assert.equal(result.code, 0);
  assert.deepEqual(world.sleeps(), [4 * MINUTE, 4 * MINUTE, 4 * MINUTE]);
});

// Condition 3: the run is watched, and a failed run fails.

test('the gate watches an unfinished run until it completes', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 9 })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(world.minute(), 9);
});

test('a run that concludes failure fails condition 3, naming the run and its conclusion', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 4, conclusion: 'failure' })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 3, run passed: ci run 4242 concluded failure');
});

test('a cancelled run fails condition 3: only success passes', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 4, conclusion: 'cancelled' })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 3, run passed: ci run 4242 concluded cancelled');
});

// A failed run's log (#782 Q1 B): the gate prints what a fix needs of it before its reason, short enough that a Brief,
// which quotes the last 6,000 characters of an output, holds it whole.
const failedRun = (failedLog: string, fault?: fakeCi.FakeCiFault) =>
  fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 4, conclusion: 'failure' })], failedLog, fault });
const REASON = 'failed: condition 3, run passed: ci run 4242 concluded failure';
// More of a log than the gate prints, as the start of a real job's is.
const PASSED_TESTS = Array.from({ length: 2000 }, (_, index) => `✔ passing case ${index} (0.5ms)`);
const suiteLog = (job: string, failing: string[]) =>
  fakeCi.jobLog(job, [
    ...PASSED_TESTS,
    ...failing,
    '✖ failing tests:',
    ...failing.flatMap((name) => [
      'test at test\\unit\\add.test.ts:3:1',
      name,
      `  AssertionError: ${'x'.repeat(4000)}`,
    ]),
    '##[error]Process completed with exit code 1.',
  ]);

test("a failed run's output ends with each failed job, its failing tests named once, then the reason", async () => {
  const world = failedRun(
    suiteLog('suite (ubuntu-24.04)', ['✖ add joins strings (1.5ms)', '✖ add rejects NaN (2ms)']) +
      suiteLog('suite (windows-2025)', ['✖ add joins strings (3ms)']),
  );
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.deepEqual(result.lines.join('\n').split('\n').slice(-6), [
    'failed job: suite (ubuntu-24.04)',
    '✖ add joins strings (1.5ms)',
    '✖ add rejects NaN (2ms)',
    'failed job: suite (windows-2025)',
    '✖ add joins strings (3ms)',
    REASON,
  ]);
});

test("a failed run's output holds the last lines of each failed job's log, without job, step and time", async () => {
  const world = failedRun(
    fakeCi.jobLog('coverage (ubuntu-24.04)', [...PASSED_TESTS, 'coverage fell below the floor. Add unit tests.']) +
      fakeCi.jobLog('check', ['lib/add.ts(3,1): error TS2322', '##[error]Process completed with exit code 2.']),
  );
  const result = await ciGate.main([], world.deps);
  const printed = result.lines.join('\n').split('\n');
  const wanted = [
    'coverage fell below the floor. Add unit tests.',
    'lib/add.ts(3,1): error TS2322',
    '##[error]Process completed with exit code 2.',
  ];
  assert.deepEqual(
    printed.filter((line) => wanted.includes(line)),
    wanted,
    printed.join('\n'),
  );
});

test("a failed run's output holds why each failing test failed, before a long stack and values", async () => {
  const failure = (name: string, error: string) => [
    'test at test\\unit\\add.test.ts:3:1',
    name,
    `  AssertionError: ${error}`,
    ...Array.from({ length: 200 }, (_, index) => `      at frame ${index} (file:///add.test.ts)`),
    '',
  ];
  const world = failedRun(
    fakeCi.jobLog('suite (windows-2025)', [
      ...PASSED_TESTS,
      '✖ failing tests:',
      '',
      ...failure('✖ add joins strings (3ms)', 'got 12, wanted 3'),
      ...failure('✖ add rejects NaN (2ms)', 'nothing was thrown'),
    ]),
  );
  const printed = (await ciGate.main([], world.deps)).lines.join('\n');
  assert.ok(printed.includes('got 12, wanted 3'), `the first failure's reason in:\n${printed}`);
  assert.ok(printed.includes('nothing was thrown'), `the second failure's reason in:\n${printed}`);
});

test("a failed run's output hides the directories the gate is given", async () => {
  const mainCheckout = resolve('/code/shared/repository');
  const commonDirectory = resolve('/code/git-directories/repository.git');
  const world = fakeCi.fakeCi({
    runs: [fakeCi.ciRun({ completedAt: 4, conclusion: 'failure' })],
    failedLog: fakeCi.jobLog('check', [`read ${mainCheckout}`, `read ${commonDirectory}`]),
    directories: [mainCheckout, commonDirectory],
  });
  const printed = (await ciGate.main([], world.deps)).lines.join('\n').split('\n');
  assert.deepEqual(
    printed.filter((line) => line.startsWith('read ')),
    ['read [local]', 'read [local]'],
  );
});

// Two jobs whose logs, and whose failing tests' names, are each longer than a Brief quotes.
const MANY = Array.from({ length: 200 }, (_, index) => `✖ a failing case with a long name, number ${index} (0.5ms)`);
for (const { kind, failing } of [
  { kind: 'long logs', failing: MANY.slice(0, 3) },
  { kind: 'more failing tests than fit', failing: MANY },
]) {
  test(`a failed run with ${kind} prints at most 6,000 characters, a failing test and the reason in them`, async () => {
    const world = failedRun(suiteLog('suite (ubuntu-24.04)', failing) + suiteLog('suite (windows-2025)', failing));
    const result = await ciGate.main([], world.deps);
    const printed = result.lines.join('\n');
    assert.ok(printed.includes(`failed job: suite (ubuntu-24.04)\n${MANY[0]}\n`), `the first failure in:\n${printed}`);
    assert.ok(printed.length <= 6000, `${printed.length} characters`);
    assert.equal(result.lines.at(-1), REASON);
  });
}

// The reason is what the gate found, so a log it cannot read adds a line and never takes the reason's place.
for (const { kind, fault, stopsAt } of [
  { kind: 'fails', fault: { error: 'HTTP 410: the log has expired' }, stopsAt: 4 },
  { kind: 'stalls', fault: { takesMinutes: 40 }, stopsAt: 28 },
]) {
  test(`a failed run whose log read ${kind} says so, then ends on the reason`, async () => {
    const world = failedRun('', { call: 'run view 4242 --log-failed', ...fault });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    assert.match(result.lines.at(-2) ?? '', /^the failed jobs' log could not be read: ./);
    assert.equal(result.lines.at(-1), REASON);
    assert.equal(world.minute(), stopsAt);
  });
}

// The deadline (#608 Q1 A): every wait ends by it, and the last line names the wait that ran out.

test('the deadline ends the find wait before its cap and names that wait', async () => {
  const world = fakeCi.fakeCi({ runs: [], dispatchedRun: null });
  const result = await ciGate.main(['--deadline', '10'], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), `failed: deadline: 10 minutes ran out finding the ci run for ${HEAD}`);
  assert.equal(world.minute(), 10);
});

test('the deadline ends the watch of an unfinished run and names it', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 30 })] });
  const result = await ciGate.main(['--deadline', '10'], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: deadline: 10 minutes ran out watching ci run 4242');
  assert.equal(world.minute(), 10);
});

test('the last sleep is cut to the deadline, so the gate stops at the deadline itself', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 30 })] });
  const result = await ciGate.main(['--deadline', '10', '--poll', '4'], world.deps);
  assert.deepEqual(world.sleeps(), [4 * MINUTE, 4 * MINUTE, 2 * MINUTE]);
  assert.equal(result.lines.at(-1), 'failed: deadline: 10 minutes ran out watching ci run 4242');
});

test('with no deadline argument the gate stops at 28 minutes, under a Check timeout of 30', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 40 })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: deadline: 28 minutes ran out watching ci run 4242');
  assert.equal(world.minute(), 28);
});

// Condition 1's two edges (#608 Red part 2, decide level): a branch with no PR fails; a PR GitHub is still computing,
// `mergeable` UNKNOWN, waits within the UNSTABLE wait as Q3 A has UNKNOWN wait.

test('a branch with no PR fails condition 1, naming the branch', async () => {
  const world = fakeCi.fakeCi({ pr: null });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), `failed: condition 1, mergeable: no PR for branch ${BRANCH}`);
});

test('a PR whose mergeable reads UNKNOWN is read again until it reads MERGEABLE', async () => {
  const world = fakeCi.fakeCi({
    pr: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' },
    prChanges: [{ fromMinute: 3, pr: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' } }],
    runs: [fakeCi.ciRun({ completedAt: 0 })],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
  assert.equal(world.minute(), 3);
});

test('mergeable still UNKNOWN when the UNSTABLE wait runs out fails condition 1, naming the wait', async () => {
  const world = fakeCi.fakeCi({ pr: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' } });
  const result = await ciGate.main(['--unstable-wait', '4'], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 1, mergeable: PR #12 still reads UNKNOWN after 4 minutes');
  assert.equal(world.minute(), 4);
});

// Condition 4: the PR has no open code-scanning alert, read for the PR itself.

test('an open code-scanning alert on the PR fails condition 4, naming each alert, its rule and where', async () => {
  const world = fakeCi.fakeCi({
    runs: [fakeCi.ciRun({ completedAt: 0 })],
    alerts: [
      fakeCi.alert(),
      fakeCi.alert({
        number: 8,
        rule: { id: 'js/path-injection', severity: 'error', description: 'Uncontrolled data used in path expression' },
        most_recent_instance: { ref: 'refs/pull/12/merge', location: { path: 'lib/paths.ts', start_line: 9 } },
      }),
    ],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(
    result.lines.at(-1),
    'failed: condition 4, code scanning: PR #12 has open alerts ' +
      '#7 js/bad-code-sanitization (lib/render.ts:40), #8 js/path-injection (lib/paths.ts:9)',
  );
});

test('a fixed or dismissed alert on the PR does not fail condition 4', async () => {
  const world = fakeCi.fakeCi({
    runs: [fakeCi.ciRun({ completedAt: 0 })],
    alerts: [fakeCi.alert({ state: 'fixed' }), fakeCi.alert({ number: 8, state: 'dismissed' })],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

test('the alerts are read for the PR, after its run passed', async () => {
  const world = fakeCi.fakeCi({ runs: [fakeCi.ciRun({ completedAt: 4 })] });
  await ciGate.main([], world.deps);
  const reads = world.calls.filter((call) => call.args.some((arg) => arg.includes('code-scanning/alerts')));
  assert.equal(reads.length, 1, 'one alerts read');
  assert.match(reads[0]?.args.find((arg) => arg.includes('code-scanning/alerts')) ?? '', /[?&]pr=12(&|$)/);
  assert.equal(reads[0]?.minute, 4);
});

// Condition 5 (#608 Q3 A): every merge state GitHub lists gets one verdict. CLEAN and HAS_HOOKS pass, UNSTABLE and
// UNKNOWN wait within the UNSTABLE wait, the rest fail with the state named.

const MERGE_STATES = ['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE'];
const PASSING = ['CLEAN', 'HAS_HOOKS'];
const WAITING = ['UNKNOWN', 'UNSTABLE'];

for (const state of MERGE_STATES.filter((listed) => PASSING.includes(listed))) {
  test(`merge state ${state} passes condition 5`, async () => {
    const world = fakeCi.fakeCi({ pr: { mergeStateStatus: state }, runs: [fakeCi.ciRun({ completedAt: 0 })] });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 0);
    assert.equal(result.lines.at(-1), 'passed: every condition holds');
    assert.equal(world.minute(), 0);
  });
}

for (const state of MERGE_STATES.filter((listed) => !PASSING.includes(listed) && !WAITING.includes(listed))) {
  test(`merge state ${state} fails condition 5 at once, naming the state`, async () => {
    const world = fakeCi.fakeCi({ pr: { mergeStateStatus: state }, runs: [fakeCi.ciRun({ completedAt: 0 })] });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    assert.equal(result.lines.at(-1), `failed: condition 5, merge state: PR #12 reads ${state}`);
    assert.equal(world.minute(), 0);
  });
}

for (const state of WAITING) {
  test(`merge state ${state} is read again until it reads CLEAN, then passes`, async () => {
    const world = fakeCi.fakeCi({
      pr: { mergeStateStatus: state },
      prChanges: [{ fromMinute: 3, pr: { mergeStateStatus: 'CLEAN' } }],
      runs: [fakeCi.ciRun({ completedAt: 0 })],
    });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 0);
    assert.equal(result.lines.at(-1), 'passed: every condition holds');
    assert.equal(world.minute(), 3);
  });

  test(`merge state ${state} through the UNSTABLE wait, counted from its first read, fails condition 5`, async () => {
    const world = fakeCi.fakeCi({ pr: { mergeStateStatus: state }, runs: [fakeCi.ciRun({ completedAt: 2 })] });
    const result = await ciGate.main(['--unstable-wait', '4'], world.deps);
    assert.equal(result.code, 1);
    assert.equal(result.lines.at(-1), `failed: condition 5, merge state: PR #12 still reads ${state} after 4 minutes`);
    assert.equal(world.minute(), 6);
  });
}

test('an unlisted merge state fails condition 5, naming it', async () => {
  const world = fakeCi.fakeCi({ pr: { mergeStateStatus: 'QUEUED' }, runs: [fakeCi.ciRun({ completedAt: 0 })] });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 5, merge state: PR #12 reads QUEUED');
});

test('the merge state is read once the run passed, not from the first read of the PR', async () => {
  const world = fakeCi.fakeCi({
    pr: { mergeStateStatus: 'BLOCKED' },
    prChanges: [{ fromMinute: 5, pr: { mergeStateStatus: 'CLEAN' } }],
    runs: [fakeCi.ciRun({ completedAt: 8 })],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.equal(result.lines.at(-1), 'passed: every condition holds');
});

test('the deadline ends the UNSTABLE wait before its own cap and names that wait', async () => {
  const world = fakeCi.fakeCi({ pr: { mergeStateStatus: 'UNSTABLE' }, runs: [fakeCi.ciRun({ completedAt: 4 })] });
  const result = await ciGate.main(['--deadline', '6'], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), "failed: deadline: 6 minutes ran out waiting on PR #12's merge state UNSTABLE");
  assert.equal(world.minute(), 6);
});

// A draft (#608 Q2 A): conditions 1 to 4 only, condition 5 skipped and said so; the Flow runs the gate again after
// pr-ready.

test('a draft PR whose conditions 1 to 4 hold passes with condition 5 skipped, and says so', async () => {
  const world = fakeCi.fakeCi({
    pr: { isDraft: true, mergeStateStatus: 'BLOCKED' },
    runs: [fakeCi.ciRun({ completedAt: 0 })],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 0);
  assert.ok(result.lines.includes('skipped: condition 5, merge state: PR #12 is a draft'), result.lines.join('\n'));
  assert.equal(result.lines.at(-1), 'passed: conditions 1 to 4 hold');
});

test('a draft PR with an open alert still fails condition 4', async () => {
  const world = fakeCi.fakeCi({
    pr: { isDraft: true },
    runs: [fakeCi.ciRun({ completedAt: 0 })],
    alerts: [fakeCi.alert()],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(
    result.lines.at(-1),
    'failed: condition 4, code scanning: PR #12 has open alerts #7 js/bad-code-sanitization (lib/render.ts:40)',
  );
});

// The final read of the PR (#608 review r1 F2): condition 1 again once the run passed, on a draft as on a ready PR.

for (const isDraft of [false, true]) {
  const kind = isDraft ? 'a draft' : 'a ready PR';
  test(`on ${kind}, a head that moves during the run fails condition 1, naming both heads`, async () => {
    const world = fakeCi.fakeCi({
      pr: { isDraft },
      prChanges: [{ fromMinute: 2, pr: { headRefOid: 'dead0001' } }],
      runs: [fakeCi.ciRun({ completedAt: 4 })],
    });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    assert.equal(
      result.lines.at(-1),
      `failed: condition 1, mergeable: PR #12's head is dead0001, not the branch's ${HEAD}`,
    );
  });

  test(`on ${kind}, a conflict that appears during the run fails condition 1`, async () => {
    const world = fakeCi.fakeCi({
      pr: { isDraft },
      prChanges: [{ fromMinute: 2, pr: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } }],
      runs: [fakeCi.ciRun({ completedAt: 4 })],
    });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    assert.equal(result.lines.at(-1), 'failed: condition 1, mergeable: PR #12 reads CONFLICTING');
  });
}

test('a draft made ready during the run is judged on condition 5', async () => {
  const world = fakeCi.fakeCi({
    pr: { isDraft: true, mergeStateStatus: 'BLOCKED' },
    prChanges: [{ fromMinute: 2, pr: { isDraft: false } }],
    runs: [fakeCi.ciRun({ completedAt: 4 })],
  });
  const result = await ciGate.main([], world.deps);
  assert.equal(result.code, 1);
  assert.equal(result.lines.at(-1), 'failed: condition 5, merge state: PR #12 reads BLOCKED');
});

// Every gh call the gate makes (#608 review r1 F1 and F3), by its first words, the minute it is first made in its
// world, and the condition a failure in it names; the run completes at minute 4, and the dispatch's world lists none.
const GH_CALLS = [
  { call: 'pr view', fromMinute: 0, runs: undefined, step: 'condition 1, mergeable' },
  { call: 'run list', fromMinute: 0, runs: undefined, step: 'condition 2, run found' },
  { call: 'workflow run', fromMinute: 0, runs: [], step: 'condition 2, run found' },
  { call: 'run view', fromMinute: 0, runs: undefined, step: 'condition 3, run passed' },
  { call: 'api', fromMinute: 0, runs: undefined, step: 'condition 4, code scanning' },
  { call: 'pr view', fromMinute: 4, runs: undefined, step: 'conditions 1 and 5, the final PR read' },
];
const worldOf = ({ call, fromMinute, runs }: (typeof GH_CALLS)[number], fault: Partial<fakeCi.FakeCiFault>) =>
  fakeCi.fakeCi({ runs: runs ?? [fakeCi.ciRun({ completedAt: 4 })], fault: { call, fromMinute, ...fault } });
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const site of GH_CALLS) {
  const ranOut = new RegExp(`^failed: deadline: 28 minutes ran out on gh ${site.call} .*\\(${escaped(site.step)}\\)$`);

  test(`gh ${site.call} in ${site.step} that stalls is cut at the deadline, which the last line names`, async () => {
    const world = worldOf(site, { takesMinutes: 40 });
    const result = await ciGate.main(['--find-cap', '28', '--unstable-wait', '28'], world.deps);
    assert.equal(result.code, 1);
    assert.match(result.lines.at(-1) ?? '', ranOut);
    assert.equal(world.minute(), 28);
  });

  test(`gh ${site.call} in ${site.step} that answers past the deadline is refused`, async () => {
    const world = worldOf(site, { takesMinutes: 40, ignoresTimeout: true });
    const result = await ciGate.main(['--find-cap', '28', '--unstable-wait', '28'], world.deps);
    assert.equal(result.code, 1);
    assert.match(result.lines.at(-1) ?? '', ranOut);
  });

  test(`gh ${site.call} in ${site.step} that fails ends on its condition and its error`, async () => {
    const world = worldOf(site, { error: 'HTTP 401: Bad credentials' });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    assert.equal(result.lines.at(-1), `failed: ${site.step}: HTTP 401: Bad credentials`);
    assert.match(result.detail ?? '', /HTTP 401: Bad credentials/);
  });
}

// The dispatch's answer is never read, so only the reads are given one they cannot read.
for (const site of GH_CALLS.filter((listed) => listed.call !== 'workflow run')) {
  test(`gh ${site.call} in ${site.step} answering in a shape the gate cannot read ends on its condition`, async () => {
    const world = worldOf(site, { answer: 'null' });
    const result = await ciGate.main([], world.deps);
    assert.equal(result.code, 1);
    const named = new RegExp(`^failed: ${escaped(site.step)}: gh ${site.call} .* gave answer `);
    assert.match(result.lines.at(-1) ?? '', named);
  });
}

// Every gh call made inside a capped wait (#608 review r2 D2 A): the find cap and the two UNSTABLE waits end each call
// in them as the deadline does, and the line names that wait. Each world's call faults from `fromMinute`; a late
// answer would let the gate pass, so only the cap stops it.
const CAPPED_CALLS = [
  {
    call: 'pr view',
    step: 'condition 1, mergeable',
    argv: ['--unstable-wait', '1', '--poll', '0.5'],
    world: { pr: { mergeable: 'UNKNOWN' }, prChanges: [{ fromMinute: 0.5, pr: { mergeable: 'MERGEABLE' } }] },
    fromMinute: 0.5,
    capMinutes: 1,
    endsAt: 1,
  },
  {
    call: 'run list',
    step: 'condition 2, run found',
    argv: ['--find-cap', '1'],
    world: { runs: [fakeCi.ciRun({ listedAt: 0.5, completedAt: 4 })] },
    fromMinute: 0,
    capMinutes: 1,
    endsAt: 1,
  },
  {
    call: 'workflow run',
    step: 'condition 2, run found',
    argv: ['--find-cap', '6'],
    world: { runs: [] },
    fromMinute: 0,
    capMinutes: 6,
    endsAt: 6,
  },
  {
    call: 'pr view',
    step: 'conditions 1 and 5, the final PR read',
    argv: ['--unstable-wait', '1', '--poll', '0.5'],
    world: {
      pr: { mergeStateStatus: 'UNSTABLE' },
      prChanges: [{ fromMinute: 4.5, pr: { mergeStateStatus: 'CLEAN' } }],
      runs: [fakeCi.ciRun({ completedAt: 4 })],
    },
    fromMinute: 4.5,
    capMinutes: 1,
    endsAt: 5,
  },
];

for (const site of CAPPED_CALLS) {
  const wait = `${site.step}'s ${site.capMinutes}-minute wait`;
  const ranOut = new RegExp(
    `^failed: ${escaped(site.step)}: the ${site.capMinutes}-minute wait ran out on gh ${site.call} `,
  );
  const worldOfCapped = (fault: Partial<fakeCi.FakeCiFault>) =>
    fakeCi.fakeCi({ ...site.world, fault: { call: site.call, fromMinute: site.fromMinute, ...fault } });

  test(`gh ${site.call} that stalls in ${wait} is cut at its end, which the last line names`, async () => {
    const world = worldOfCapped({ takesMinutes: 40 });
    const result = await ciGate.main(site.argv, world.deps);
    assert.equal(result.code, 1);
    assert.match(result.lines.at(-1) ?? '', ranOut);
    assert.equal(world.minute(), site.endsAt);
  });

  test(`gh ${site.call} that answers past the end of ${wait} is refused`, async () => {
    const world = worldOfCapped({ takesMinutes: 2, ignoresTimeout: true });
    const result = await ciGate.main(site.argv, world.deps);
    assert.equal(result.code, 1);
    assert.match(result.lines.at(-1) ?? '', ranOut);
    assert.ok(
      world.minute() < ciGate.DEFAULTS.deadlineMinutes,
      `answered at minute ${world.minute()}, not inside the deadline`,
    );
  });
}

// A read due at a capped wait's end is not made, so what settles only then does not count (#608 review r2 D2 A).
const SETTLES_AT_CAP = [
  {
    wait: 'the UNSTABLE wait of condition 1',
    argv: ['--unstable-wait', '1'],
    world: {
      pr: { mergeable: 'UNKNOWN' },
      prChanges: [{ fromMinute: 1, pr: { mergeable: 'MERGEABLE' } }],
      runs: [fakeCi.ciRun({ completedAt: 4 })],
    },
    line: 'failed: condition 1, mergeable: PR #12 still reads UNKNOWN after 1 minutes',
    endsAt: 1,
  },
  {
    wait: 'the find cap',
    argv: ['--find-cap', '3'],
    world: { runs: [fakeCi.ciRun({ listedAt: 3, completedAt: 4 })] },
    line: `failed: condition 2, run found: no ci run for ${HEAD} within 3 minutes`,
    endsAt: 3,
  },
  {
    wait: 'the UNSTABLE wait of condition 5',
    argv: ['--unstable-wait', '1'],
    world: {
      pr: { mergeStateStatus: 'UNSTABLE' },
      prChanges: [{ fromMinute: 5, pr: { mergeStateStatus: 'CLEAN' } }],
      runs: [fakeCi.ciRun({ completedAt: 4 })],
    },
    line: 'failed: condition 5, merge state: PR #12 still reads UNSTABLE after 1 minutes',
    endsAt: 5,
  },
];

for (const site of SETTLES_AT_CAP) {
  test(`what settles only at the end of ${site.wait} is not read, and the wait fails`, async () => {
    const world = fakeCi.fakeCi(site.world);
    const result = await ciGate.main(site.argv, world.deps);
    assert.equal(result.code, 1);
    assert.equal(result.lines.at(-1), site.line);
    assert.equal(world.minute(), site.endsAt);
  });
}
