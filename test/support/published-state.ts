// What a refused verb leaves alone: the Ticket's record, the Agents, and everything gg publishes.
import * as executionReads from './execution-reads.ts';
import * as runFixture from './run-fixture.ts';

// The state now, to compare with the one before the verb. `origin` is the Ticket branch's commit on origin, or null.
export const snapshot = async (fixture: runFixture.RunFixture) => ({
  executionRecord: executionReads.loadTicket(fixture),
  agentCalls: fixture.harness.calls.length,
  comments: fixture.comments(),
  labelAdds: fixture.labelAdds(),
  pr: structuredClone(fixture.gh.pr()),
  resumes: fixture.readEvents().filter((event) => event.type === 'ticket_resumed').length,
  origin: await fixture.options.deps.git.remoteSha(fixture.mainRoot, runFixture.BRANCH),
});
