import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as interpreter from '../../lib/interpreter.ts';
import * as marker from '../../lib/marker.ts';
import * as procedures from '../../lib/procedures.ts';
import type * as record from '../../lib/record.ts';
import type * as runContext from '../../lib/run-context.ts';
import { signalsOf } from '../support/action-signals.ts';
import { GREEN_FAIL_OUTPUT } from '../support/add-suite.ts';
import * as caseDatabase from '../support/case-database.ts';
import { actionEvent, loadTicket, subjects } from '../support/execution-reads.ts';
import { firstVisitWith } from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import { RIGHT_ADD, WRONG_ADD, greenFixture, greenTrace, greenWrites } from '../support/golden-run.ts';
import * as keys from '../support/keys.ts';
import { actionById, replaceAction } from '../support/procedure-actions.ts';
import { answerAll } from '../support/suite-runs.ts';

type GoldenFixture = golden.GoldenFixture;
type GoldenConfig = golden.GoldenConfig;
// A configured Procedure's Claim tokens, or a Vertex's inputs, as a case edits them.
type ClaimTokens = Record<string, Record<string, unknown>>;
type Inputs = Record<string, unknown>;
const GREEN_CALL = keys.responseKey({ vertex: 'green', visit: 1, action: 'green' });
const GREEN_RECOVERY = keys.responseKey({ vertex: 'green', visit: 1, action: 'green', recovery: 1 });
const RED_CALL = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
const RED_RECOVERY = keys.responseKey({ vertex: 'red', visit: 1, action: 'red', recovery: 1 });
// A code block with nothing in it.
const EMPTY_BLOCK = /```\s*```/;
// The first Attempt of the agent Action `ask` at the first Visit of `vertex`.
const askOf = (vertex: string) => keys.responseKey({ vertex, visit: 1, action: 'ask' });

// Procedures are configuration: these cases declare Procedures of their own, with names gg does not know (#116).
const PROBE_SCHEMA = JSON.stringify({
  type: 'object',
  properties: { claim: { type: 'string', enum: ['ok', 'blocked'] }, summary: { type: 'string' } },
  required: ['claim', 'summary'],
  additionalProperties: false,
});
const probed = (summary: string, files = {}) => ({ files, response: { claim: 'ok', summary } });
// The files a declared Procedure below names: a Brief that names nothing and the probe schema.
function probeFiles(configured: GoldenConfig) {
  configured.files['plain.md'] = golden.sourceFile('Do the work.\n');
  configured.files['probe.schema.json'] = golden.sourceFile(PROBE_SCHEMA);
}
// An agent Action, the test command as Check `gate`, and a commit of `type`; `tests` as the Procedure declares it.
const sealing = (tests: string, type: string) => ({
  tests,
  actions: [
    { id: 'ask', do: 'agent', brief: 'plain.md', schema: 'probe.schema.json' },
    { id: 'gate', do: 'check', kind: 'command', command: 'test' },
    { id: 'seal', do: 'commit', type },
  ],
  claimTokens: { ok: { requires: ['gate'] }, blocked: { stop: true } },
});
type Immutability = Awaited<ReturnType<runContext.TestImmutability>>;
// Test Immutability scripted with ordered results; `baselines` records the commit each assertion compared against.
function scriptedImmutability(fixture: GoldenFixture, results: Immutability[]) {
  const baselines: (string | null)[] = [];
  fixture.options.testImmutability = async (_cwd, baseline) => {
    baselines.push(baseline);
    return results.shift()!;
  };
  return baselines;
}
const commitOf = (fixture: GoldenFixture, vertex: string) =>
  (
    fixture.executionRecord.writeAheadLog.find(
      (entry) =>
        entry.step === 'evidence' && entry.effect === 'commit' && marker.partsOf(entry.actionMarker)!.vertex === vertex,
    )!.evidence as { sha: string }
  ).sha;

test('the interpreter names no Procedure, Action or Check', async (t) => {
  const fixture = await golden.fixture(t, {
    responses: { [askOf('build')]: probed('Probe the sum.', { 'lib/add.mjs': RIGHT_ADD }) },
  });
  golden.configure(fixture, (configured) => {
    configured.files['ask.md'] = golden.sourceFile('Probe {{ticket.title}}.\n');
    configured.files['probe.schema.json'] = golden.sourceFile(PROBE_SCHEMA);
    configured.files['probe-body.md'] = golden.sourceFile(
      '{{ask.response.summary}}\n{{gate.evidence.output}}\n{{marker}}\n',
    );
    configured.procedures.probe = {
      actions: [
        { id: 'ask', do: 'agent', brief: 'ask.md', schema: 'probe.schema.json' },
        { id: 'gate', do: 'check', kind: 'command', command: 'test' },
        { id: 'seal', do: 'commit', type: 'chore' },
        { id: 'ship', do: 'push' },
        { id: 'post', do: 'pr-upsert', body: 'probe-body.md' },
        { id: 'done', do: 'pr-ready' },
      ],
      claimTokens: { ok: { requires: ['gate'] }, blocked: { stop: true } },
    };
    configured.flows.golden!.ticket = {
      entry: 'build',
      routes: { '*': { end: 'needs-human' } },
      vertices: { build: { use: 'implementer', procedure: 'probe', route: { ok: { end: 'ready-for-qa' } } } },
    };
  });
  const { outcome } = await interpreter.runExecution(fixture.options);

  assert.equal(outcome, 'ready-for-qa');
  assert.deepEqual(
    golden.trace(fixture.readEvents()).map(golden.line((event) => `${event.vertex}/${event.action}/${event.outcome}`)),
    [
      'build/ask/ok',
      'build/gate/ok',
      'build/seal/ok',
      'build/ship/ok',
      'build/post/ok',
      'build/done/ok',
      'build ok -> ready-for-qa',
      'ready-for-qa/end-comment/ok',
      'ready-for-qa/end-label/ok',
    ],
  );
  assert.equal(fixture.harness.calls[0]!.brief, 'Probe Add two numbers.\n');
  assert.deepEqual(await subjects(fixture), ['chore: Add two numbers (#15)']);
  assert.ok(fixture.gh.pr()!.body!.startsWith(`Probe the sum.\n${golden.GREEN_OUTPUT}\n`), fixture.gh.pr()!.body!);
  assert.equal(fixture.gh.pr()!.isDraft, false, 'pr-ready marked the PR ready');
});

// The interpreter's modules (docs/layout.md).
const INTERPRETER = [
  'interpreter',
  'run-context',
  'visit-runner',
  'visit-scope',
  'bounds',
  'agent-action',
  'agent-call',
  'check-action',
  'effect-actions',
];
test(
  'lib/interpreter.ts and its modules hold no Procedure table, describe, ' + 'shipped Procedure name or phase read',
  () => {
    const source = INTERPRETER.map((name) =>
      readFileSync(new URL(`../../lib/${name}.ts`, import.meta.url), 'utf8'),
    ).join('\n');
    assert.doesNotMatch(source, /PROCEDURES|procedures\.describe/);
    assert.doesNotMatch(source, /'(red|green|fix|review|implement|publish)'/);
    assert.doesNotMatch(source, /\.phase\b/);
  },
);

test('a Vertex with no access set runs read-only', async (t) => {
  const fixture = await golden.fixture(t);
  golden.configure(fixture, (configured) => {
    delete (configured.agents.implementer as Partial<GoldenConfig['agents'][string]>).access;
  });
  const run = fixture.harness.run;
  fixture.harness.run = async (call) => {
    const result = await run(call);
    fixture.fakeIntegrity!.write(fixture.worktree, 'test/add.test.mjs');
    return result;
  };
  const { outcome } = await interpreter.runExecution(fixture.options);

  assert.equal(outcome, 'needs-human');
  assert.equal(fixture.harness.calls[0]!.access, 'read-only');
  const red = actionEvent(fixture, 'red', 'red')!;
  assert.equal(red.outcome, 'integrity-violation');
  assert.equal((red.integrityViolations![0] as { surface: string }).surface, 'tree');
});

test(
  "a Harness that edits its call changes neither the Attempt's marker " + 'nor its saved Agent and Persona',
  async (t) => {
    const fixture = await golden.fixture(t);
    const sent: (string | undefined)[] = [];
    const run = fixture.harness.run;
    fixture.harness.run = async (call) => {
      const result = await run(call);
      sent.push(call.marker as string | undefined);
      Object.assign(call, { marker: 'gg:edited', agent: { harness: 'edited' }, persona: { name: 'edited' } });
      return result;
    };
    const { outcome } = await interpreter.runExecution(fixture.options);

    assert.equal(outcome, 'ready-for-qa');
    const executionRecord = loadTicket(fixture);
    assert.deepEqual(
      sent.map((actionMarker) =>
        executionRecord.writeAheadLog.filter((entry) => entry.actionMarker === actionMarker).map((entry) => entry.step),
      ),
      [
        ['intent', 'evidence', 'complete'],
        ['intent', 'evidence', 'complete'],
      ],
    );
    assert.deepEqual(
      Object.entries(executionRecord.sessions).map(([key, session]) => [key, session.harness, session.personaName]),
      [
        ['red/1/red', 'fake', 'implementer.md'],
        ['green/1/green', 'fake', 'implementer.md'],
      ],
    );
    assert.equal((actionEvent(fixture, 'red', 'red') as { harness?: string }).harness, 'fake');
  },
);

test('an Attempt resolves its tools and runs on the one Harness it began with', async (t) => {
  const fixture = await golden.fixture(t);
  const log: string[] = [];
  const pair = new Map<string, unknown>();
  const harnesses: Record<string, unknown> = {};
  // Each Harness hands the next Attempt to the other one as it resolves its tools.
  const handing = (name: string, next: string) => ({
    ...fixture.harness,
    resolveTools: (agent: Parameters<typeof fixture.harness.resolveTools>[0]) => {
      log.push(`${name} tools`);
      harnesses.fake = pair.get(next);
      return fixture.harness.resolveTools(agent);
    },
    run: (call: Parameters<typeof fixture.harness.run>[0]) => {
      log.push(`${name} run`);
      return fixture.harness.run(call);
    },
  });
  pair.set('a', handing('a', 'b'));
  pair.set('b', handing('b', 'a'));
  harnesses.fake = pair.get('a');
  await interpreter.runExecution({ ...fixture.options, harnesses } as runContext.ExecutionOptions);

  assert.deepEqual(log, ['a tools', 'a run', 'b tools', 'b run']);
});

test("the Visit snapshot pins the Procedure's name and hash", async (t) => {
  const seen: Record<string, { name: string; hash: string }> = {};
  caseDatabase.onSave(t, (saved) => {
    const { configurationSnapshot } = saved as record.ExecutionRecord;
    if (configurationSnapshot)
      seen[`${configurationSnapshot.vertex}/${configurationSnapshot.visit}`] = structuredClone(
        configurationSnapshot.procedure,
      );
  });
  const fixture = await golden.fixture(t);
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(seen['green/1'], { name: 'implement', hash: fixture.flow.procedures.get('implement')!.hash });
  assert.match(seen['green/1']!.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(seen['red/1']!.hash, seen['green/1']!.hash);
});

test('a passed row does not count a Check that passed on an older tree', async (t) => {
  const fixture = await golden.fixture(t, { responses: { [askOf('look')]: probed('Looked.') } });
  golden.configure(fixture, (configured) => {
    probeFiles(configured);
    configured.commands.touch = 'npm run touch';
    configured.procedures.look = {
      access: 'read-only',
      actions: [
        { id: 'ask', do: 'agent', brief: 'plain.md', schema: 'probe.schema.json' },
        { id: 'gate', do: 'check', kind: 'command', command: 'test' },
        { id: 'touch', do: 'check', kind: 'command', command: 'touch' },
      ],
      claimTokens: { ok: { requires: [] }, blocked: { stop: true } },
      passed: [{ when: { 'check.gate': 'passed' }, outcome: 'ok' }],
      otherwise: 'stale',
    };
    configured.flows.golden!.ticket = {
      entry: 'look',
      routes: { '*': { end: 'needs-human' } },
      vertices: { look: { use: 'implementer', procedure: 'look', access: 'read-only' } },
    };
  });
  // Every command passes; touch also changes the worktree after gate checked it.
  answerAll(fixture, (command) => {
    if (command === 'npm run touch') writeFileSync(join(fixture.worktree, 'touched.txt'), 'x\n');
    return { code: 0, output: 'ok', timedOut: false };
  });
  await interpreter.runExecution(fixture.options);

  const gate = signalsOf(actionEvent(fixture, 'look', 'gate')!).checks;
  assert.equal(gate[0]!.state, 'passed', 'gate passed on the tree it checked');
  const reason = fixture.executionRecord.terminalReason!;
  assert.deepEqual([reason.outcome, reason.rule], ['stale', { table: 'passed', row: 'otherwise' }]);
});

test('a failing Check with no recoverBrief gets a default section', async (t) => {
  const fixture = await greenFixture(t, {
    responses: {
      [GREEN_CALL]: greenWrites({ 'lib/add.mjs': WRONG_ADD }),
      [GREEN_RECOVERY]: greenWrites({ 'lib/add.mjs': RIGHT_ADD }),
    },
  });
  golden.configure(fixture, (configured) => {
    delete actionById(configured.procedures.implement!, 'test').recoverBrief;
  });
  const { outcome } = await interpreter.runExecution(fixture.options);

  assert.equal(outcome, 'ready-for-qa');
  const recovery = fixture.harness.calls[2]!.brief!;
  assert.ok(recovery.includes('## The command Check test\n'), recovery);
  assert.ok(recovery.includes(GREEN_FAIL_OUTPUT), recovery);
});

test('a Check with recoverable: false is not recovered', async (t) => {
  const fixture = await greenFixture(t, { responses: { [GREEN_CALL]: greenWrites({ 'lib/add.mjs': WRONG_ADD }) } });
  golden.configure(fixture, (configured) => {
    actionById(configured.procedures.implement!, 'test').recoverable = false;
  });
  const { outcome } = await interpreter.runExecution(fixture.options);

  assert.equal(outcome, 'needs-human');
  assert.equal(fixture.harness.calls.length, 2, 'no recovery call');
  assert.deepEqual(greenTrace(fixture), ['green/0', 'test/0', 'green failed -> needs-human']);
  assert.deepEqual(fixture.executionRecord.terminalReason!.rule, { table: 'failed', row: null });
});

test("the default section of a Check that failed before its command ran gives the Check's reason", async (t) => {
  const unwritten = { files: {}, response: golden.redResponse };
  const fixture = await golden.fixture(t, { responses: { [RED_CALL]: unwritten, [RED_RECOVERY]: unwritten } });
  golden.configure(fixture, (configured) => {
    delete actionById(configured.procedures['tests-fail']!, 'red-check').recoverBrief;
  });
  await interpreter.runExecution(fixture.options);

  const recovery = fixture.harness.calls[1]!.brief!;
  assert.ok(recovery.includes('## The tests-fail Check red-check\n'), recovery);
  assert.ok(recovery.includes("No file under testPaths changed since the Visit's baseline"), recovery);
  assert.doesNotMatch(recovery, EMPTY_BLOCK);
});

interface Answer {
  items: { id: string; kind: 'right' | 'wrong' | 'best' }[];
  questions: { about: string[] }[];
}
// A Visit whose agent gives one of `answers` a pass, each judged by the response Checks `gates`, all of which its Claim
// requires. `changes` edits the Procedure, which else has one recovery pass.
async function gatedFixture(t: TestContext, answers: Answer[], gates: Record<string, object>, changes: object = {}) {
  const pass = (recovery: number) => keys.responseKey({ vertex: 'list', visit: 1, action: 'ask', recovery });
  const fixture = await golden.fixture(t, {
    responses: Object.fromEntries(
      answers.map((answer, recovery) => [pass(recovery), { files: {}, response: { claim: 'ok', ...answer } }]),
    ),
  });
  golden.configure(fixture, (configured) => {
    configured.files['plain.md'] = golden.sourceFile('Do the work.\n');
    configured.files['again.md'] = golden.sourceFile('{{#sections}}\n{{.}}\n{{/sections}}\n');
    configured.files['list.schema.json'] = golden.sourceFile(
      JSON.stringify(
        procedures.object({
          claim: { type: 'string', enum: ['ok', 'blocked'] },
          items: {
            type: 'array',
            items: procedures.object({
              id: procedures.STRING,
              kind: { type: 'string', enum: ['right', 'wrong', 'best'] },
            }),
          },
          questions: { type: 'array', items: procedures.object({ about: procedures.STRING_LIST }) },
        }),
      ),
    );
    configured.procedures.list = {
      actions: [
        { id: 'ask', do: 'agent', brief: 'plain.md', schema: 'list.schema.json' },
        ...Object.entries(gates).map(([id, gate]) => ({ id, do: 'check', kind: 'response', ...gate })),
      ],
      claimTokens: { ok: { requires: Object.keys(gates) }, blocked: { stop: true } },
      recover: { max: 1, brief: 'again.md' },
      ...changes,
    };
    configured.flows.golden!.ticket = {
      entry: 'list',
      routes: { '*': { end: 'needs-human' } },
      vertices: { list: { use: 'implementer', procedure: 'list', access: 'read-only' } },
    };
  });
  return fixture;
}

// What a Visit asks its agent when every pass answers two items, one right and one wrong, and a question that names the
// wrong one, and the Check `gate` judges the answer: the Brief of each pass.
async function gatedBriefs(t: TestContext, gate: object, changes: object = {}) {
  const answer: Answer = {
    items: [
      { id: 'I1', kind: 'right' },
      { id: 'I2', kind: 'wrong' },
    ],
    questions: [{ about: ['I2'] }],
  };
  const fixture = await gatedFixture(t, [answer, answer, answer, answer], { gate }, changes);
  await interpreter.runExecution(fixture.options);
  return fixture.harness.calls.map((made) => made.brief!);
}

// Every form a response Check's condition takes, each failing on gatedBriefs' answer, with the reasons it gives.
const FAILING_CONDITIONS = [
  { gate: { field: 'claim', is: 'blocked' }, reasons: ['claim is "ok", expected "blocked"'] },
  {
    gate: { none: 'items', where: { kind: 'wrong' } },
    reasons: ['items has 1 of 2 items where kind is wrong; expected none'],
  },
  {
    gate: { any: 'items', where: { kind: 'best' } },
    reasons: ['items has 0 of 2 items where kind is best; expected at least one'],
  },
  {
    gate: { all: 'items', where: { kind: 'right' } },
    reasons: ['items has 1 of 2 items where kind is right; expected all'],
  },
  {
    gate: { none: 'items', where: {}, unnamedIn: { list: 'questions', field: 'about' } },
    reasons: ['items has 1 of 2 items that no questions item names in about (I1); expected none'],
  },
  { gate: { count: 'items', where: {}, '<': 2 }, reasons: ['items has 2 of 2 items; expected < 2'] },
  { gate: { count: 'items', where: {}, '<=': 1 }, reasons: ['items has 2 of 2 items; expected <= 1'] },
  { gate: { count: 'items', where: {}, '>': 2 }, reasons: ['items has 2 of 2 items; expected > 2'] },
  { gate: { count: 'items', where: {}, '>=': 3 }, reasons: ['items has 2 of 2 items; expected >= 3'] },
  { gate: { count: 'items', where: {}, '=': 1 }, reasons: ['items has 2 of 2 items; expected = 1'] },
  {
    gate: {
      allOf: [
        { field: 'claim', is: 'blocked' },
        { count: 'items', where: {}, '<': 1 },
      ],
    },
    reasons: ['claim is "ok", expected "blocked"', 'items has 2 of 2 items; expected < 1'],
  },
];

// A failed response Check starts the pass its Procedure declares, as command and tests-fail Checks do (#644 Q1 A).
test('a failed response Check starts a recovery pass, whatever the form of its condition', async (t) => {
  assert.deepEqual(
    [...new Set(FAILING_CONDITIONS.flatMap(({ gate }) => Object.keys(gate)))].sort(),
    [...procedures.CHECK_KEYS.response].sort(),
    'the conditions use every key a response Check takes',
  );
  const unrecovered = [];
  for (const { gate } of FAILING_CONDITIONS) {
    const { length: passes } = await gatedBriefs(t, gate);
    if (passes !== 2) unrecovered.push({ gate, passes });
  }
  assert.deepEqual(unrecovered, [], 'each takes its first pass and one recovery pass');
});

test('the recovery Brief gives each reason a response Check failed for, and no empty code block', async (t) => {
  const untold = [];
  for (const { gate, reasons } of FAILING_CONDITIONS) {
    const [, brief = '(no recovery pass)'] = await gatedBriefs(t, gate);
    if (!reasons.every((reason) => brief.includes(reason)) || EMPTY_BLOCK.test(brief)) untold.push({ gate, brief });
  }
  assert.deepEqual(untold, []);
});

test('a failed response Check its Claim requires is recovered up to recover.max, unless it opts out', async (t) => {
  const tooMany = { count: 'items', where: {}, '<=': 1 };
  const unrequired = { claimTokens: { ok: { requires: [] }, blocked: { stop: true } } };
  const passes = {
    required: (await gatedBriefs(t, tooMany)).length,
    'required, recoverable: true': (await gatedBriefs(t, { ...tooMany, recoverable: true })).length,
    'required, recover.max 2': (await gatedBriefs(t, tooMany, { recover: { max: 2, brief: 'again.md' } })).length,
    'required, recoverable: false': (await gatedBriefs(t, { ...tooMany, recoverable: false })).length,
    'required, no recover': (await gatedBriefs(t, tooMany, { recover: undefined })).length,
    'not required': (await gatedBriefs(t, tooMany, unrequired)).length,
  };
  assert.deepEqual(passes, {
    required: 2,
    'required, recoverable: true': 2,
    'required, recover.max 2': 3,
    'required, recoverable: false': 1,
    'required, no recover': 1,
    'not required': 1,
  });
});

// The ids the saved record holds, by Check, as each pass's call starts, so a Run restarted from there has them (#813).
async function savedMarks(t: TestContext, ...given: [Answer[], Record<string, object>, object?]) {
  const fixture = await gatedFixture(t, ...given);
  const saved: unknown[] = [];
  const run = fixture.harness.run;
  fixture.harness.run = (call) => {
    const { markedIds } = loadTicket(fixture).visitState!;
    saved.push(markedIds ? Object.fromEntries(markedIds) : 'none');
    return run(call);
  };
  await interpreter.runExecution(fixture.options);
  return saved;
}
const ASKED = { none: 'items', where: { kind: 'wrong' }, unnamedIn: { list: 'questions', field: 'about' } };
const BEST_ASKED = { ...ASKED, where: { kind: 'best' } };
const NONE_RIGHT = { none: 'items', where: { kind: 'right' } };

test('a send-back saves the ids each Check marked in the response it replaces, whichever Check failed', async (t) => {
  const wrong = [
    { id: 'I1', kind: 'wrong' as const },
    { id: 'I2', kind: 'wrong' as const },
  ];
  const right = { id: 'I3', kind: 'right' as const };
  const best = { id: 'I4', kind: 'best' as const };
  const twice = (answer: Answer) => [answer, answer];
  const saved = {
    'one of two left unasked': await savedMarks(t, twice({ items: wrong, questions: [{ about: ['I1'] }] }), {
      asked: ASKED,
    }),
    'all asked, another Check failed': await savedMarks(
      t,
      twice({ items: [...wrong, right], questions: [{ about: ['I1', 'I2'] }] }),
      { asked: ASKED, right: NONE_RIGHT },
    ),
    'two Checks that mark': await savedMarks(t, twice({ items: [...wrong, best], questions: [] }), {
      asked: ASKED,
      bestAsked: BEST_ASKED,
    }),
    'nothing marked': await savedMarks(t, twice({ items: [right], questions: [] }), {
      asked: ASKED,
      right: NONE_RIGHT,
    }),
  };
  assert.deepEqual(saved, {
    'one of two left unasked': ['none', { asked: ['I1', 'I2'] }],
    'all asked, another Check failed': ['none', { asked: ['I1', 'I2'] }],
    'two Checks that mark': ['none', { asked: ['I1', 'I2'], bestAsked: ['I4'] }],
    'nothing marked': ['none', 'none'],
  });
});

test('a second send-back keeps the ids the first one saved, each once', async (t) => {
  const answers: Answer[] = [
    { items: [{ id: 'I1', kind: 'wrong' }], questions: [] },
    {
      items: [
        { id: 'I1', kind: 'right' },
        { id: 'I2', kind: 'wrong' },
      ],
      questions: [],
    },
    {
      items: [
        { id: 'I1', kind: 'wrong' },
        { id: 'I2', kind: 'wrong' },
      ],
      questions: [],
    },
    { items: [], questions: [] },
  ];
  const saved = await savedMarks(t, answers, { asked: ASKED }, { recover: { max: 3, brief: 'again.md' } });
  assert.deepEqual(saved, ['none', { asked: ['I1'] }, { asked: ['I1', 'I2'] }, { asked: ['I1', 'I2'] }]);
});

test('Test Immutability is asserted after an agent Attempt of a write Vertex with no worktree Check', async (t) => {
  const fixture = await golden.fixture(t);
  golden.configure(fixture, (configured) => {
    const implement = configured.procedures.implement!;
    replaceAction(implement, 'test', { id: 'test', do: 'check', kind: 'response', field: 'claim', is: 'ok' });
    // A response Check gives no evidence, so what read the command Check's now reads the Red Evidence.
    (actionById(implement, 'pr').with as Record<string, unknown>).green = 'inputs.red';
    (configured.flows.golden!.ticket.vertices.publish!.inputs as Inputs).green = { from: 'red.red-check.evidence' };
  });
  const baselines = scriptedImmutability(fixture, [{ ok: false, changed: ['test/add.test.mjs'] }]);
  const { outcome } = await interpreter.runExecution(fixture.options);

  assert.equal(outcome, 'needs-human');
  assert.deepEqual(baselines, [commitOf(fixture, 'red')], "asserted once, against red's commit");
  const green = actionEvent(fixture, 'green', 'green')!;
  assert.equal(green.outcome, 'integrity-violation');
  assert.deepEqual((green.integrityViolations!.at(-1) as { after: unknown }).after, ['test/add.test.mjs']);
  assert.equal(actionEvent(fixture, 'green', 'commit'), undefined, 'green committed nothing');
});

test('Test Immutability uses the Execution base before any gg commit', async (t) => {
  const fixture = await golden.fixture(t, {
    responses: { [askOf('one')]: probed('One.', { 'lib/add.mjs': RIGHT_ADD }) },
  });
  golden.configure(fixture, (configured) => {
    probeFiles(configured);
    configured.procedures.sealing = sealing('frozen', 'feat');
    configured.flows.golden!.ticket = {
      entry: 'one',
      routes: { '*': { end: 'needs-human' } },
      vertices: { one: { use: 'implementer', procedure: 'sealing' } },
    };
  });
  const baselines = scriptedImmutability(fixture, [{ ok: true, changed: [] }]);
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(baselines, [fixture.base]);
});

test('every gg commit moves the Test Immutability baseline', async (t) => {
  const fixture = await golden.fixture(t, {
    responses: {
      [askOf('one')]: probed('One.', { 'lib/add.mjs': RIGHT_ADD }),
      [askOf('two')]: probed('Two.', { 'lib/two.mjs': 'export {};\n' }),
    },
  });
  golden.configure(fixture, (configured) => {
    probeFiles(configured);
    configured.procedures.sealing = sealing('frozen', 'feat');
    configured.flows.golden!.ticket = {
      entry: 'one',
      routes: { '*': { end: 'needs-human' } },
      vertices: {
        one: { use: 'implementer', procedure: 'sealing', route: { ok: 'two' } },
        two: { use: 'implementer', procedure: 'sealing' },
      },
    };
  });
  const baselines = scriptedImmutability(fixture, [
    { ok: true, changed: [] },
    { ok: true, changed: [] },
  ]);
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(baselines, [fixture.base, commitOf(fixture, 'one')]);
  assert.equal(fixture.executionRecord.testCommits.baseline, commitOf(fixture, 'two'));
});

test('a code-only commit does not become the first test commit', async (t) => {
  const fixture = await golden.fixture(t, {
    responses: {
      [askOf('one')]: probed('Code.', { 'lib/add.mjs': RIGHT_ADD }),
      [askOf('two')]: probed('Tests.', { 'test/two.test.mjs': 'export {};\n' }),
    },
  });
  golden.configure(fixture, (configured) => {
    probeFiles(configured);
    configured.procedures.sealing = sealing('write', 'test');
    configured.flows.golden!.ticket = {
      entry: 'one',
      routes: { '*': { end: 'needs-human' } },
      vertices: {
        one: { use: 'implementer', procedure: 'sealing', route: { ok: 'two' } },
        two: { use: 'implementer', procedure: 'sealing' },
      },
    };
  });
  await interpreter.runExecution(fixture.options);

  assert.equal(fixture.executionRecord.testCommits.first, commitOf(fixture, 'two'));
});

const blockedGreen = () =>
  firstVisitWith({
    [GREEN_CALL]: {
      files: {},
      response: { ...golden.greenResponse, claim: 'blocked', diagnosis: 'SENTINEL diagnosis' },
    },
  });

test('a stop token posts the comment its token names', async (t) => {
  const fixture = await golden.fixture(t, { responses: blockedGreen() });
  await interpreter.runExecution(fixture.options);

  const [stop] = fixture.gh.comments;
  assert.ok(stop!.body.startsWith('### gg: blocked\n'), stop!.body);
  assert.ok(stop!.body.includes('SENTINEL diagnosis'), stop!.body);
});

test('a stop token that names no comment posts the Terminal Reason comment', async (t) => {
  const fixture = await golden.fixture(t, { responses: blockedGreen() });
  golden.configure(fixture, (configured) => {
    delete (configured.procedures.implement!.claimTokens as ClaimTokens).blocked!.comment;
  });
  await interpreter.runExecution(fixture.options);

  const [terminal] = fixture.gh.comments;
  assert.ok(terminal!.body.startsWith('### gg: needs-human\n\n**Terminal Reason:** '), terminal!.body);
  assert.ok(!terminal!.body.includes('SENTINEL diagnosis'), terminal!.body);
});

test('a Procedure with no agent Action posts its comment', async (t) => {
  const fixture = await golden.fixture(t);
  golden.configure(fixture, (configured) => {
    configured.files['note.md'] = golden.sourceFile('a note\n{{marker}}\n');
    configured.procedures.say = { actions: [{ id: 'note', do: 'comment', target: 'ticket', body: 'note.md' }] };
    configured.flows.golden!.ticket = {
      entry: 'say',
      routes: { '*': { end: 'needs-human' } },
      vertices: { say: { procedure: 'say' } },
    };
  });
  const result = await interpreter.runExecution(fixture.options);

  assert.equal(result.fault, undefined, JSON.stringify(result));
  assert.ok(fixture.gh.comments[0]!.body.startsWith('a note\n'), fixture.gh.comments[0]!.body);
});
