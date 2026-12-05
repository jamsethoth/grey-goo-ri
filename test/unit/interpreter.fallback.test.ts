import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import type * as writeAhead from '../../lib/write-ahead.ts';
import { attemptsOf, branchMessages, loadTicket } from '../support/execution-reads.ts';
import * as fallbackFlow from '../support/fallback-flow.ts';
import { firstVisitWith } from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as reviewFlow from '../support/review-flow.ts';

const GREEN_CALL = keys.responseKey({ vertex: 'green', visit: 1, action: 'green' });

// An Agent's fallback (#611 Q2 A, ADR 0037 point 8): each fallback below is taken on a transient failure, the Vertex's
// own Agent having failed so once; its Agents differ from their Vertex's own by model and Persona.
const TRANSIENT_FAILURE = { files: {}, response: null, failure: { failureClass: 'transient', retryAfterMs: 0 } };
const ON_TRANSIENT = { 'failure.class': 'transient' };
const BACKUP = { name: 'backup', model: 'model-y', persona: { name: 'backup.md', bytes: '# backup\nStep in.\n' } };
const REVIEWER_BACKUP = {
  name: 'reviewer-backup',
  model: 'model-z',
  persona: { name: 'reviewer-backup.md', bytes: '# reviewer-backup\nJudge the diff too.\n' },
};
const takenFrom = (from: string) => ({ from, entry: 0, matched: ON_TRANSIENT });
// The review comment's template, naming the Agent that ran and the entry that picked it.
const NAMING_COMMENT =
  'Agent: {{agent.name}}{{#agent.fallback}}, fallback of {{from}} by entry {{entry}}{{/agent.fallback}}';

// The review Flow with green's implementer and the reviewer each failing their first Attempt transiently, each
// taken by its fallback, which then passes.
async function fallbackReviewRun(t: TestContext) {
  const attemptKey = (vertex: string, action: string, attempt: number) =>
    keys.responseKey({ vertex, visit: 1, action, attempt });
  const fixture = await reviewFlow.reviewFixture(
    t,
    {
      [attemptKey('green', 'green', 1)]: TRANSIENT_FAILURE,
      [attemptKey('green', 'green', 2)]: golden.firstVisitResponses[GREEN_CALL]!,
      [attemptKey('reviewer', 'review', 1)]: TRANSIENT_FAILURE,
      [attemptKey('reviewer', 'review', 2)]: reviewFlow.reviewed(reviewFlow.review('ok')),
    },
    {
      configure: (configured) => {
        const comment = configured.files['templates/review-comment.md']!.bytes;
        configured.files['templates/review-comment.md'] = golden.sourceFile(`${NAMING_COMMENT}\n${comment}`);
      },
    },
  );
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  fallbackFlow.withFallback(fixture, 'reviewer', [{ use: 'reviewer-backup', when: ON_TRANSIENT }], [REVIEWER_BACKUP]);
  const result = await interpreter.runExecution(fixture.options);
  return { ...fixture, result };
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("each call's evidence and agent Action Event name the Agent that ran it and the fallback entry that picked it", async (t) => {
  const fixture = await fallbackReviewRun(t);
  assert.equal(fixture.result.outcome, 'ready-for-qa');
  const evidence = loadTicket(fixture)
    .writeAheadLog.filter((entry) => entry.step === 'evidence' && entry.effect === 'call')
    .map((entry) => {
      const { vertex, attempt } = marker.partsOf(entry.actionMarker);
      const called = entry.evidence as writeAhead.CallEvidence;
      return [`${vertex}/${attempt}`, called.agent?.name, called.fallback];
    });
  assert.deepEqual(evidence, [
    ['red/1', 'implementer', null],
    ['green/1', 'implementer', null],
    ['green/2', 'backup', takenFrom('implementer')],
    ['reviewer/1', 'reviewer', null],
    ['reviewer/2', 'reviewer-backup', takenFrom('reviewer')],
  ]);
  const agentEvents = fixture
    .readEvents()
    .filter((event) => event.type === 'action' && event.agent)
    .map((event) => {
      const fields = event as unknown as Record<string, unknown>;
      return [`${String(fields.vertex)}/${String(fields.attempt)}`, fields.model, fields.fallback];
    });
  assert.deepEqual(agentEvents, [
    ['red/1', 'model-x', null],
    ['green/1', 'model-x', null],
    ['green/2', 'model-y', takenFrom('implementer')],
    ['reviewer/1', 'model-r', null],
    ['reviewer/2', 'model-z', takenFrom('reviewer')],
  ]);
});

test("the commit, the review comment and the PR's Provenance name the Agent that ran", async (t) => {
  const fixture = await fallbackReviewRun(t);
  const greenCommit = (await branchMessages(fixture))[1]!;
  assert.match(greenCommit, /^Gg-Vertex: green fake\/model-y\/high$/m);
  const [comment] = reviewFlow.prReviewComments(fixture);
  assert.match(comment!.body, /^Agent: reviewer-backup, fallback of reviewer by entry 0$/m);
  assert.match(comment!.body, /^_fake model-z \(high\), persona reviewer-backup\.md@/m);
  const body = fixture.gh.pr()!.body!;
  assert.match(body, /^\| green \| fake \| model-x \| /m, "the implementer's row");
  assert.match(body, /^\| green \| fake \| model-y \| /m, "the backup's row beside it");
  assert.match(body, /^\| reviewer \| fake \| model-z \| /m);
});

// Q3 A: each Agent's retries in an Action go under the Action's key, a fallback's with its name, so each spends its
// own budget; a caught failure gives the fallback its Attempt in place of the fixed row, spending nothing. Here the
// backup's own transient budget, 2, runs out while the implementer's is untouched.
test('a caught failure spends nothing, and a fallback spends its own retry budget to its limit', async (t) => {
  const greenAttempt = (attempt: number) => keys.responseKey({ vertex: 'green', visit: 1, action: 'green', attempt });
  const fixture = await golden.fixture(t, {
    responses: firstVisitWith(
      Object.fromEntries([1, 2, 3, 4].map((attempt) => [greenAttempt(attempt), TRANSIENT_FAILURE])),
    ),
  });
  fallbackFlow.withFallback(fixture, 'green', [{ use: 'backup', when: ON_TRANSIENT }], [BACKUP]);
  const { outcome } = await interpreter.runExecution(fixture.options);
  assert.equal(outcome, 'needs-human');
  assert.deepEqual(
    attemptsOf(fixture, 'green', 'green').map((event) => [
      event.attempt,
      (event as unknown as { model: string }).model,
    ]),
    [
      [1, 'model-x'],
      [2, 'model-y'],
      [3, 'model-y'],
      [4, 'model-y'],
    ],
  );
  assert.equal(attemptsOf(fixture, 'green', 'green').at(-1)!.rule.row, 'transient-exhausted');
  const actionKey = keys.retryKey({ vertex: 'green', visit: 1, action: 'green', recovery: 0 });
  const { retries } = loadTicket(fixture);
  assert.equal(retries[actionKey]?.transient ?? 0, 0, "the caught failure spent none of the implementer's budget");
  assert.equal(retries[`${actionKey}/backup`]?.transient, 2, "the backup's own budget, spent");
});
