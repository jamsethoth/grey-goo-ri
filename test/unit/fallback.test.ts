import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fallback from '../../lib/fallback.ts';
import * as outcome from '../../lib/outcome.ts';
import type * as visit from '../../lib/visit.ts';

// The walk before every Attempt (ADR 0037 point 3): from the Vertex's Agent, the first entry whose `when` holds picks
// the Agent, whose own list is read in turn; a failure is caught when an entry held and the walk ends at an Agent other
// than the one that failed. The Run Fields are about the Harness of the Agent whose list is read (point 2).

const QUOTA_TO_BACKUP: fallback.Entry = { use: 'backup', when: { 'failure.class': 'quota' } };

const agents = (listed: Record<string, fallback.Listed>) => new Map(Object.entries(listed));

// The Transition Table's resolution of an Attempt whose call failed with `failureClass`, after the retries it spent.
const failedWith = (failureClass: string, retries: outcome.Signals['retries'] = {}) =>
  outcome.resolve({
    result: { status: 'failed', response: null, failure: { failureClass } },
    claim: { valid: false, token: null, reason: null },
    checks: [],
    retries,
  });

test("with no entry holding, the Vertex's own Agent runs the Attempt and no entry is taken", () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({ implementer: { harness: 'codex', fallback: [QUOTA_TO_BACKUP] }, backup: { harness: 'claude' } }),
    vertex: 'red',
    visit: 1,
    last: null,
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, { agent: 'implementer', fallback: null, caught: false });
});

test('a quota failure an entry names is caught, and the Agent the entry names takes the next Attempt', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({ implementer: { harness: 'codex', fallback: [QUOTA_TO_BACKUP] }, backup: { harness: 'claude' } }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'implementer', resolution: failedWith('quota') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { 'failure.class': 'quota' } },
    caught: true,
  });
});

test('a failure no entry names is not caught, so its fixed row decides on the same Agent', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({ implementer: { harness: 'codex', fallback: [QUOTA_TO_BACKUP] }, backup: { harness: 'claude' } }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'implementer', resolution: failedWith('unknown') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, { agent: 'implementer', fallback: null, caught: false });
});

// ADR 0037 point 3 (#611 Clarify round 3): with no entry holding after the fallback's own failure, the walk goes back
// to the Vertex's own Agent, yet nothing caught the failure, so its fixed row decides whether that Agent gets an
// Attempt.
test("a fallback's failure no entry names returns the walk to the Vertex's own Agent, not caught", () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({ implementer: { harness: 'codex', fallback: [QUOTA_TO_BACKUP] }, backup: { harness: 'claude' } }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'backup', resolution: failedWith('transient') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, { agent: 'implementer', fallback: null, caught: false });
});

test('the first entry whose when holds picks the Agent, though a later one holds too', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({
      implementer: {
        harness: 'codex',
        fallback: [
          { use: 'opus', when: { 'failure.class': 'transient' } },
          QUOTA_TO_BACKUP,
          { use: 'opus', when: { vertex: 'red' } },
        ],
      },
      backup: { harness: 'claude' },
      opus: { harness: 'claude' },
    }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'implementer', resolution: failedWith('quota') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice.fallback, { from: 'implementer', entry: 1, matched: { 'failure.class': 'quota' } });
  assert.equal(choice.agent, 'backup');
});

test('an entry on visit >= 3 picks its Agent from the third Visit, and not at the second', () => {
  const listed = agents({
    implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { visit: { '>=': 3 } } }] },
    backup: { harness: 'claude' },
  });
  const atVisit = (visitNumber: number) =>
    fallback.choose({
      start: 'implementer',
      agents: listed,
      vertex: 'reviewer',
      visit: visitNumber,
      last: null,
      run: fallback.runFields(),
    });
  assert.deepEqual(atVisit(2), { agent: 'implementer', fallback: null, caught: false });
  assert.deepEqual(atVisit(3), {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { visit: { '>=': 3 } } },
    caught: false,
  });
});

// ADR 0037 point 2 (D2 A): `outcome` is the engine Outcome the last Attempt gave, so an entry on harness-transient
// takes the fallback once the transient budget is spent, and the retries before it stay the Agent's own.
test('an entry on outcome harness-transient catches a transient failure only once its budget is spent', () => {
  const listed = agents({
    implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { outcome: 'harness-transient' } }] },
    backup: { harness: 'claude' },
  });
  const after = (resolution: visit.TableResolution) =>
    fallback.choose({
      start: 'implementer',
      agents: listed,
      vertex: 'red',
      visit: 1,
      last: { agent: 'implementer', resolution },
      run: fallback.runFields(),
    });
  assert.deepEqual(after(failedWith('transient', { transient: 1 })), {
    agent: 'implementer',
    fallback: null,
    caught: false,
  });
  assert.deepEqual(after(failedWith('transient', { transient: 2 })), {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { outcome: 'harness-transient' } },
    caught: true,
  });
});

test("a chain reads each picked Agent's own list, and names the last entry taken", () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({
      implementer: { harness: 'codex', fallback: [{ use: 'senior', when: { 'failure.class': 'quota' } }] },
      senior: { harness: 'claude', fallback: [{ use: 'backup', when: { vertex: 'red' } }] },
      backup: { harness: 'gemini' },
    }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'implementer', resolution: failedWith('quota') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, {
    agent: 'backup',
    fallback: { from: 'senior', entry: 0, matched: { vertex: 'red' } },
    caught: true,
  });
});

// A later Ticket of the same gg run, with no failure of its own, goes straight to the fallback once its Agent's
// Harness gave a quota failure (ADR 0037 point 7).
test('run.quota holds for the Harness of the Agent whose list is read, and for no other', () => {
  const listed = agents({
    implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { 'run.quota': true } }] },
    backup: { harness: 'claude' },
  });
  const withQuotaOn = (harness: string) => {
    const run = fallback.runFields();
    run.quota.add(harness);
    return fallback.choose({ start: 'implementer', agents: listed, vertex: 'red', visit: 1, last: null, run });
  };
  assert.deepEqual(withQuotaOn('codex'), {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { 'run.quota': true } },
    caught: false,
  });
  assert.deepEqual(withQuotaOn('claude'), { agent: 'implementer', fallback: null, caught: false });
});

test('run.unavailable holds for an Agent on a Harness preflight found unavailable', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({
      implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { 'run.unavailable': true } }] },
      backup: { harness: 'claude' },
    }),
    vertex: 'red',
    visit: 1,
    last: null,
    run: fallback.runFields(['codex']),
  });
  assert.deepEqual(choice, {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { 'run.unavailable': true } },
    caught: false,
  });
});

test('a gg run starts with no quota failure and the Harnesses preflight found unavailable', () => {
  assert.deepEqual(fallback.runFields(['codex']), { quota: new Set(), unavailable: new Set(['codex']) });
});

// ADR 0037 point 3: the walk after a fallback's own quota failure ends at that fallback again, so the failure is not
// caught and its fixed row decides.
test('a fallback that fails the way its entry names is not caught, so it does not loop', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({ implementer: { harness: 'codex', fallback: [QUOTA_TO_BACKUP] }, backup: { harness: 'claude' } }),
    vertex: 'red',
    visit: 1,
    last: { agent: 'backup', resolution: failedWith('quota') },
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { 'failure.class': 'quota' } },
    caught: false,
  });
});

// #610 refuses a cycle; until then the walk stops at an Agent it has already visited, so a cycle cannot hang a Run.
test('a cycle ends the walk at the last Agent before it would return to one already visited', () => {
  const choice = fallback.choose({
    start: 'implementer',
    agents: agents({
      implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { vertex: 'red' } }] },
      backup: { harness: 'claude', fallback: [{ use: 'implementer', when: { vertex: 'red' } }] },
    }),
    vertex: 'red',
    visit: 1,
    last: null,
    run: fallback.runFields(),
  });
  assert.deepEqual(choice, {
    agent: 'backup',
    fallback: { from: 'implementer', entry: 0, matched: { vertex: 'red' } },
    caught: false,
  });
});

// ADR 0037 points 4 and 7: every fixed row a failure fires may be caught but cleanup-unconfirmed and
// integrity-violation, which stop before the list is read; `claimed` is no failure.
const CAUGHT_BY_ROW: Record<string, boolean> = {
  'cleanup-unconfirmed': false,
  'integrity-violation': false,
  'transient-retry': true,
  'transient-exhausted': true,
  'run-stop': true,
  'timeout-retry': true,
  'timeout-exhausted': true,
  'unknown-failure': true,
  'parse-retry': true,
  'parse-exhausted': true,
  'handed-off': true,
  'handoff-exhausted': true,
  claimed: false,
};
// A resolution at `row`, which is all of it that catching reads.
const atRow = (row: visit.FixedRow): visit.TableResolution => ({
  outcome: row,
  direction: 'stop',
  rule: { table: 'fixed', row },
  row,
  check: null,
  retryAfterMs: null,
  retryKind: null,
  failureClass: null,
});

test('every fixed row is caught by an entry that holds, but cleanup-unconfirmed, integrity and claimed', () => {
  assert.deepEqual(
    outcome.FIXED_ROWS.map(({ name }) => name),
    Object.keys(CAUGHT_BY_ROW),
  );
  const listed = agents({
    implementer: { harness: 'codex', fallback: [{ use: 'backup', when: { vertex: 'red' } }] },
    backup: { harness: 'claude' },
  });
  const caught = Object.fromEntries(
    outcome.FIXED_ROWS.map(({ name }) => [
      name,
      fallback.choose({
        start: 'implementer',
        agents: listed,
        vertex: 'red',
        visit: 1,
        last: { agent: 'implementer', resolution: atRow(name) },
        run: fallback.runFields(),
      }).caught,
    ]),
  );
  assert.deepEqual(caught, CAUGHT_BY_ROW);
});

// Q4 A and ADR 0037 point 6: at gg run start there is no Visit and no failure yet, so an entry on any value of the
// Visit, the Failure Class or the engine Outcome never covers a failed Harness.
const AT_PREFLIGHT_NEVER = [
  { visit: { '>=': 1 } },
  ...Object.keys(outcome.FAILURE_CLASSES).map((failureClass) => ({ 'failure.class': failureClass })),
  ...outcome.HARNESS_OUTCOMES.map((engineOutcome) => ({ outcome: engineOutcome })),
];
for (const condition of AT_PREFLIGHT_NEVER) {
  test(`an entry on ${JSON.stringify(condition)} never covers a failed Harness at preflight`, () => {
    const place = (when: Record<string, unknown>) => ({
      id: 'green',
      vertex: {
        use: 'implementer',
        agent: { harness: 'down', fallback: [{ use: 'backup', when }] },
        fallbacks: { backup: { harness: 'up' } },
      },
    });
    const failed = new Set(['down']);
    assert.equal(fallback.covers(place({ 'run.unavailable': true }) as never, 'implementer', failed), true);
    assert.equal(
      fallback.covers(place({ 'run.unavailable': true, ...condition }) as never, 'implementer', failed),
      false,
    );
  });
}
