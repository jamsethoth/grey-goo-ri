// The call an Interrupted Attempt's recovery finds cut off by gg's own exit (#504): every ending of the recovery leaves
// one agent Action Event for each cut-off call, its Usage null in every count (Q2 A), saved once (Q1 A), and Provenance
// counts every call that ran.
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as config from '../../lib/config.ts';
import * as exec from '../../lib/exec.ts';
import type * as events from '../../lib/events.ts';
import * as interpreter from '../../lib/interpreter.ts';
import type * as jsonValue from '../../lib/json-value.ts';
import * as render from '../../lib/render.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as executionReads from '../support/execution-reads.ts';
import type * as fakeHarness from '../support/fake-harness.ts';
import * as golden from '../support/golden.ts';
import * as interruptedCall from '../support/interrupted-call.ts';

type GoldenFixture = golden.GoldenFixture;

// Every count null, never zero, and no cost basis: gg reads no transcript back (Q2 A).
const NULL_USAGE: events.Usage = {
  inputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  costUsd: null,
  peakContextTokens: null,
  turns: null,
  toolCalls: null,
  compactions: null,
  costBasis: null,
};
const INTERRUPTED = { table: 'fixed', row: 'interrupted' } as const;

// red's agent Action Events, each by the Attempt it records and how that Attempt ended.
const redAgentEvents = (fixture: GoldenFixture) =>
  executionReads
    .attemptsOf(fixture, 'red', 'red')
    .map((event) => ({ attempt: event.attempt, agent: event.agent, outcome: event.outcome, rule: event.rule }));
// The Usage on each red Event of a cut-off call.
const cutOffUsage = (fixture: GoldenFixture) =>
  executionReads
    .attemptsOf(fixture, 'red', 'red')
    .filter((event): event is events.AgentActionEvent => event.agent && event.outcome === 'interrupted')
    .map((event) => ({ attempt: event.attempt, usage: event.usage }));
const redProvenance = (fixture: GoldenFixture) =>
  render.provenance(executionReads.loadTicket(fixture)).filter((row) => row.vertex === 'red');

// The red row Provenance gives the golden Flow's Agent: its calls, and the tokens those that returned reported.
const redRow = (calls: number, inputTokens: number, outputTokens: number): render.ProvenanceRow => ({
  vertex: 'red',
  agent: 'implementer',
  fallback: null,
  harness: 'fake',
  model: 'model-x',
  effort: 'high',
  persona: 'implementer.md',
  personaHash: '1edc85a7040d',
  calls,
  inputTokens,
  cacheReadTokens: 0,
  outputTokens,
});

function failingReset(fixture: GoldenFixture) {
  fixture.options.deps.git = {
    ...fixture.options.deps.git,
    resetTo: async () => {
      throw new exec.CommandError('git reset failed', {
        code: 1,
        stdout: '',
        stderr: "error: unable to unlink old 'package.json': Permission denied",
      });
    },
  };
}

// Each way the recovery of red's cut-off call ends: the retry, or one of the holds `recoverInterrupted` throws.
interface Ending {
  name: string;
  interrupted: Record<number, interruptedCall.Interruption>;
  // The Executions gg's death cut short before the one that ends the recovery, and what changed after them.
  crashes: number;
  hand?: (fixture: GoldenFixture) => void;
  outcome: string;
  agentEvents: ReturnType<typeof redAgentEvents>;
  cutOff: number[];
  provenance: render.ProvenanceRow[];
}
const RETRY: Ending = {
  name: 'the retry',
  interrupted: { 1: 'job' },
  crashes: 1,
  outcome: 'ready-for-qa',
  agentEvents: [
    { attempt: 1, agent: true, outcome: 'interrupted', rule: INTERRUPTED },
    { attempt: 2, agent: true, outcome: 'ok', rule: { table: 'fixed', row: 'claimed' } },
  ],
  cutOff: [1],
  provenance: [redRow(2, 100, 20)],
};
const HOLDS: Ending[] = [
  {
    name: 'the hold after a failed rescue or reset',
    interrupted: { 1: 'job' },
    crashes: 1,
    hand: failingReset,
    outcome: 'needs-human',
    agentEvents: [{ attempt: 1, agent: true, outcome: 'interrupted', rule: INTERRUPTED }],
    cutOff: [1],
    provenance: [redRow(1, 0, 0)],
  },
  {
    name: 'the hold for a call whose processes were not proven ended',
    interrupted: { 1: 'none' },
    crashes: 1,
    outcome: 'needs-human',
    agentEvents: [{ attempt: 1, agent: true, outcome: 'interrupted', rule: INTERRUPTED }],
    cutOff: [1],
    provenance: [redRow(1, 0, 0)],
  },
  {
    name: 'the hold once the crash retry is spent',
    interrupted: { 1: 'job', 2: 'job' },
    crashes: 2,
    outcome: 'needs-human',
    agentEvents: [
      { attempt: 1, agent: true, outcome: 'interrupted', rule: INTERRUPTED },
      { attempt: 2, agent: true, outcome: 'interrupted', rule: INTERRUPTED },
    ],
    cutOff: [1, 2],
    provenance: [redRow(2, 0, 0)],
  },
];

async function recovered(t: TestContext, { interrupted, crashes, hand }: Ending) {
  const fixture = await interruptedCall.interruptedFixture(t, interrupted);
  for (let index = 0; index < crashes; index += 1) await interruptedCall.crashed(fixture);
  hand?.(fixture);
  return { fixture, result: await interruptedCall.resumed(fixture) };
}

// The holds are counted in the recovery's source, so a new one is a new Ending here.
const holdsThrown = () =>
  readFileSync(new URL('../../lib/rescue.ts', import.meta.url), 'utf8').match(/throw interruptedHold\(/g)?.length;

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("every ending of an interrupted call's recovery leaves one agent Event for each cut-off call, with null Usage, and Provenance counts every call that ran", async (t) => {
  assert.equal(holdsThrown(), HOLDS.length, 'each hold recoverInterrupted throws is an Ending below');
  for (const ending of [RETRY, ...HOLDS])
    await t.test(ending.name, async (subtest) => {
      const { fixture, result } = await recovered(subtest, ending);
      assert.equal(result.outcome, ending.outcome, JSON.stringify(result));
      assert.deepEqual(redAgentEvents(fixture), ending.agentEvents, 'one agent Event for each call that ran');
      assert.deepEqual(
        cutOffUsage(fixture),
        ending.cutOff.map((attempt) => ({ attempt, usage: { cumulative: NULL_USAGE, delta: NULL_USAGE } })),
        'each cut-off call has null Usage in every count',
      );
      assert.deepEqual(redProvenance(fixture), ending.provenance, 'Provenance counts every call that ran');
      assert.equal(interruptedCall.redCalls(fixture).length, ending.provenance[0]?.calls, 'the calls gg launched');
    });
});

// A second death during the recovery, before or after its cut-off call's Event, leaves that Event once (Q1 A).
for (const [action, attempt, point, name] of [
  ['interrupted-reset', 1, 'before-effect', "a crash during the recovery's reset writes the cut-off call's Event once"],
  ['red', 2, 'before-intent', "a crash before the retry launches writes the cut-off call's Event once"],
] as const)
  test(name, async (t) => {
    const fixture = await interruptedCall.interruptedFixture(t, { 1: 'job' });
    await interruptedCall.crashed(fixture);
    const crashAt = { marker: golden.markerOf(fixture.executionRecord, 'red', 1, action, 0, attempt), point };
    await interruptedCall.crashed(fixture, { crashAt });
    const result = await interruptedCall.resumed(fixture);

    assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
    assert.deepEqual(redAgentEvents(fixture), RETRY.agentEvents);
    assert.deepEqual(redProvenance(fixture), [redRow(2, 100, 20)]);
  });

const resetCrash = (fixture: GoldenFixture) => ({
  marker: golden.markerOf(fixture.executionRecord, 'red', 1, 'interrupted-reset', 0, 1),
  point: 'before-effect' as const,
});

// A stand-in for a record a version-5 gg saved: no cut-off call's evidence or Event is written while it runs, so the
// upgraded Run finds a reset intent open before any accounting; a tracked change since then holds the reset replay.
async function version5ResetReplay(fixture: GoldenFixture) {
  const database = fixture.options.deps.database!;
  fixture.options.deps.database = {
    ...database,
    evidence: (saved, actionMarker, found, event) =>
      event ? undefined : database.evidence(saved, actionMarker, found, event),
  };
  await interruptedCall.crashed(fixture);
  await interruptedCall.crashed(fixture, { crashAt: resetCrash(fixture) });
  fixture.options.deps.database = database;
  writeFileSync(join(executionReads.loadTicket(fixture).worktree, 'package.json'), '{ "name": "changed later" }\n');
}

// Each way a Run leaves a record with a cut-off call before its recovery runs (D1 A).
const EXITS: {
  name: string;
  before: (fixture: GoldenFixture) => Promise<void> | void;
  options?: Partial<interpreter.ExecutionOptions>;
  outcome: string;
}[] = [
  {
    name: "a hold admission decided before runExecution's own steps",
    before: () => undefined,
    options: { admission: { kind: 'hold', name: 'dirty-worktree', terminalReasonText: 'The worktree is dirty.' } },
    outcome: 'needs-human',
  },
  {
    name: 'a fault passed to runExecution',
    before: () => undefined,
    options: { fault: new Error('a fault the caller passed') },
    outcome: 'needs-human',
  },
  {
    name: 'a fault admission decided',
    before: () => undefined,
    options: { admission: { kind: 'fault', error: 'admission faulted' } },
    outcome: 'needs-human',
  },
  {
    name: "Reconciliation's abandon for a needs-human label a person set",
    before: (fixture) => void fixture.gh.labels.add('gg:state:needs-human'),
    outcome: 'abandoned',
  },
  {
    name: "Reconciliation's hold of a version-5 record's reset replay",
    before: version5ResetReplay,
    outcome: 'needs-human',
  },
];

// The accounting is runExecution's first step, so no exit before it, today's or a later one, can skip it.
const firstStepOfRunExecution = () => {
  const source = readFileSync(new URL('../../lib/interpreter.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const body = source.slice(source.indexOf('export async function runExecution('));
  return /try \{\n(?:\s*\/\/.*\n)*\s*(.+)\n/.exec(body)?.[1];
};

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("every way a Run leaves a record before its recovery leaves the cut-off call's agent Event, and Provenance counts it", async (t) => {
  assert.equal(firstStepOfRunExecution(), 'attempt.endCutOff(runContext);', 'counted before any exit');
  for (const exit of EXITS)
    await t.test(exit.name, async (subtest) => {
      const fixture = await interruptedCall.interruptedFixture(subtest, { 1: 'job' });
      if (exit.before !== version5ResetReplay) await interruptedCall.crashed(fixture);
      await exit.before(fixture);
      const record = executionReads.loadTicket(fixture);
      const result = await interpreter.runExecution({ ...fixture.options, record, ...exit.options });

      assert.equal(result.outcome, exit.outcome, JSON.stringify(result));
      assert.deepEqual(redAgentEvents(fixture), [
        { attempt: 1, agent: true, outcome: 'interrupted', rule: INTERRUPTED },
      ]);
      assert.deepEqual(redProvenance(fixture), [redRow(1, 0, 0)]);
    });
});

test('a cut-off call keeps its Agent, so Provenance counts it once the record is at another Vertex', async (t) => {
  const fixture = await interruptedCall.interruptedFixture(t, { 1: 'none' });
  await interruptedCall.crashed(fixture);
  assert.equal((await interruptedCall.resumed(fixture)).outcome, 'needs-human');
  const saved = executionReads.loadTicket(fixture);
  // gg work resume at another Vertex enters a new Visit, whose snapshot replaces red's.
  saved.configurationSnapshot = { ...saved.configurationSnapshot!, vertex: 'green', visit: 1 };

  assert.deepEqual(Object.keys(saved.sessions), [], 'no Session names the Agent');
  assert.deepEqual(
    render.provenance(saved).filter((row) => row.vertex === 'red'),
    [redRow(1, 0, 0)],
  );
});

test("a cut-off call's agent Event says durationMs 0 under a clock that moves between reads", async (t) => {
  const fixture = await interruptedCall.interruptedFixture(t, { 1: 'job' });
  await interruptedCall.crashed(fixture);
  let now = Date.parse('2026-10-15T00:00:00Z');
  fixture.clock.now = () => (now += 1);
  await interruptedCall.resumed(fixture);

  const cutOff = executionReads.attemptsOf(fixture, 'red', 'red').filter((event) => event.outcome === 'interrupted');
  assert.deepEqual(
    cutOff.map((event) => event.durationMs),
    [0],
  );
});

// Each launch a cut-off call's Config Hash pinned, the change made before the next Run, and the launch its Event names:
// the pinned one, or this Run's when the pin has no entry gg saves for the Harness: none, as one from before #428 (D4
// A), or one gg never writes (D5 A).
const PINNED_LAUNCH: {
  name: string;
  pinned: Record<string, jsonValue.JsonValue>;
  change: (harness: fakeHarness.FakeHarness) => void;
  expected: { profile: string | null; confinement: string | null };
}[] = [
  {
    name: 'a launch profile version bumped',
    pinned: { fake: { name: 'fake-headless', version: 1, confinement: 'none' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@1', confinement: 'none' },
  },
  {
    name: 'a confinement changed',
    pinned: { fake: { name: 'fake-headless', version: 1, confinement: 'none' } },
    change: (harness) => void Object.assign(harness.capabilities, { confinement: 'trusted-commands' }),
    expected: { profile: 'fake-headless@1', confinement: 'none' },
  },
  {
    name: "a pin with no launch entry, as before #428, keeps this Run's",
    pinned: {},
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
  {
    name: "a launch entry gg never saves, as in a State Database edited by hand, keeps this Run's",
    pinned: { fake: { name: 'fake-headless' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
  {
    name: 'a pin of a Harness with no launch profile names none',
    pinned: { fake: { name: null, version: null, confinement: 'none' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: null, confinement: 'none' },
  },
  {
    name: "a launch entry naming a profile with no version keeps this Run's",
    pinned: { fake: { name: 'fake-headless', version: null, confinement: 'none' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
  {
    name: "a launch entry with a version but no profile name keeps this Run's",
    pinned: { fake: { name: null, version: 1, confinement: 'none' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
  {
    name: "a launch entry whose name is not text keeps this Run's",
    pinned: { fake: { name: 7, version: 1, confinement: 'none' } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
  {
    name: "a launch entry whose confinement is not text keeps this Run's",
    pinned: { fake: { name: 'fake-headless', version: 1, confinement: 7 } },
    change: (harness) => void Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 2 } }),
    expected: { profile: 'fake-headless@2', confinement: 'none' },
  },
];

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a cut-off call's agent Event names the launch profile and confinement its Config Hash pinned, not this Run's Harness's (D4 A)", async (t) => {
  for (const row of PINNED_LAUNCH)
    await t.test(row.name, async (subtest) => {
      const fixture = await interruptedCall.interruptedFixture(subtest, { 1: 'job' });
      const { pinned } = fixture.options;
      const harness = fixture.harness;
      Object.assign(harness, { launchProfile: { name: 'fake-headless', version: 1 } });
      Object.assign(harness.capabilities, { confinement: 'none' });
      stateDatabase.savePinnedConfiguration(fixture.commonDir, pinned.hash, {
        ...pinned.configuration,
        launchProfile: row.pinned,
      });
      await interruptedCall.crashed(fixture);
      row.change(harness);
      const launchProfile = { fake: config.launchEntry(fixture.options.harness!) };
      await interpreter.runExecution({
        ...fixture.options,
        pinned: { ...pinned, configuration: { ...pinned.configuration, launchProfile } },
        record: executionReads.loadTicket(fixture),
      });

      assert.deepEqual(
        executionReads
          .attemptsOf(fixture, 'red', 'red')
          .filter((event): event is events.AgentActionEvent => event.agent && event.outcome === 'interrupted')
          .map(({ launchProfile: profile, confinement }) => ({ profile, confinement })),
        [row.expected],
      );
    });
});
