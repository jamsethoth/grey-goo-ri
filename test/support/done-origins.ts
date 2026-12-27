// Every place a Ticket gg work done takes can come from, by the name its refusal gives it.
import type { TestContext } from 'node:test';
import * as interpreter from '../../lib/interpreter.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as approvalFlow from './approval-flow.ts';
import * as golden from './golden.ts';
import * as mergedTicket from './merged-ticket.ts';
import type * as runFixture from './run-fixture.ts';
import * as stoppedTicket from './stopped-ticket.ts';

// What gg work done is run on: a Ticket's repository, its fake gh and its deps.
// `run` is a later Run over the Ticket, as gg run would make it.
export interface Origin extends mergedTicket.Source {
  run: () => Promise<unknown>;
}

const ofRun = (fixture: runFixture.RunFixture): Origin => ({
  ...fixture,
  deps: fixture.options.deps,
  run: () => run.runTarget(fixture.options),
});

export const ORIGINS: Record<string, (t: TestContext) => Promise<Origin>> = {
  ...Object.fromEntries(
    ['needs-human', 'needs-replan', 'held', 'fault'].map((state) => [
      state,
      async (t: TestContext) => {
        const fixture = await stoppedTicket.faulted(t);
        const executionRecord = record.load(fixture.commonDir, 'ticket', golden.TICKET)!;
        executionRecord.state = state;
        record.save(executionRecord);
        return ofRun(fixture);
      },
    ]),
  ),
  abandoned: async (t) => ofRun(await stoppedTicket.abandonedByPerson(t)),
  'ready-for-qa': async (t) => ofRun(await mergedTicket.readyForQa(t)),
  Pending: async (t) => {
    const asked = await approvalFlow.approvalFixture(t);
    await interpreter.runExecution(asked.options);
    asked.gh.prs.get(golden.BRANCH)!.state = 'MERGED';
    return { ...asked, deps: asked.options.deps, run: () => approvalFlow.laterRun(asked) };
  },
};
