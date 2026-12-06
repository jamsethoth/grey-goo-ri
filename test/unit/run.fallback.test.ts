import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as run from '../../lib/run.ts';
import * as epicRun from '../support/epic-run.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as runFixture from '../support/run-fixture.ts';

const { TICKET } = runFixture;

// An Agent's fallback across a gg run (ADR 0037 points 2 and 6): the run fixture's implementer given a list, beside
// a backup Agent like it on the Harness `standby` with model-y, which answers each Ticket with the first Visit's
// responses and `responses`.
const ON_QUOTA = { 'failure.class': 'quota' };
function withStandbyBackup(fixture: runFixture.RunFixture, fallback: unknown[], responses = {}) {
  const { agents } = fixture.options.config.repository;
  agents.backup = { ...agents.implementer!, harness: 'standby', model: 'model-y' };
  agents.implementer!.fallback = fallback;
  fixture.options.harnesses.standby = golden.goldenHarness(join(fixture.root, 'transcripts', 'standby'), {
    ...structuredClone(golden.firstVisitResponses),
    ...responses,
  });
}
// Each agent Action Event of the Run as [ticket, vertex/attempt, the running Agent's model, the entry that picked it].
const agentsOfRun = (fixture: runFixture.RunFixture) =>
  fixture
    .readEvents()
    .map((event) => event as unknown as Record<string, unknown>)
    .filter((fields) => fields.type === 'action' && fields.agent)
    .map((fields) => [
      fields.ticket,
      `${String(fields.vertex)}/${String(fields.attempt)}`,
      fields.model,
      fields.fallback,
    ]);
// The Run's Ticket outcomes, or the error it threw, so a refused Run fails the case's assert and names its error.
const settledRun = (fixture: runFixture.RunFixture) =>
  run.runTarget(fixture.options).then(
    (results) => results.map((result) => [result.ticket, result.outcome]),
    (err: Error) => err.message,
  );

test('run.quota sends a later Ticket of the same gg run straight to the fallback', async (t) => {
  const fixture = runFixture.fixture(t, { issues: epicRun.epicOf([21, 22]) });
  fixture.options.target = epicRun.EPIC;
  fixture.options.config.user.maxParallel = 1;
  const redAttempt = (attempt: number) => keys.responseKey({ vertex: 'red', visit: 1, action: 'red', attempt });
  const quotaFailure = { files: {}, response: null, failure: { failureClass: 'quota', retryAfterMs: 0 } };
  epicRun.ticketHarnesses(fixture, [21, 22], {
    responses: { 21: { ...structuredClone(golden.firstVisitResponses), [redAttempt(1)]: quotaFailure } },
  });
  const onRunQuota = { 'run.quota': true };
  withStandbyBackup(
    fixture,
    [
      { use: 'backup', when: ON_QUOTA },
      { use: 'backup', when: onRunQuota },
    ],
    { [redAttempt(2)]: golden.firstVisitResponses[redAttempt(1)]! },
  );
  assert.deepEqual(await settledRun(fixture), [
    [21, 'ready-for-qa'],
    [22, 'ready-for-qa'],
  ]);
  const byQuota = { from: 'implementer', entry: 0, matched: ON_QUOTA };
  const byRunQuota = { from: 'implementer', entry: 1, matched: onRunQuota };
  assert.deepEqual(agentsOfRun(fixture), [
    [21, 'red/1', 'model-x', null],
    [21, 'red/2', 'model-y', byQuota],
    [21, 'green/1', 'model-y', byRunQuota],
    [22, 'red/1', 'model-y', byRunQuota],
    [22, 'green/1', 'model-y', byRunQuota],
  ]);
});

// Point 6: the Run starts with the failed Harness in run.unavailable, so the entry on it takes every Attempt of its
// Agent, and nothing runs on that Harness.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a Harness that fails preflight, covered by an entry on run.unavailable, runs its Agent on the fallback', async (t) => {
  const fixture = runFixture.fixture(t);
  const onUnavailable = { 'run.unavailable': true };
  withStandbyBackup(fixture, [{ use: 'backup', when: onUnavailable }]);
  fixture.options.config.repository.agents.implementer!.harness = 'down';
  const down = {
    ...golden.goldenHarness(join(fixture.root, 'transcripts', 'down'), {}),
    doctor: () =>
      Promise.resolve({ ok: false, checks: [{ name: 'login', ok: false, severity: 'error', message: 'logged out' }] }),
  };
  fixture.options.harnesses.down = down;
  assert.deepEqual(await settledRun(fixture), [[TICKET, 'ready-for-qa']]);
  const byUnavailable = { from: 'implementer', entry: 0, matched: onUnavailable };
  assert.deepEqual(agentsOfRun(fixture), [
    [TICKET, 'red/1', 'model-y', byUnavailable],
    [TICKET, 'green/1', 'model-y', byUnavailable],
  ]);
  assert.deepEqual(down.calls, [], 'no call on the failed Harness');
});
