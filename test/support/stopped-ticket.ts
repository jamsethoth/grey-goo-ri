// A Ticket a first gg run has already stopped or left waiting, as gg work done and gg work resume find it.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as labels from '../../lib/labels.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as addSuite from './add-suite.ts';
import * as approvalFlow from './approval-flow.ts';
import * as executionReads from './execution-reads.ts';
import * as golden from './golden.ts';
import * as goldenRun from './golden-run.ts';
import * as keys from './keys.ts';
import * as runFixture from './run-fixture.ts';

// The record states gg work done and gg work resume take: each a stop a person hands back.
export const STOPPED = ['needs-human', 'needs-replan', 'held', 'fault', 'abandoned'];

// Ticket 15 run once by gg run over a suite that checks the sum: its green writes a wrong add and finds no recovery, so
// the Execution ends at fault with red's commit and green's outputs saved and an agent call left open. `onRun` sees
// each suite run of every later Run.
// `configure` edits the fixture before its Run, and `fixtureOptions` go to the run fixture.
export interface Faulting {
  responses?: Record<string, unknown>;
  onRun?: () => void;
  configure?: (fixture: runFixture.RunFixture) => void;
  fixtureOptions?: runFixture.RunFixtureOptions;
}
export async function faulted(
  t: TestContext,
  { responses = {}, onRun = () => {}, configure = () => {}, fixtureOptions = {} }: Faulting = {},
) {
  const scripted = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: goldenRun.greenWrites({
      'lib/add.mjs': goldenRun.WRONG_ADD,
    }),
    ...responses,
  };
  const fixture = runFixture.fixture(t, {
    responses: scripted as golden.GoldenOptions['responses'],
    ...fixtureOptions,
  });
  configure(fixture);
  fixture.options.deps.exec = addSuite.addSuite({ worktree: fixture.worktree, checksSum: true, onRun });
  await run.runTarget(fixture.options);
  return fixture;
}

// Ticket 15 run once by gg run, its green Visits making a blocked Claim with each of `diagnoses` in turn, so the first
// Run ends at needs-human and each resume at green blocks again until the diagnoses run out; the Visit after them
// writes the right add.
export async function blocked(t: TestContext, diagnoses: string[]) {
  const greenAt = (visit: number) => keys.responseKey({ vertex: 'green', visit, action: 'green' });
  const responses: Record<string, unknown> = { ...golden.firstVisitResponses };
  diagnoses.forEach((diagnosis, index) => {
    responses[greenAt(index + 1)] = { files: {}, response: { ...golden.greenResponse, claim: 'blocked', diagnosis } };
  });
  responses[greenAt(diagnoses.length + 1)] = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD });
  const fixture = runFixture.fixture(t, { responses: responses as golden.GoldenOptions['responses'] });
  await run.runTarget(fixture.options);
  assert.equal(
    record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!.state,
    'needs-human',
    'the first Run blocks',
  );
  return fixture;
}

// Ticket 15 abandoned by a person's needs-human label, as gg work resume finds it: faulted, then run again as an active
// Execution that carries the label. The green Visit after the resume writes the right add.
export async function abandonedByPerson(t: TestContext) {
  const needsHuman = labels.labelsFor().state(labels.NEEDS_HUMAN);
  const fixture = await faulted(t, {
    responses: {
      [keys.responseKey({ vertex: 'green', visit: 2, action: 'green' })]: goldenRun.greenWrites({
        'lib/add.mjs': goldenRun.RIGHT_ADD,
      }),
    },
  });
  const executionRecord = executionReads.loadTicket(fixture);
  // An active record with no label intent of gg's own, so the needs-human label reads as the person's.
  executionRecord.writeAheadLog = executionRecord.writeAheadLog.filter((entry) => entry.effect !== 'label');
  Object.assign(executionRecord, { state: 'active', terminalReason: null, terminalStop: null });
  record.save(executionRecord);
  fixture.gh.humanAddsLabel(needsHuman, 'the-owner');
  await run.runTarget(fixture.options);
  assert.equal(executionReads.loadTicket(fixture).state, 'abandoned', "the person's label abandons it");
  return fixture;
}

// Ticket 15 run once by gg run with red and green passing and the suite failing from publish on, as a broken
// environment would, so the Execution stops at publish with every input it reads saved. `fixed()` mends the suite.
export async function stoppedAtPublish(t: TestContext, onRun: () => void) {
  const fixture = runFixture.fixture(t);
  const suite = addSuite.addSuite({ worktree: fixture.worktree, checksSum: true, onRun });
  const environment = { runs: 0, broken: true };
  fixture.options.deps.exec = {
    ...suite,
    runShell: async (command: string, options?: { cwd?: string }) => {
      environment.runs += 1;
      if (environment.broken && environment.runs > 2)
        return { code: 1, output: 'the suite could not start', timedOut: false, cleanup: addSuite.CONFIRMED };
      return suite.runShell(command, options);
    },
  } as typeof suite;
  const [first] = await run.runTarget(fixture.options);
  const { state } = record.load(fixture.commonDir, 'ticket', runFixture.TICKET)!;
  assert.ok(STOPPED.includes(state), `the first Run stops at publish (${first?.outcome})`);
  return { fixture, fixed: () => (environment.broken = false) };
}

// Ticket 15 run once by gg run to the Approval Request between green and publish, where it waits at `approve`.
// `configure` edits the fixture before its Run, and `fixtureOptions` go to the run fixture.
export async function waitingForApproval(
  t: TestContext,
  configure: (fixture: runFixture.RunFixture) => void = () => {},
  fixtureOptions: runFixture.RunFixtureOptions = {},
) {
  const fixture = runFixture.fixture(t, fixtureOptions);
  configure(fixture);
  const { repository } = fixture.options.config;
  approvalFlow.askBeforePublish({
    ...repository,
    flows: { golden: repository.flows.default! },
  } as unknown as golden.GoldenConfig);
  fixture.gh.permissions.set(approvalFlow.OWNER, 'write');
  await run.runTarget(fixture.options);
  assert.ok(fixture.gh.labels.has(approvalFlow.AWAIT_LABEL), 'the first Run leaves the Ticket waiting');
  return fixture;
}

// A person's commit of `notes` on the Ticket's branch, which the next gg run holds the Ticket for.
export function commitByHand(fixture: runFixture.RunFixture, notes: string): void {
  writeFileSync(join(fixture.worktree, 'NOTES.md'), notes);
  fixture.fakeGit!.commit(fixture.worktree, 'By hand');
}
