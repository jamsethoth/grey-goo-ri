// A small Flow that puts a review's items to the owner: review, whose items an items-kept Check holds and whose one
// recovery pass asks again -> ask, which posts the batch and waits. `again` goes back to review, and `unclear` posts
// why the reply did not fit, then asks again. `ticketRun` builds `gg run` over it and runs nothing.
import type { TestContext } from 'node:test';
import * as marker from '../../lib/marker.ts';
import * as procedures from '../../lib/procedures.ts';
import * as run from '../../lib/run.ts';
import * as approvalFlow from './approval-flow.ts';
import type * as fakeHarness from './fake-harness.ts';
import * as golden from './golden.ts';
import * as keys from './keys.ts';
import * as runFixture from './run-fixture.ts';

export const WHY_UNCLEAR = 'The reply names no item.';

const RESPONSE = procedures.object({
  claim: { type: 'string', enum: ['ok', 'blocked'] },
  items: { type: 'array', items: procedures.object({ id: procedures.STRING, text: procedures.STRING }) },
  settled: { type: 'array', items: procedures.object({ id: procedures.STRING, why: procedures.STRING }) },
});
const FILES = {
  'reviewer.md': 'You review the change.\n',
  'review.md': 'Review Ticket {{ticket.number}}.\n',
  'review.schema.json': JSON.stringify(RESPONSE),
  'recover.md': 'These Checks failed:\n{{#sections}}\n{{.}}\n{{/sections}}\n',
  'batch.md': '### The batch\n{{#inputs.items}}\n- {{id}}: {{text}}\n{{/inputs.items}}\n\n{{marker}}\n',
  'unclear.md': `${WHY_UNCLEAR}\n\n{{marker}}\n`,
};
const PROCEDURES = {
  review: {
    access: 'read-only',
    claimTokens: { ok: { requires: ['kept'] }, blocked: { stop: true } },
    recover: { max: 1, brief: 'recover.md' },
    actions: [
      { id: 'review', do: 'agent', brief: 'review.md', schema: 'review.schema.json' },
      { id: 'kept', do: 'check', kind: 'items-kept', lists: [{ list: 'items', fields: ['text'] }], settled: 'settled' },
    ],
  },
  ask: {
    actions: [
      { id: 'batch', do: 'comment', target: 'ticket', body: 'batch.md' },
      { id: 'ask', do: 'await-approval', decisions: ['again', 'unclear'] },
    ],
  },
  unclear: { actions: [{ id: 'why', do: 'comment', target: 'ticket', body: 'unclear.md' }] },
};
const bounded = (to: string) => ({ to, max: 3, exhausted: { end: 'needs-human' } });
const FLOW = {
  actionCap: 100,
  ticket: {
    entry: 'review',
    routes: { '*': { end: 'needs-human' } },
    vertices: {
      review: { use: 'reviewer', procedure: 'review', route: { ok: 'ask' } },
      ask: {
        procedure: 'ask',
        inputs: { items: { from: 'review.review.response.items' } },
        route: { again: bounded('review'), unclear: bounded('unclear') },
      },
      unclear: { procedure: 'unclear', route: { ok: 'ask' } },
    },
  },
};

interface Lists {
  items?: { id: string; text: string }[];
  settled?: { id: string; why: string }[];
}
// The review's Visit `visit` answering with `lists`, in its first pass or in recovery pass `recovery`.
export const reviewed = (visit: number, lists: Lists, recovery = 0): fakeHarness.ScriptedResponses => ({
  [keys.responseKey({ vertex: 'review', visit, action: 'review', recovery })]: {
    files: {},
    response: { claim: 'ok', items: [], settled: [], ...lists },
  },
});

// `gg run` on the fixture's Ticket over this Flow, with approvalFlow.OWNER holding write permission.
export function ticketRun(
  t: TestContext,
  responses: fakeHarness.ScriptedResponses,
  { git }: Pick<runFixture.RunFixtureOptions, 'git'> = {},
) {
  const fixture = runFixture.fixture(t, { responses, git });
  const { repository } = fixture.options.config;
  const reviewer = { ...golden.implementerAgent('reviewer.md'), access: 'read-only' };
  Object.assign(repository, { agents: { reviewer }, procedures: PROCEDURES, flows: { default: FLOW } });
  const files = Object.fromEntries(Object.entries(FILES).map(([name, text]) => [name, golden.sourceFile(text)]));
  Object.assign(fixture.options.config.files, { repository: files });
  fixture.gh.permissions.set(approvalFlow.OWNER, 'write');
  return fixture;
}

// What one `gg run` came to: how the Ticket ended and what it printed.
export async function ran(fixture: runFixture.RunFixture, resume?: run.RunOptions['resume']) {
  const printedFrom = fixture.logs.length;
  const [result] = await run.runTarget({ ...fixture.options, ...(resume && { resume }) });
  return { result, printed: fixture.logs.slice(printedFrom).join('\n') };
}

// The owner answers the waiting batch with `decision`, and gg run goes on.
export function answered(fixture: runFixture.RunFixture, decision: 'again' | 'unclear') {
  fixture.gh.humanComments('My answer.', approvalFlow.OWNER);
  fixture.gh.humanAddsLabel(`gg:decide:ask:${decision}`, approvalFlow.OWNER);
  return ran(fixture);
}

// A person stops the Ticket while its batch waits, and gg work resume goes on at review, with no Decision on the batch.
export async function stoppedAndResumed(fixture: runFixture.RunFixture) {
  fixture.gh.humanAddsLabel('gg:state:needs-human', approvalFlow.OWNER);
  await ran(fixture);
  return ran(fixture, { vertex: 'review' });
}

// The batch comments on the Ticket, a cut one starting with its fence line, and each Brief the review's Visit `visit`
// received, one a pass.
export const batches = (fixture: runFixture.RunFixture) =>
  fixture.comments().filter((body) => body.includes('### The batch'));
export const briefs = (fixture: runFixture.RunFixture, visit: number) =>
  fixture.harness.calls
    .filter((made) => {
      const parts = marker.partsOf(made.marker);
      return parts.vertex === 'review' && parts.visit === String(visit);
    })
    .map(({ brief }) => brief);
