// The gg commands it is given, one after another through bin/gg.ts in a process of its own, on the Ticket of
// owner-batch-flow.ts, whose ask waits for `again` or `unclear`: real git, the fake GitHub and the fake Harness. After
// each command's own output it prints a NUL, what the command left as JSON (`After`), and another NUL.
// Arguments: the name the repository declares its one Flow under, then the commands as JSON, a list of argument lists.
// Its repository goes under the temp directory its caller names in TEMP and TMPDIR.
// The test runner also loads this file with no arguments, where it does nothing.
import type { TestContext } from 'node:test';
import * as record from '../../lib/record.ts';
import * as fakeGh from './fake-gh.ts';
import * as ggMainOnFixture from './gg-main-on-fixture.ts';
import * as ownerBatchFlow from './owner-batch-flow.ts';
import * as runFixture from './run-fixture.ts';

export interface After {
  exitCode: number;
  labels: string[];
  // Each Decision gg run has taken at the ask, and the Visits the review has made, which only `again` adds to.
  decisions: unknown[];
  reviewVisits: number;
}

const [flowName, commands] = process.argv.slice(2);
if (flowName !== undefined && commands !== undefined) {
  const items = [{ id: 'R1', text: 'the name add' }];
  const responses = { ...ownerBatchFlow.reviewed(1, { items }), ...ownerBatchFlow.reviewed(2, { items }) };
  // The caller removes the directory once this process has ended.
  const context = { after: () => {} } as unknown as TestContext;
  const fixture = ownerBatchFlow.ticketRun(context, responses, { git: 'real' });
  const { repository } = fixture.options.config;
  repository.flows = { [flowName]: repository.flows.default! };
  // The fake records each comment and label edit as GG_LOGIN's, here the person who answers.
  fixture.gh.permissions.set(fakeGh.GG_LOGIN, 'write');
  const gg = ggMainOnFixture.ggMain(fixture);
  for (const command of JSON.parse(commands) as string[][]) {
    process.exitCode = 0;
    await gg(command);
    const outputs = record.load(fixture.commonDir, 'ticket', runFixture.TICKET)?.outputs ?? [];
    const after: After = {
      exitCode: Number(process.exitCode),
      labels: [...fixture.gh.labels],
      decisions: outputs.filter((each) => each.vertex === 'ask' && each.action === 'ask').map(({ value }) => value),
      reviewVisits: fixture.harness.calls.length,
    };
    process.stdout.write(`\0${JSON.stringify(after)}\0`);
  }
  process.exitCode = 0;
}
