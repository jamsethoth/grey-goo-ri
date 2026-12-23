import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as procedureChecks from '../../lib/validate/procedures.ts';
import * as exampleSource from '../support/example-source.ts';
import * as procedureActions from '../support/procedure-actions.ts';

// A case about a rule asserts which one fired and where: a Problem's `code` and `at` (lib/validate/report.ts).
/* eslint-disable id-denylist -- a Problem's key is at */

const VERTICES = 'flows.default.ticket.vertices';

test('a Claim enum that differs from the declared tokens is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures['tests-fail'].claimTokens, ['stuck'], { stop: true });
  const { errors } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), [
    {
      at: 'procedures.tests-fail.claimTokens',
      code: 'claim-enum-mismatch',
    },
  ]);
  assert.deepEqual(errors[0].params, {
    schema: 'red.schema.json',
    enum: ['ok', 'blocked'],
    tokens: ['ok', 'blocked', 'stuck'],
  });
});

test('a schema outside the strict subset is an error naming the file', () => {
  const files = exampleSource.schemas();
  exampleSource.putAt(files['review.schema.json'], ['properties', 'summary'], { type: 'string', minLength: 1 });
  const { errors } = exampleSource.check(exampleSource.config(), files);
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'procedures.review.actions[0]', code: 'schema-not-strict' },
  ]);
  assert.deepEqual(errors[0].params, {
    schema: 'review.schema.json',
    reason: '(root).summary: keyword "minLength" is outside the strict subset',
  });
});

test('a schema that cannot be read is an error naming the file', () => {
  const files = exampleSource.schemas();
  delete files['review.schema.json'];
  const { errors } = exampleSource.check(exampleSource.config(), files);
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'procedures.review.actions[0]', code: 'schema-unreadable' },
  ]);
  assert.deepEqual(errors[0].params, { schema: 'review.schema.json', reason: 'no such file' });
});

test('an undeclared command is an error naming the Check', () => {
  const config = exampleSource.config();
  procedureActions.actionById(config.procedures.implement, 'test').command = 'lint';
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.implement.actions[1]',
      code: 'undeclared-command',
    },
  ]);
});

test('a reference to a field the schema lacks is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures['tests-fail'].stopped, ['0', 'when'], { 'response.cause': 'misscoped' });
  config.flows.default.ticket.vertices.red.inputs.findings.from = 'reviewer.review.response.issues';
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: 'procedures.tests-fail.stopped[0]', code: 'undefined-reference' },
    { at: `${VERTICES}.red.inputs.findings`, code: 'undefined-reference' },
  ]);
});

test("a reference through an Action the Vertex's Procedure lacks is an error", () => {
  const config = exampleSource.config();
  config.flows.default.ticket.vertices.green.inputs.testFiles.from = ['red.commits.files', 'senior-red.commit.files'];
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: `${VERTICES}.green.inputs.testFiles`, code: 'undefined-reference' },
  ]);
});

test('a malformed reference path is the same error in a rule field and an input', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures['tests-fail'].stopped, ['0', 'when'], { 'a..b': 'misscoped' });
  config.flows.default.ticket.vertices.red.inputs.findings.from = 'a..b';
  const { errors } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'procedures.tests-fail.stopped[0]', code: 'malformed-reference' },
    { at: `${VERTICES}.red.inputs.findings`, code: 'malformed-reference' },
  ]);
});

test('a list input with sources of different types is an error', () => {
  const config = exampleSource.config();
  config.flows.default.ticket.vertices.reviewer.inputs.report.from = ['green.green.response', 'red.red.response'];
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.reviewer.inputs.report`,
      code: 'source-types-differ',
    },
  ]);
});

test('pick on a source that is not a list of objects is an error', () => {
  const config = exampleSource.config();
  config.flows.default.ticket.vertices['implementer-fix'].inputs.testFiles = {
    from: 'reviewer.review.response.summary',
    pick: 'file',
  };
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.implementer-fix.inputs.testFiles`,
      code: 'not-a-list-of-objects',
    },
  ]);
});

test('tests: named reading anything but a list of strings is an error', () => {
  const config = exampleSource.config();
  config.procedures.fix.tests.named = 'inputs.findings';
  assert.deepEqual(exampleSource.firedAtVertices(exampleSource.check(config).errors), [
    { at: 'procedures.fix.tests', code: 'not-a-list-of-strings', flow: 'default', vertex: 'implementer-fix' },
    { at: 'procedures.fix.tests', code: 'not-a-list-of-strings', flow: 'default', vertex: 'senior-dev' },
  ]);
});

const NAMED_VALUES: [string, unknown, string][] = [
  ['a number', 3, 'malformed-reference'],
  ['empty', '', 'malformed-reference'],
  ['undefined', undefined, 'invalid-tests-setting'],
];
for (const [what, named, code] of NAMED_VALUES) {
  test(`tests: named that is ${what} is an error`, () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.procedures.fix.tests, ['named'], named);
    assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
      { at: 'procedures.fix.tests', code },
    ]);
  });
}

test('tests with a key beside named is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.fix.tests, ['other'], 1);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: 'procedures.fix.tests', code: 'invalid-tests-setting' },
  ]);
});

test('is left out on a field that is neither an enum nor a boolean reports the field', () => {
  const config = exampleSource.config();
  exampleSource.putAt(procedureActions.actionById(config.procedures.review, 'review-pass'), ['allOf', '0'], {
    field: 'summary',
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: 'procedures.review.actions[1]', code: 'invalid-condition-field' },
  ]);
});

test('a Check parameter of the wrong type is an error', () => {
  const config = exampleSource.config();
  procedureActions.actionById(config.procedures['tests-fail'], 'red-check').testNames = 'response.summary';
  procedureActions.actionById(config.procedures.review, 'repeat').fields = ['file', 'line'];
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.tests-fail.actions[1]',
      code: 'not-a-list-of-strings',
    },
    { at: 'procedures.review.actions[2]', code: 'unknown-item-field' },
  ]);
});

test('a response Check condition outside the schema or its values is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(procedureActions.actionById(config.procedures.review, 'review-pass'), ['allOf', '0'], {
    field: 'definitionOfDoneMet',
    is: 'yes',
  });
  exampleSource.putAt(procedureActions.actionById(config.procedures.review, 'review-pass'), ['allOf', '2', 'where'], {
    severity: ['blocker', 'critical'],
  });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.review.actions[1]',
      code: 'condition-value-mismatch',
    },
    {
      at: 'procedures.review.actions[1]',
      code: 'condition-value-mismatch',
    },
  ]);
});

test('a rule on a free-text field is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures['tests-fail'].stopped, ['0', 'when'], { 'response.summary': 'x' });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.tests-fail.stopped[0]',
      code: 'invalid-rule-field',
    },
  ]);
});

test('a malformed rule condition is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.review.passed, ['1', 'when'], { 'check.repeat': { '!=': 'passed' } });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.review.passed[1]',
      code: 'invalid-rule-condition',
    },
  ]);
});

test('a condition that does not fit its field is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.implement, ['passed'], [{ when: { pass: 'two' }, outcome: 'ok' }]);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.implement.passed[0]',
      code: 'rule-condition-mismatch',
    },
  ]);
});

test('a row that never fires is an error from the rule table analysis', () => {
  const config = exampleSource.config();
  config.procedures['tests-fail'].stopped.push({ when: { 'response.reason': 'misscoped' }, outcome: 'again' });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.tests-fail.stopped',
      code: 'never-firing-row',
    },
  ]);
});

test('a passed row on a required Check failing is unreachable', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.implement, ['passed'], [{ when: { 'check.test': 'failed' }, outcome: 'odd' }]);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.implement.passed',
      code: 'unreachable-row',
    },
  ]);
});

test('a failed table in a Procedure whose tokens require no Check is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.procedures.review,
    ['failed'],
    [{ when: { 'check.repeat': 'failed' }, outcome: 'repeat' }],
  );
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.review.failed',
      code: 'table-never-applies',
    },
  ]);
});

test('a rule on an input is typed at each Vertex using the Procedure', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'].inputs, ['needsTest'], {
    from: 'reviewer.review.response.needsTest',
    optional: true,
  });
  exampleSource.putAt(config.procedures.fix, ['passed'], [{ when: { 'inputs.needsTest': true }, outcome: 'ok' }]);
  assert.deepEqual(exampleSource.firedAtVertices(exampleSource.check(config).errors), [
    { at: 'procedures.fix.passed[0]', code: 'undefined-reference', flow: 'default', vertex: 'senior-dev' },
  ]);
});

test(
  'a passed row on a Check its token requires failing is unreachable ' + 'even when another token requires nothing',
  () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.procedures.implement.claimTokens, ['partial'], { requires: [] });
    exampleSource.putAt(
      config.procedures.implement,
      ['passed'],
      [{ when: { claim: 'ok', 'check.test': 'failed' }, outcome: 'odd' }],
    );
    const files = exampleSource.schemas();
    exampleSource.putAt(files['implement.schema.json'], ['properties', 'claim', 'enum'], ['ok', 'blocked', 'partial']);
    exampleSource.putAt(config.procedures.fix.claimTokens, ['partial'], { requires: [] });
    // fix's partial commits with no Check, which implement's error no longer holds (#449, Q2 A).
    assert.deepEqual(exampleSource.firedRules(exampleSource.check(config, files).errors), [
      {
        at: 'procedures.implement.passed',
        code: 'unreachable-row',
      },
      { at: `${VERTICES}.implementer-fix`, code: 'commit-without-check' },
      { at: `${VERTICES}.senior-dev`, code: 'commit-without-check' },
    ]);
  },
);

test("a failed row on its token's only required Check passing is unreachable", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.implement, ['failed'], [{ when: { 'check.test': 'passed' }, outcome: 'odd' }]);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: 'procedures.implement.failed',
      code: 'unreachable-row',
    },
  ]);
});

// A Check records only passed or failed, so a row on not-run could never match (#438 Q1 A). Each table puts the
// row where the Check's state is otherwise open: an unrequired Check in passed, the failing one in failed.
const NOT_RUN_ROWS: Record<procedureChecks.TableName, (config: exampleSource.Source) => string> = {
  passed: (config) => {
    config.procedures.review.passed.unshift({ when: { 'check.repeat': 'not-run' }, outcome: 'repeat' });
    return 'procedures.review.passed';
  },
  failed: (config) => {
    exampleSource.putAt(
      config.procedures.implement,
      ['failed'],
      [{ when: { 'check.test': 'not-run' }, outcome: 'misscoped' }],
    );
    return 'procedures.implement.failed';
  },
  stopped: (config) => {
    exampleSource.putAt(
      config.procedures.implement,
      ['stopped'],
      [{ when: { 'check.test': 'not-run' }, outcome: 'misscoped' }, ...config.procedures.implement.stopped],
    );
    return 'procedures.implement.stopped';
  },
};

for (const table of procedureChecks.TABLES) {
  test(`a rule on a Check's not-run state is refused in the ${table} table`, () => {
    const config = exampleSource.config();
    const at = NOT_RUN_ROWS[table](config);
    assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [{ at, code: 'unreachable-row' }]);
  });
}

// The request's list of the states a rule reads, and the states the frozen Execution Record saves, agree, so a rule
// written from the request can match (#438).
test('the Check states the request lets a rule name are the states the Execution Record saves', () => {
  const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const [, saved] = text('docs/interfaces/record.md').match(/^visitState\.checks\.\*\.state: (.+) \(/m)!;
  const [, listed] = text('docs/requests/node-harness-dag.md').match(/`check\.<id>` \(([^)]+)\)/)!;
  assert.deepEqual(
    [...listed.matchAll(/`([^`]+)`/g)].map(([, state]) => state),
    saved.split(' | ').map((state) => JSON.parse(state) as string),
  );
});

test('a token whose every passing case a row maps away is not an Outcome', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.procedures.implement.claimTokens, ['partial'], { requires: ['test'] });
  exampleSource.putAt(config.procedures.implement, ['passed'], [{ when: { claim: 'ok' }, outcome: 'done-ish' }]);
  const files = exampleSource.schemas();
  exampleSource.putAt(files['implement.schema.json'], ['properties', 'claim', 'enum'], ['ok', 'blocked', 'partial']);
  exampleSource.putAt(config.procedures.fix.claimTokens, ['partial'], { requires: ['test'] });
  exampleSource.putAt(config.flows.default.ticket.routes, ['done-ish'], 'reviewer');
  // No row gives ok now, so a route keyed by it is one gg never takes (#436).
  exampleSource.putAt(config.flows.default.ticket.vertices.green.route, ['ok']);
  exampleSource.putAt(config.flows.default.ticket.vertices['senior-green'].route, ['ok']);
  const { errors, flows } = exampleSource.check(config, files);
  assert.deepEqual(errors, []);
  assert.deepEqual(flows.default.ticket.vertices.green.outcomes, [
    'done-ish',
    'partial',
    'failed',
    'misscoped',
    'bad-test',
    'blocked',
    'harness-timeout',
    'harness-transient',
    'harness-unparsed',
    'harness-handoff',
    'nothing-to-publish',
  ]);
});

test('engine outputs have their fields: rescue, evidence and cleanup', () => {
  const config = exampleSource.config();
  config.flows.default.ticket.vertices.green.inputs.previous.from = 'green.rescue.ref';
  config.flows.default.ticket.vertices.green.inputs.red.from = [
    'red.red-check.evidence.output',
    'senior-red.red-check.cleanup.confirmed',
  ];
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.green.inputs.red`,
      code: 'source-types-differ',
    },
  ]);
});

test("a rescue and a Check's evidence are different types", () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    config.flows.default.ticket.vertices.green.inputs.previous,
    ['from'],
    ['green.rescue', 'green.test.evidence'],
  );
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    {
      at: `${VERTICES}.green.inputs.previous`,
      code: 'source-types-differ',
    },
  ]);
});

test('schemas that differ only in the order of required or enum are one type', () => {
  const config = exampleSource.config();
  procedureActions.actionById(config.procedures.fix, 'fix').schema = 'fix.schema.json';
  const files = exampleSource.schemas();
  files['fix.schema.json'] = structuredClone(files['implement.schema.json']);
  files['fix.schema.json'].required!.reverse();
  files['fix.schema.json'].properties!.reason.enum!.reverse();
  assert.deepEqual(exampleSource.check(config, files).errors, []);
});

test("a Check's evidence and a response object of the same fields are one type", () => {
  const config = exampleSource.config();
  procedureActions.actionById(config.procedures.fix, 'fix').schema = 'fix.schema.json';
  const files = exampleSource.schemas();
  files['fix.schema.json'] = structuredClone(files['implement.schema.json']);
  exampleSource.putAt(files['fix.schema.json'], ['properties', 'output'], {
    type: 'object',
    properties: { command: { type: 'string' }, output: { type: 'string' }, foundByNameOnly: { type: 'boolean' } },
    required: ['command', 'output', 'foundByNameOnly'],
    additionalProperties: false,
  });
  files['fix.schema.json'].required!.push('output');
  config.flows.default.ticket.vertices.green.inputs.red.from = [
    'red.red-check.evidence',
    'implementer-fix.fix.response.output',
  ];
  config.flows.default.ticket.vertices.reviewer.inputs.report.from = [
    'green.green.response',
    'senior-green.green.response',
  ];
  // Put, not assigned, since these two gain the input with #776.
  const report = { from: ['green.green.response'], optional: true };
  exampleSource.putAt(config.flows.default.ticket.vertices.green.inputs, ['report'], report);
  exampleSource.putAt(config.flows.default.ticket.vertices['senior-green'].inputs, ['report'], report);
  config.flows.default.ticket.vertices['implementer-fix'].inputs.report.from = ['green.green.response'];
  config.flows.default.ticket.vertices['senior-dev'].inputs.report.from = ['green.green.response'];
  config.flows.default.ticket.vertices.publish.inputs.report.from = ['green.green.response'];
  assert.deepEqual(exampleSource.check(config, files).errors, []);
});

test('a row partly taken only across Claim tokens is warned once', () => {
  const config = exampleSource.config();
  // In token ok's inputs row 1 takes all of row 2; in token changes' row 2 is free. Together it is partly taken.
  exampleSource.putAt(
    config.procedures.review,
    ['passed'],
    [
      { when: { claim: 'ok' }, outcome: 'ok' },
      { when: {}, outcome: 'other' },
    ],
  );
  // The reviewer still loops back, so the Flow's inputs keep a producing path; with no changes, implementer-fix is cut
  // off.
  exampleSource.putAt(config.flows.default.ticket.vertices.reviewer.route, ['other'], {
    to: 'red',
    max: 2,
    exhausted: 'senior-red',
  });
  // The reviewer no longer produces retest, changes, repeat or class-repeat, so their routes are ones gg never takes
  // (#436).
  for (const outcome of ['retest', 'changes', 'repeat', 'class-repeat'])
    exampleSource.putAt(config.flows.default.ticket.vertices.reviewer.route, [outcome]);
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(exampleSource.firedRules(warnings), [
    {
      at: 'procedures.review.passed',
      code: 'overlapping-rows',
    },
    { at: `${VERTICES}.implementer-fix`, code: 'unreachable-vertex' },
  ]);
});

// A reference gg reads at run time is typed as it is read (referencePaths.read): into a list only by length or an
// index.
test('a with alias that steps into a list of objects is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(
    procedureActions.actionById(config.procedures.fix, 'pr'),
    ['with', 'files'],
    'inputs.findings.file',
  );
  const { errors } = exampleSource.check(config, exampleSource.schemas(), exampleSource.templates());
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.fix.actions[4]', code: 'reference-into-list', flow: 'default', vertex: 'implementer-fix' },
    { at: 'procedures.fix.actions[4]', code: 'reference-into-list', flow: 'default', vertex: 'senior-dev' },
  ]);
});

test('an input source that steps into a list of objects is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'].inputs, ['testFiles'], {
    from: 'reviewer.review.response.findings.file',
  });
  const { errors } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), [
    {
      at: `${VERTICES}.implementer-fix.inputs.testFiles`,
      code: 'reference-into-list',
    },
  ]);
});

// The review schema with an object and a list of objects inside each finding.
function nestedFindings() {
  const files = exampleSource.schemas();
  const findings = ['properties', 'findings', 'items'];
  exampleSource.putAt(files['review.schema.json'], [...findings, 'properties', 'detail'], {
    type: 'object',
    properties: { severity: { type: 'string', enum: ['major', 'minor'] } },
    required: ['severity'],
    additionalProperties: false,
  });
  exampleSource.putAt(files['review.schema.json'], [...findings, 'properties', 'details'], {
    type: 'array',
    items: {
      type: 'object',
      properties: { file: { type: 'string' } },
      required: ['file'],
      additionalProperties: false,
    },
  });
  files['review.schema.json'].properties!.findings.items!.required!.push('detail', 'details');
  return files;
}

test('a response condition list that steps into a list of objects is an error', () => {
  const config = exampleSource.config();
  const { review } = config.procedures;
  exampleSource.putAt(
    review,
    ['actions'],
    review.actions.map((action) =>
      action.id === 'review-pass'
        ? { id: 'review-pass', do: 'check', kind: 'response', none: 'findings.detail', where: { severity: 'major' } }
        : action,
    ),
  );
  const { errors } = exampleSource.check(config, nestedFindings());
  assert.deepEqual(exampleSource.firedRules(errors), [
    {
      at: 'procedures.review.actions[1]',
      code: 'reference-into-list',
    },
  ]);
});

test('a where field or repeat field is one field of each item, not a path', () => {
  const config = exampleSource.config();
  const { review } = config.procedures;
  exampleSource.putAt(
    review,
    ['actions'],
    review.actions.map((action) =>
      action.id === 'review-pass'
        ? { id: 'review-pass', do: 'check', kind: 'response', none: 'findings', where: { 'detail.severity': 'major' } }
        : action,
    ),
  );
  procedureActions.actionById(config.procedures.review, 'repeat').fields = ['file', 'detail.severity'];
  const { errors } = exampleSource.check(config, nestedFindings());
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'procedures.review.actions[1]', code: 'unknown-item-field' },
    { at: 'procedures.review.actions[2]', code: 'unknown-item-field' },
  ]);
});

test('a pick that steps into a list inside each item is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'].inputs, ['details'], {
    from: 'reviewer.review.response.findings',
    pick: 'details.file',
  });
  const { errors } = exampleSource.check(config, nestedFindings());
  assert.deepEqual(exampleSource.firedRules(errors), [
    {
      at: `${VERTICES}.implementer-fix.inputs.details`,
      code: 'reference-into-list',
    },
  ]);
});

test("an input may read a repeat Check's Findings Hash", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices['implementer-fix'].inputs, ['findingsHash'], {
    from: 'reviewer.repeat.findingsHash',
    optional: true,
  });
  assert.deepEqual(exampleSource.check(config).errors, []);
});

// gg widens a budgeted Agent's schema with the hand-off note and token itself, so no Procedure may declare either
// (#430, Q3 A).
test('a Procedure that declares the hand-off note or the handed-off token itself is an error', () => {
  const noted = exampleSource.schemas();
  exampleSource.putAt(noted['review.schema.json'], ['properties', 'handoff'], { type: 'string' });
  noted['review.schema.json']!.required!.push('handoff');
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(exampleSource.config(), noted).errors), [
    { at: 'procedures.review.actions[0]', code: 'reserved-handoff-name' },
  ]);
  const tokened = exampleSource.schemas();
  const config = exampleSource.config();
  exampleSource.putAt(tokened['red.schema.json'], ['properties', 'claim', 'enum'], ['ok', 'blocked', 'handed-off']);
  exampleSource.putAt(config.procedures['tests-fail'].claimTokens, ['handed-off'], { requires: ['red-check'] });
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config, tokened).errors), [
    { at: 'procedures.tests-fail.claimTokens', code: 'reserved-handoff-name' },
  ]);
});

test('a Vertex whose Agent has a contextBudget may route harness-handoff', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['contextBudget'], 150000);
  exampleSource.putAt(config.flows.default.ticket.vertices.green.route, ['harness-handoff'], { end: 'needs-replan' });
  const { errors, flows } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), []);
  assert.ok(flows.default.ticket.vertices.green.outcomes.includes('harness-handoff'));
});
