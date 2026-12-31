// A small Flow in which a review sends its changes to a fix until it answers ok, run over the fake git with each call's
// real start commit, for cases on what changed since an earlier Visit (#785). A case may add to it or replace a part.
import type { TestContext } from 'node:test';
import * as procedures from '../../lib/procedures.ts';
import type * as fakeHarness from './fake-harness.ts';
import * as golden from './golden.ts';
import * as keys from './keys.ts';
import * as ownerBatchFlow from './owner-batch-flow.ts';

const RESPONSE = procedures.object({
  claim: { type: 'string', enum: ['ok', 'changes', 'blocked'] },
  summary: procedures.STRING,
});
const FIXED = procedures.object({ claim: { type: 'string', enum: ['ok'] }, summary: procedures.STRING });
const PROCEDURES = {
  review: {
    access: 'read-only',
    claimTokens: { ok: { requires: [] }, changes: { requires: [] }, blocked: { stop: true } },
    actions: [
      { id: 'review', do: 'agent', brief: 'review.md', schema: 'review.schema.json', since: 'inputs.lastRead' },
    ],
    passed: [{ when: { claim: 'changes' }, outcome: 'changes' }],
  },
  fix: {
    claimTokens: { ok: { requires: ['answered'] } },
    actions: [
      { id: 'fix', do: 'agent', brief: 'fix.md', schema: 'fix.schema.json' },
      { id: 'answered', do: 'check', kind: 'response', field: 'claim', is: 'ok' },
      { id: 'commit', do: 'commit', type: 'fix' },
    ],
  },
};
// The commit the last review that answered started from, as a Vertex's input.
export const LAST_READ = { lastRead: { from: 'review.review.startCommit', optional: true } };
const VERTICES = {
  review: {
    use: 'reviewer',
    procedure: 'review',
    inputs: LAST_READ,
    route: { ok: { end: 'needs-human' }, changes: { to: 'fix', max: 9, exhausted: { end: 'needs-human' } } },
  },
  fix: { use: 'implementer', procedure: 'fix', route: { ok: 'review' } },
};

export const answer = (vertex: string, visit: number, claim: string, files = {}): fakeHarness.ScriptedResponses => ({
  [keys.responseKey({ vertex, visit, action: vertex })]: { files, response: { claim, summary: 'Done.' } },
});

interface Changes {
  brief?: string;
  procedures?: Record<string, object>;
  vertices?: Record<string, object>;
}
// `gg run` over this Flow, the review's Brief `brief`. The fake Integrity Assertions save one fixed head for every
// call, so each call's baseline here takes the fake git's own.
export function reviewFixRun(t: TestContext, responses: fakeHarness.ScriptedResponses, changes: Changes = {}) {
  const fixture = ownerBatchFlow.ticketRun(t, responses);
  const { config, deps } = fixture.options;
  const ticket = {
    entry: 'review',
    routes: { '*': { end: 'needs-human' } },
    vertices: { ...VERTICES, ...changes.vertices },
  };
  Object.assign(config.repository.agents, { implementer: golden.implementerAgent('reviewer.md') });
  Object.assign(config.repository, {
    procedures: { ...PROCEDURES, ...changes.procedures },
    flows: { default: { actionCap: 100, ticket } },
  });
  Object.assign(config.files.repository!, {
    'review.md': golden.sourceFile(changes.brief ?? 'Review.\n'),
    'fix.md': golden.sourceFile('Fix.\n'),
    'review.schema.json': golden.sourceFile(JSON.stringify(RESPONSE)),
    'fix.schema.json': golden.sourceFile(JSON.stringify(FIXED)),
  });
  const fixed = deps.integrity!;
  deps.integrity = {
    ...fixed,
    takeBaseline: async (options) => ({
      ...(await fixed.takeBaseline(options)),
      head: await deps.git.headSha(options.record.worktree),
    }),
  };
  return fixture;
}
