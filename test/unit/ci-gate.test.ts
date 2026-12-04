import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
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
