import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as procedures from '../../lib/procedures.ts';
import * as exampleSource from '../support/example-source.ts';

// A case about a rule asserts which one fired and where: a Problem's `code` and `at` (lib/validate/report.ts).
/* eslint-disable id-denylist -- a Problem's key is at */

const VERTICES = 'flows.default.ticket.vertices';

// A ticket's routes that end every Outcome no Vertex routes at needs-human.
const UNROUTED_NEEDS_HUMAN = { '*': { end: 'needs-human' } };

// A read-only Procedure `judge`: its agent Action claims ok, changes or blocked, ok and changes requiring the Checks
// `requires` names, then a command Check for each id in `checks`, then the rule tables given.
function judge(requires: { ok: string[]; changes: string[] }, checks: string[], tables: object = {}) {
  return {
    access: 'read-only',
    claimTokens: { ok: { requires: requires.ok }, changes: { requires: requires.changes }, blocked: { stop: true } },
    actions: [
      { id: 'judge', do: 'agent', brief: 'review.md', schema: 'review.schema.json' },
      ...checks.map((id) => ({ id, do: 'check', kind: 'command', command: 'test' })),
    ],
    ...tables,
  };
}

test('a required input missing on one path is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['optional']);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.green.inputs.testFiles`,
      code: 'required-input-unsure',
    },
  ]);
});

test('an optional input no route produces is a warning', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'].inputs, ['previous'], {
    from: 'publish.rescue',
    optional: true,
  });
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(exampleSource.firedRules(warnings).at(-1), {
    at: `${VERTICES}.implementer-fix.inputs.previous`,
    code: 'optional-input-unsure',
  });
});

// An input read once is absent at a later Visit, so it is optional on every path (#747, Q1 A).
test('an input marked once is optional, so one missing on a path is no error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['optional']);
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['once'], true);
  assert.deepEqual(exampleSource.check(config).errors, []);
});

test('once must be true or false', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['once'], 'yes');
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: `${VERTICES}.green.inputs.testFiles`, code: 'not-a-boolean' },
  ]);
});

// What an ended value asked for is done, so its input is empty from then on (#799, Q1 B).
test('an input with until is optional, so one missing on a path is no error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['optional']);
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['until'], ['green.commit']);
  assert.deepEqual(exampleSource.check(config).errors, []);
});

test('until takes one Action output without a list, as from does, and an input without it has no such key', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['until'], 'green.commit');
  const inputs = exampleSource.check(config).flows.default?.ticket.vertices.green?.inputs;
  assert.deepEqual(inputs?.testFiles, {
    from: ['red.commit.files', 'senior-red.commit.files'],
    optional: true,
    once: false,
    until: ['green.commit'],
  });
  assert.deepEqual(inputs?.redReport, {
    from: ['red.red.response', 'senior-red.red.response'],
    optional: false,
    once: false,
  });
});

test('an until that is an empty list is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['until'], []);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: `${VERTICES}.green.inputs.testFiles`, code: 'empty-list' },
  ]);
});

test('until naming a Vertex or an Action the Flow lacks is an error at each name', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.flows.default.ticket.vertices.green.inputs.testFiles,
    ['until'],
    ['green.commit', 'nowhere.commit', 'green.nothing'],
  );
  assert.deepEqual(
    exampleSource.check(config).errors.map(({ at, code, params }) => ({ at, code, params })),
    [
      {
        at: `${VERTICES}.green.inputs.testFiles`,
        code: 'undefined-reference',
        params: { path: 'nowhere.commit', missing: 'nowhere' },
      },
      {
        at: `${VERTICES}.green.inputs.testFiles`,
        code: 'undefined-reference',
        params: { path: 'green.nothing', missing: 'green.nothing' },
      },
    ],
  );
});

// A Vertex alone would never match an output, and a path into one would be read as the whole output.
test('until naming anything but <vertex>.<action id> is an error at each name', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.flows.default.ticket.vertices.green.inputs.testFiles,
    ['until'],
    ['green', 'green.commit.files', 7],
  );
  assert.deepEqual(
    exampleSource.check(config).errors.map(({ at, code, params }) => ({ at, code, params })),
    [
      { at: `${VERTICES}.green.inputs.testFiles`, code: 'malformed-reference', params: { path: 'green' } },
      { at: `${VERTICES}.green.inputs.testFiles`, code: 'malformed-reference', params: { path: 'green.commit.files' } },
      { at: `${VERTICES}.green.inputs.testFiles`, code: 'malformed-reference', params: { path: 7 } },
    ],
  );
});

// A push saves no output, so naming one would leave the value open for good.
test('until naming an Action that makes no output is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs.testFiles, ['until'], 'green.push');
  assert.deepEqual(
    exampleSource.check(config).errors.map(({ at, code, params }) => ({ at, code, params })),
    [
      {
        at: `${VERTICES}.green.inputs.testFiles`,
        code: 'undefined-reference',
        params: { path: 'green.push', missing: 'green.push' },
      },
    ],
  );
});

test('a required list input is met when each passing token produces a different source', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['a'], changes: ['b'] }, ['a', 'b'], {
      passed: [
        { when: { claim: 'ok' }, outcome: 'go' },
        { when: { claim: 'changes' }, outcome: 'go' },
      ],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { go: 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: ['judge.a.evidence', 'judge.b.evidence'] } } },
    },
  });
  assert.deepEqual(exampleSource.check(config).errors, []);
});

test("a row's Outcome counts for every Claim token of its table, so an input one token's Check gives is unmet", () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['a'], changes: [] }, ['a'], {
      passed: [{ when: { claim: 'ok' }, outcome: 'go' }],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { go: 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'judge.a.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test("a Vertex's exhausted target counts from its first entry, so an input the Vertex gives is unmet there", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'start',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      start: { procedure: 'base-check', route: { ok: 'producer' } },
      producer: { procedure: 'base-check', max: 1, exhausted: 'consumer', route: { ok: 'producer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'producer.test.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test("an edge's exhausted target counts from its first traversal, so an input its target gives is unmet there", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'start',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      start: { procedure: 'base-check', route: { ok: { to: 'producer', max: 1, exhausted: 'consumer' } } },
      producer: { procedure: 'base-check', route: { ok: 'start' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'producer.test.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test('a failed Claim guarantees no evidence, so an optional input reading only it is warned', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'producer',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      producer: { procedure: 'base-check', route: { failed: 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'producer.test.evidence', optional: true } } },
    },
  });
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(exampleSource.firedRules(warnings).at(-1), {
    at: `${VERTICES}.consumer.inputs.evidence`,
    code: 'optional-input-unsure',
  });
});

test('a Vertex max above 1 counts as spent from the first entry, so an input a later Vertex gives is unmet', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'a',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      /* eslint-disable id-length -- single-letter Vertex ids, as the expected Problems name them */
      a: { procedure: 'base-check', max: 2, exhausted: 'consumer', route: { ok: 'b' } },
      b: { procedure: 'base-check', max: 1, exhausted: 'c', route: { ok: 'a' } },
      c: { procedure: 'base-check', route: { ok: 'a' } },
      /* eslint-enable id-length */
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'c.test.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test('a row taken by an earlier row counts its Outcome for every token, so an input one token gives is unmet', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['a'], changes: ['b'] }, ['a', 'b'], {
      passed: [
        { when: { claim: 'ok' }, outcome: 'a-go' },
        { when: {}, outcome: 'b-go' },
      ],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { 'b-go': 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'judge.b.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test(
  'a failed Claim guarantees no evidence of a later required Check, ' + 'so an optional input reading it is warned',
  () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.procedures, ['both'], {
      actions: [
        { id: 'a', do: 'check', kind: 'command', command: 'test' },
        { id: 'b', do: 'check', kind: 'command', command: 'test' },
      ],
    });
    exampleSource.putAt(config.flows.default, ['ticket'], {
      entry: 'producer',
      routes: UNROUTED_NEEDS_HUMAN,
      vertices: {
        producer: { procedure: 'both', route: { failed: 'consumer' } },
        consumer: { procedure: 'base-check', inputs: { evidence: { from: 'producer.b.evidence', optional: true } } },
      },
    });
    const { errors, warnings } = exampleSource.check(config);
    assert.deepEqual(errors, []);
    assert.deepEqual(exampleSource.firedRules(warnings).at(-1), {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'optional-input-unsure',
    });
  },
);

test('an Outcome of the stopped table carries no evidence, whatever a row names', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['test'], changes: [] }, ['test'], {
      stopped: [{ when: { 'check.test': 'passed' }, outcome: 'has-evidence' }],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { 'has-evidence': 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'judge.test.evidence' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test('a stopped Claim guarantees no evidence, so an optional input reading it is warned', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['test'], changes: [] }, ['test'], {
      stopped: [{ when: { 'check.test': 'failed' }, outcome: 'no-evidence' }],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { 'no-evidence': 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'judge.test.evidence', optional: true } } },
    },
  });
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(exampleSource.firedRules(warnings).at(-1), {
    at: `${VERTICES}.consumer.inputs.evidence`,
    code: 'optional-input-unsure',
  });
});

test('an Outcome of stopped rows carries no evidence, even when each needs a different Check passed', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: [], changes: [] }, ['a', 'b'], {
      stopped: [
        { when: { 'check.a': 'passed' }, outcome: 'go' },
        { when: { 'check.b': 'passed' }, outcome: 'go' },
      ],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { go: 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: ['judge.a.evidence', 'judge.b.evidence'] } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.evidence`,
      code: 'required-input-unsure',
    },
  ]);
});

test('an optional input that only some ways of an Outcome produce is warned', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures,
    ['judge'],
    judge({ ok: ['a'], changes: [] }, ['a'], {
      passed: [
        { when: { claim: 'ok' }, outcome: 'go' },
        { when: { claim: 'changes' }, outcome: 'go' },
      ],
    }),
  );
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { go: 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { evidence: { from: 'judge.a.evidence', optional: true } } },
    },
  });
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(exampleSource.firedRules(warnings).at(-1), {
    at: `${VERTICES}.consumer.inputs.evidence`,
    code: 'optional-input-unsure',
  });
});

test('a harness failure leaves no response', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures, ['judge'], judge({ ok: [], changes: [] }, []));
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { 'harness-timeout': 'consumer' } },
      consumer: { procedure: 'base-check', inputs: { report: { from: 'judge.judge.response' } } },
    },
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.consumer.inputs.report`,
      code: 'required-input-unsure',
    },
  ]);
});

// A worktree with nothing to rescue leaves no rescue (N4), so no route guarantees one.
test('a required input from a rescue is an error, on a route that rescues', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['senior-green'].inputs.previous, ['optional']);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.senior-green.inputs.previous`,
      code: 'required-input-unsure',
    },
  ]);
});

test('an optional input from a rescue on a route that rescues gets no warning', () => {
  const { warnings } = exampleSource.check(exampleSource.config());
  assert.deepEqual(
    warnings.filter((warning) => warning.at === `${VERTICES}.senior-green.inputs.previous`),
    [],
  );
});

test('a passing Outcome leaves no rescue', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'], ['route'], { ok: 'reviewer' });
  exampleSource.putAt(config.flows.default.ticket.vertices.reviewer.inputs, ['previous'], {
    from: 'implementer-fix.rescue',
    optional: true,
  });
  assert.deepEqual(
    exampleSource.firedRules(
      exampleSource.check(config).warnings.filter((warning) => warning.at === `${VERTICES}.reviewer.inputs.previous`),
    ),
    [{ at: `${VERTICES}.reviewer.inputs.previous`, code: 'optional-input-unsure' }],
  );
});

test('a read-only Vertex leaves no rescue', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green, ['access'], 'read-only');
  assert.deepEqual(
    exampleSource.firedRules(
      exampleSource
        .check(config)
        .warnings.filter((warning) => warning.at === `${VERTICES}.senior-green.inputs.previous`),
    ),
    [{ at: `${VERTICES}.senior-green.inputs.previous`, code: 'optional-input-unsure' }],
  );
});

// A Check of each kind that leaves an output when it fails (#782), over the response CHECKED_SCHEMA types: a repeat
// Check leaves none.
const CHECKED_SCHEMA = procedures.object({
  claim: { type: 'string', enum: ['ok', 'blocked'] },
  done: { type: 'boolean' },
  tests: procedures.STRING_LIST,
  items: { type: 'array', items: procedures.object({ id: procedures.STRING, text: procedures.STRING }) },
  settled: { type: 'array', items: procedures.object({ id: procedures.STRING, why: procedures.STRING }) },
});
const LEAVES_OUTPUT: Record<Exclude<procedures.CheckKind, 'repeat'>, object> = {
  command: { command: 'test' },
  'tests-fail': { command: 'test', testNames: 'response.tests' },
  response: { field: 'done', is: true },
  'items-kept': { lists: [{ list: 'items', fields: ['text'] }], settled: 'settled' },
  'change-class': { classes: [{ name: 'docs', paths: ['docs/**'] }], otherwise: 'docs' },
};
// The Problems of a Flow whose entry runs those Checks, all required by ok, and routes ok and failed to a Vertex each,
// which reads every Check's output under its kind's name.
function readingOutputs(input: { optional?: true }) {
  const config = exampleSource.config();
  const kinds = Object.entries(LEAVES_OUTPUT);
  exampleSource.putAt(config.procedures, ['judge'], {
    access: 'read-only',
    claimTokens: { ok: { requires: kinds.map(([kind]) => `${kind}-check`) }, blocked: { stop: true } },
    actions: [
      { id: 'judge', do: 'agent', brief: 'review.md', schema: 'judge.schema.json' },
      ...kinds.map(([kind, keys]) => ({ id: `${kind}-check`, do: 'check', kind, ...keys })),
    ],
  });
  const inputs = Object.fromEntries(kinds.map(([kind]) => [kind, { from: `judge.${kind}-check.output`, ...input }]));
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { ok: 'after-pass', failed: 'after-failure' } },
      'after-pass': { procedure: 'base-check', inputs },
      'after-failure': { procedure: 'base-check', inputs },
    },
  });
  return exampleSource.check(config, { ...exampleSource.schemas(), 'judge.schema.json': CHECKED_SCHEMA });
}
const inputsOf = (vertex: string, code: string) =>
  Object.keys(LEAVES_OUTPUT).map((kind) => ({ at: `${VERTICES}.${vertex}.inputs.${kind}`, code }));

// Another required Check may be the one that failed, and a pass on an older tree fails the Visit with no output (R1b),
// so, like a rescue, an output never meets a required input alone.
test("a failed Check's output may arrive by the route it fails by, never the other, and neither guarantees it", () => {
  const optional = readingOutputs({ optional: true });
  assert.deepEqual(optional.errors, []);
  assert.deepEqual(
    exampleSource.firedRules(optional.warnings).filter((warning) => warning.code === 'optional-input-unsure'),
    inputsOf('after-pass', 'optional-input-unsure'),
  );
  assert.deepEqual(exampleSource.firedRules(readingOutputs({}).errors), [
    ...inputsOf('after-pass', 'required-input-unsure'),
    ...inputsOf('after-failure', 'required-input-unsure'),
  ]);
});

// A Check may fail on a Visit that still passes, when its token does not require it, or in a pass before a stop (#782).
test("a failed Check's output may arrive from a Visit that passed without requiring the Check, or stopped", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures, ['judge'], {
    access: 'read-only',
    claimTokens: { ok: { requires: [] }, blocked: { stop: true } },
    actions: [
      { id: 'judge', do: 'agent', brief: 'review.md', schema: 'judge.schema.json' },
      { id: 'done', do: 'check', kind: 'response', field: 'done', is: true },
    ],
  });
  const inputs = { why: { from: 'judge.done.output', optional: true } };
  exampleSource.putAt(config.flows.default, ['ticket'], {
    entry: 'judge',
    routes: UNROUTED_NEEDS_HUMAN,
    vertices: {
      judge: { use: 'reviewer', procedure: 'judge', route: { ok: 'after-pass', blocked: 'after-stop' } },
      'after-pass': { procedure: 'base-check', inputs },
      'after-stop': { procedure: 'base-check', inputs },
    },
  });
  const { errors, warnings } = exampleSource.check(config, {
    ...exampleSource.schemas(),
    'judge.schema.json': CHECKED_SCHEMA,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(
    exampleSource.firedRules(warnings).filter((warning) => /unsure|unreachable/.test(warning.code)),
    [],
  );
});

// The reviewer is shown what it reported before, so that it names a class the same again (#334).
test("the example's reviewer input from its own earlier Findings is accepted", () => {
  const config = exampleSource.config();
  const own = Object.values(config.flows.default.ticket.vertices.reviewer.inputs).filter((input) =>
    [input.from].flat().join().includes('reviewer.review.response'),
  );
  assert.deepEqual(
    own.map((input) => 'optional' in input && input.optional),
    [true],
  );
  assert.deepEqual(exampleSource.check(config).errors, []);
});

// An answered call always has its start commit, so it is as sure on a route as its response (#785, Q3 C).
test("a required input may read an Agent's start commit where every route runs the Agent", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs, ['redStart'], {
    from: ['red.red.startCommit', 'senior-red.red.startCommit'],
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), []);
});
