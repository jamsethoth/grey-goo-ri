// The validator's rules for an await-approval Action: its Decisions, its reply check, its place in its Procedure, and
// the Outcomes and labels a Vertex that asks gets (X1, V4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as report from '../../lib/validate/report.ts';
import * as exampleSource from '../support/example-source.ts';

// A case about a rule asserts which one fired and where: a Problem's `code` and `at` (lib/validate/report.ts).
/* eslint-disable id-denylist -- a Problem's key is at */

const VERTICES = 'flows.default.ticket.vertices';

const MALFORMED: [string, (config: exampleSource.Source) => void, exampleSource.FiredRule[]][] = [
  [
    'a Decision a Decide Label cannot carry',
    (config) => {
      exampleSource.putAt(config.procedures.publish.actions, ['3'], {
        id: 'ask',
        do: 'await-approval',
        decisions: ['Approved', 'not ok'],
      });
    },
    [
      { at: 'procedures.publish.actions[3]', code: 'invalid-name' },
      { at: 'procedures.publish.actions[3]', code: 'invalid-name' },
    ],
  ],
  [
    'a Decision the engine reserves',
    (config) => {
      exampleSource.putAt(config.procedures.publish.actions, ['3'], {
        id: 'ask',
        do: 'await-approval',
        decisions: ['failed', 'needs-human', 'harness-timeout'],
      });
    },
    [
      { at: 'procedures.publish.actions[3]', code: 'reserved-name' },
      { at: 'procedures.publish.actions[3]', code: 'reserved-name' },
      { at: 'procedures.publish.actions[3]', code: 'reserved-name' },
    ],
  ],
  [
    'an await-approval that is not the last Action',
    (config) => {
      config.procedures.publish.actions.splice(2, 0, { id: 'ask', do: 'await-approval' });
    },
    [{ at: 'procedures.publish.actions[2]', code: 'await-approval-not-last' }],
  ],
  [
    'an await-approval in a Procedure with an agent Action',
    (config) => {
      config.procedures.implement.actions.push({ id: 'ask', do: 'await-approval' });
    },
    [{ at: 'procedures.implement.actions[5]', code: 'await-approval-with-agent' }],
  ],
];

for (const [what, mutate, errors] of MALFORMED) {
  test(`an await-approval is rejected for ${what}`, () => {
    const config = exampleSource.config();
    mutate(config);
    const found = exampleSource.check(config).errors.map(({ at, code }) => ({ at, code }));
    assert.deepEqual(found, errors);
  });
}

// The example with a Vertex that asks a human, through the Action `ask`.
function askingConfig(ask: Record<string, unknown> = { id: 'ask', do: 'await-approval' }) {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures, ['approval'], { actions: [ask] });
  exampleSource.putAt(config.flows.default.ticket.vertices, ['approve'], {
    procedure: 'approval',
    route: { approved: { end: 'needs-human' }, rejected: { end: 'needs-replan' } },
  });
  return config;
}

test("await-approval's decisions default to approved and rejected, and are the Procedure's Outcomes", () => {
  const { flows, errors } = exampleSource.check(askingConfig());
  assert.deepEqual(errors, []);
  assert.deepEqual(flows.default.ticket.vertices.approve.outcomes, ['approved', 'rejected']);
});

test('a declared Decision that no route takes is an unrouted Outcome', () => {
  const config = askingConfig({ id: 'ask', do: 'await-approval', decisions: ['approved', 'deferred'] });
  exampleSource.putAt(config.flows.default.ticket.routes, ['*']);
  const { errors } = exampleSource.check(config);
  assert.ok(
    errors.some(({ at, code }) => at === `${VERTICES}.approve` && code === 'unrouted-outcome'),
    JSON.stringify(errors),
  );
});

// Both halves of a renamed Decision wait only on their own Vertex, so they show beside an unrelated error (#436, D3 C).
test('a renamed Decision reports its dead key and its unrouted new name beside an unrelated error', () => {
  const config = askingConfig({ id: 'ask', do: 'await-approval', decisions: ['approved', 'deferred'] });
  exampleSource.putAt(config.flows.default.ticket.routes, ['*']);
  config.flows.default.actionCap = -1;
  const { errors } = exampleSource.check(config);
  const fired = (at: string, code: string) => errors.some((problem) => problem.at === at && problem.code === code);
  assert.ok(fired('flows.default.actionCap', 'not-a-positive-integer'), JSON.stringify(errors));
  assert.ok(fired(`${VERTICES}.approve.route.rejected`, 'unknown-outcome'), JSON.stringify(errors));
  assert.ok(fired(`${VERTICES}.approve`, 'unrouted-outcome'), JSON.stringify(errors));
});

test('a failing Check before an await-approval gives failed beside the Decisions', () => {
  const config = askingConfig();
  exampleSource.putAt(
    config.procedures,
    ['approval', 'actions'],
    [
      { id: 'gate', do: 'check', kind: 'command', command: 'test' },
      { id: 'ask', do: 'await-approval' },
    ],
  );
  const { flows, errors } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(flows.default.ticket.vertices.approve.outcomes, ['approved', 'rejected', 'failed']);
});

test('the Resolved Flow lists the Await and Decide Labels of a Vertex that asks, and none for any other', () => {
  const { flows } = exampleSource.check(askingConfig());
  assert.deepEqual(flows.default.ticket.vertices.approve.approvalLabels, {
    await: 'gg:await:approve',
    decide: ['gg:decide:approve:approved', 'gg:decide:approve:rejected'],
  });
  assert.equal(flows.default.ticket.vertices.red.approvalLabels, null);
});

test('the Resolved Flow names the Await and Decide Labels under the configured prefix', () => {
  const config = { ...askingConfig(), labelPrefix: 'x' };
  const { flows } = exampleSource.check(config);
  assert.equal(flows.default.ticket.vertices.approve.approvalLabels?.await, 'x:await:approve');
});

test('a passed table beside an await-approval never applies: a Decision is the Outcome', () => {
  const config = askingConfig();
  exampleSource.putAt(config.procedures, ['approval', 'passed'], [{ when: { pass: 1 }, outcome: 'never' }]);
  const found = exampleSource.check(config).errors.map(({ at, code }) => ({ at, code }));
  assert.deepEqual(found, [{ at: 'procedures.approval.passed', code: 'table-never-applies' }]);
});

test('a Decision named after an Object.prototype property is an Outcome like any other', () => {
  const config = askingConfig({ id: 'ask', do: 'await-approval', decisions: ['constructor', 'rejected'] });
  exampleSource.putAt(config.flows.default.ticket.vertices, ['approve', 'route'], {
    constructor: { end: 'needs-human' },
  });
  const { flows, errors } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(flows.default.ticket.vertices.approve.outcomes, ['constructor', 'rejected']);
  assert.deepEqual(flows.default.ticket.vertices.approve.approvalLabels?.decide, [
    'gg:decide:approve:constructor',
    'gg:decide:approve:rejected',
  ]);
});

test('a repeated Decision is reported', () => {
  const config = askingConfig({ id: 'ask', do: 'await-approval', decisions: ['approved', 'approved', 'rejected'] });
  const found = exampleSource.check(config).errors.map(({ at, code }) => ({ at, code }));
  assert.deepEqual(found, [{ at: 'procedures.approval.actions[0]', code: 'repeated-decision' }]);
});

test('otherwise beside an await-approval with no Check before it is reported: nothing can fail', () => {
  const config = askingConfig();
  exampleSource.putAt(config.procedures, ['approval', 'otherwise'], 'approved');
  const found = exampleSource.check(config).errors.map(({ at, code }) => ({ at, code }));
  assert.deepEqual(found, [{ at: 'procedures.approval.otherwise', code: 'invalid-otherwise' }]);
});

test('otherwise beside an await-approval with a Check before it names the failed Outcome, and is kept', () => {
  const config = askingConfig();
  exampleSource.putAt(
    config.procedures,
    ['approval', 'actions'],
    [
      { id: 'gate', do: 'check', kind: 'command', command: 'test' },
      { id: 'ask', do: 'await-approval' },
    ],
  );
  exampleSource.putAt(config.procedures, ['approval', 'otherwise'], 'rejected');
  const { flows, errors } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(flows.default.ticket.vertices.approve.outcomes, ['approved', 'rejected']);
});

test('a repeated Decision is reported beside every other mistake in its list', () => {
  const config = askingConfig({ id: 'ask', do: 'await-approval', decisions: ['failed', 'failed', 'Needs-Work'] });
  const found = exampleSource.check(config).errors.map(({ code }) => code);
  assert.deepEqual(found, ['repeated-decision', 'reserved-name', 'invalid-name']);
});

// A reply check (#710): the asking Vertex's input lists whose items' ids a reply must name, for the Decisions it
// covers. `approve` takes the review's findings as `inputs.findings`, and `summary` as a list that is not one.
function replyCheckConfig(reply: unknown) {
  const config = askingConfig({ id: 'ask', do: 'await-approval', reply });
  exampleSource.putAt(config.flows.default.ticket.vertices, ['approve', 'inputs'], {
    findings: { from: 'reviewer.review.response.findings', optional: true },
    summary: { from: 'reviewer.review.response.summary', optional: true },
  });
  return config;
}
// The example's schemas, with an id on each review finding, as this repository's review schema has.
function findingsWithIds() {
  const files = exampleSource.schemas();
  const items = ['properties', 'findings', 'items'];
  exampleSource.putAt(files['review.schema.json'], [...items, 'properties', 'id'], { type: 'string' });
  exampleSource.putAt(files['review.schema.json'], [...items, 'required', '5'], 'id');
  return files;
}
const REPLY = { ids: ['inputs.findings'], outcomes: ['approved'] };

test("an await-approval's reply check is valid and kept in the Resolved Flow as declared", () => {
  const { flows, errors } = exampleSource.check(replyCheckConfig(REPLY), findingsWithIds());
  assert.deepEqual(errors, []);
  const [ask] = flows.default.procedures.approval.actions;
  assert.deepEqual(ask?.reply, REPLY);
});

// Every malformed shape a reply check can take, each reported with its own code at the await-approval (#710 DoD 1).
const MALFORMED_REPLY: [string, unknown][] = [
  ['a reply check that is not an object', ['inputs.findings']],
  ['a reply check with no ids', { outcomes: ['approved'] }],
  ['a reply check with no outcomes', { ids: ['inputs.findings'] }],
  ['ids that are not a list', { ids: 'inputs.findings', outcomes: ['approved'] }],
  ['an empty ids list', { ids: [], outcomes: ['approved'] }],
  ['an id list that is not a reference path', { ids: [3], outcomes: ['approved'] }],
  ['an id list outside the inputs', { ids: ['claim'], outcomes: ['approved'] }],
  ['outcomes that are not a list', { ids: ['inputs.findings'], outcomes: 'approved' }],
  ['an empty outcomes list', { ids: ['inputs.findings'], outcomes: [] }],
  ['an outcome that is not a Decision of the await-approval', { ids: ['inputs.findings'], outcomes: ['deferred'] }],
  ['an outcome that is not a name', { ids: ['inputs.findings'], outcomes: [true] }],
  ['a repeated outcome', { ids: ['inputs.findings'], outcomes: ['approved', 'approved'] }],
  ['a repeated id list', { ids: ['inputs.findings', 'inputs.findings'], outcomes: ['approved'] }],
  ['a key a reply check does not declare', { ...REPLY, also: 'more' }],
];

for (const [what, reply] of MALFORMED_REPLY) {
  test(`an await-approval is rejected for ${what}, with the reply check's code`, () => {
    const found = exampleSource.check(replyCheckConfig(reply), findingsWithIds()).errors;
    assert.deepEqual(exampleSource.firedRules(found), [
      { at: 'procedures.approval.actions[0]', code: 'malformed-reply-check' },
    ]);
  });
}

test("the reply check's Problem code is a listed code", () => {
  assert.ok(report.PROBLEM_CODES.includes('malformed-reply-check' as (typeof report.PROBLEM_CODES)[number]));
});

// Each id list is typed at the asking Vertex, as a list of objects with an id, so the reply is held to real ids.
const UNTYPED_REPLY: [string, string, () => ReturnType<typeof exampleSource.schemas>, string][] = [
  ['an input the Vertex does not take', 'inputs.missing', findingsWithIds, 'undefined-reference'],
  ['an input that is not a list of objects', 'inputs.summary', findingsWithIds, 'not-a-list-of-objects'],
  ['a list whose items carry no id', 'inputs.findings', exampleSource.schemas, 'malformed-reply-check'],
  ['the inputs themselves', 'inputs', findingsWithIds, 'not-a-list-of-objects'],
];

for (const [what, path, schemas, code] of UNTYPED_REPLY) {
  test(`a reply check's id list is reported at the asking Vertex for ${what}`, () => {
    const { errors } = exampleSource.check(replyCheckConfig({ ids: [path], outcomes: ['approved'] }), schemas());
    assert.deepEqual(exampleSource.firedAtVertices(errors), [
      { at: 'procedures.approval.actions[0]', code, flow: 'default', vertex: 'approve' },
    ]);
  });
}

// The reply matcher reads each id as a string, so an id of any other type is reported where the list is typed.
function findingsWithIdOf(idSchema: unknown) {
  const files = findingsWithIds();
  exampleSource.putAt(files['review.schema.json'], ['properties', 'findings', 'items', 'properties', 'id'], idSchema);
  return files;
}
const ID_SCHEMAS: [string, unknown, boolean][] = [
  ['a string', { type: 'string' }, true],
  ['a string enum', { type: 'string', enum: ['F1', 'F2'] }, true],
  ['an integer', { type: 'integer' }, false],
  ['a boolean', { type: 'boolean' }, false],
  [
    'an object',
    {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count'],
      additionalProperties: false,
    },
    false,
  ],
  ['a list of strings', { type: 'array', items: { type: 'string' } }, false],
];

for (const [what, idSchema, valid] of ID_SCHEMAS) {
  const outcome = valid ? 'valid' : 'reported at the asking Vertex';
  test(`a reply check's id list whose items' id is ${what} is ${outcome}`, () => {
    const { errors } = exampleSource.check(replyCheckConfig(REPLY), findingsWithIdOf(idSchema));
    const expected = [
      { at: 'procedures.approval.actions[0]', code: 'malformed-reply-check', flow: 'default', vertex: 'approve' },
    ];
    assert.deepEqual(exampleSource.firedAtVertices(errors), valid ? [] : expected);
  });
}
