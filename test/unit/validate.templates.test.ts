import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as exampleSource from '../support/example-source.ts';
import * as procedureActions from '../support/procedure-actions.ts';

// A case about a rule asserts which one fired and where: a Problem's `code` and `at` (lib/validate/report.ts).
/* eslint-disable id-denylist -- a Problem's key is at */

// #116 (Y20, L2): every name a template reads resolves in the scope of each Vertex that uses it.
test('a template that names an undeclared input is an error at its Action', () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({
      'green.md': 'tests: {{#inputs.testFiles}}{{.}}{{/inputs.testFiles}}\n{{inputs.nope}}\n',
    }),
  );
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.implement.actions[0]', code: 'undefined-reference', flow: 'default', vertex: 'green' },
    { at: 'procedures.implement.actions[0]', code: 'undefined-reference', flow: 'default', vertex: 'senior-green' },
  ]);
});

test('a template may name gg context, own outputs, inputs and with aliases', () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({
      'green.md':
        '{{ticket.title}} {{baseBranch}} {{#commands}}{{name}}: {{command}}{{/commands}} ' +
        '{{#history}}{{text}}{{/history}} {{diff}}\n' +
        '{{#inputs.testFiles}}{{.}}{{/inputs.testFiles}} {{inputs.red.output}} ' +
        '{{#inputs.findings}}{{file}} {{severity}}{{/inputs.findings}}\n' +
        '{{green.response.summary}} {{test.evidence.output}} {{claim}} {{pass}} {{check.test}} ' +
        '{{#inputs.findings.length}}n{{/inputs.findings.length}}\n',
      'pr-body.md':
        '{{report.summary}} {{#report.definitionOfDone}}{{item}} {{#met}}y{{/met}}{{/report.definitionOfDone}} ' +
        '{{red.output}} {{redReport.summary}} {{ticket.number}} ' +
        '{{#provenance}}{{vertex}}{{/provenance}} {{marker}}\n',
      'review-comment.md':
        '{{review.response.summary}} {{#review.response.findings}}{{issue}}{{/review.response.findings}} ' +
        '{{agent.model}} {{marker}}\n',
      'blocked.md': '{{response.summary}} {{outcome}} {{end}} {{reason}} {{marker}}\n',
      'command-recovery.md': '{{id}} {{kind}} {{command}} {{output}} {{#failure.passed}}p{{/failure.passed}}\n',
      'recover.md': '{{#sections}}{{.}}{{/sections}} {{ticket.branch}}\n',
    }),
  );
  assert.deepEqual(errors, []);
});

test('a template path that steps into a list of objects is an error, as rendering reads none', () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({
      'fix.md':
        '{{#inputs.findings}}{{file}}{{/inputs.findings}} {{inputs.findings.length}} {{inputs.findings.file}}\n',
    }),
  );
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.fix.actions[0]', code: 'reference-into-list', flow: 'default', vertex: 'implementer-fix' },
    { at: 'procedures.fix.actions[0]', code: 'reference-into-list', flow: 'default', vertex: 'senior-dev' },
  ]);
});

test('a comment of a Procedure with no agent Action may not name the Agent', () => {
  const config = exampleSource.config();
  const { actions } = config.procedures['base-check'];
  exampleSource.putAt(actions, [String(actions.length)], {
    id: 'note',
    do: 'comment',
    target: 'ticket',
    body: 'note.md',
  });
  const { errors } = exampleSource.check(
    config,
    exampleSource.schemas(),
    exampleSource.templates({ 'note.md': '{{agent.model}} {{marker}}\n' }),
  );
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.base-check.actions[2]', code: 'undefined-reference', flow: 'default', vertex: 'baseline' },
  ]);
});

test('a template that cannot be read is an error at each Vertex rendering it', () => {
  const templates = exampleSource.templates();
  delete templates['review.md'];
  const { errors } = exampleSource.check(exampleSource.config(), exampleSource.schemas(), templates);
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.review.actions[0]', code: 'template-unreadable', flow: 'default', vertex: 'reviewer' },
  ]);
  assert.deepEqual(errors[0].params, {
    template: 'review.md',
    reason: 'no such file',
    flow: 'default',
    vertex: 'reviewer',
  });
});

test('a Brief reads the base branch as baseBranch', () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({ 'green.md': '{{baseBranch}} {{base}}\n' }),
  );
  assert.deepEqual(
    errors.map((problem) => problem.params),
    ['green', 'senior-green'].map((vertex) => ({
      path: 'base',
      missing: 'base',
      template: 'green.md',
      flow: 'default',
      vertex,
    })),
  );
});

test("a comment reads its Agent's Persona hash as agent.personaHash", () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({ 'review-comment.md': '{{agent.personaHash}} {{agent.hash}} {{marker}}\n' }),
  );
  assert.deepEqual(
    errors.map((problem) => problem.params),
    [{ path: 'agent.hash', missing: 'agent.hash', template: 'review-comment.md', flow: 'default', vertex: 'reviewer' }],
  );
});

// An agent Action's `since` names the commit its Brief's diffSince starts from (#785).
test('since that names nothing its Vertex reads is an error at its Action', () => {
  const config = exampleSource.config();
  exampleSource.putAt(procedureActions.actionById(config.procedures.review, 'review'), ['since'], 'inputs.lastRead');
  assert.deepEqual(exampleSource.firedAtVertices(exampleSource.check(config).errors), [
    { at: 'procedures.review.actions[0]', code: 'undefined-reference', flow: 'default', vertex: 'reviewer' },
  ]);
});

test('since that reads anything but a string is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(procedureActions.actionById(config.procedures.review, 'review'), ['since'], 'response.findings');
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: 'procedures.review.actions[0]', code: 'not-a-string' },
  ]);
});

test('a Brief may not name diffSince when its Action declares no since, as it would always be empty', () => {
  const { errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.templates({ 'review.md': '{{diff}} {{diffSince}}\n' }),
  );
  assert.deepEqual(exampleSource.firedAtVertices(errors), [
    { at: 'procedures.review.actions[0]', code: 'undefined-reference', flow: 'default', vertex: 'reviewer' },
  ]);
});

test("a Check's since gives its Vertex's Brief no diffSince", () => {
  const config = exampleSource.config();
  const { actions } = config.procedures.review;
  exampleSource.putAt(actions, [String(actions.length)], {
    id: 'size',
    do: 'check',
    kind: 'change-class',
    since: 'response.summary',
    classes: [{ name: 'docs', paths: ['docs/**'] }],
    otherwise: 'docs',
  });
  const { errors } = exampleSource.check(
    config,
    exampleSource.schemas(),
    exampleSource.templates({ 'review.md': '{{diffSince}}\n' }),
  );
  assert.ok(
    exampleSource
      .firedAtVertices(errors)
      .some(({ at, code }) => at === 'procedures.review.actions[0]' && code === 'undefined-reference'),
    JSON.stringify(errors),
  );
});

test("a recovery Brief may name diffSince when its Procedure's Agent declares since", () => {
  const config = exampleSource.config();
  const { review } = config.procedures;
  exampleSource.putAt(procedureActions.actionById(review, 'review'), ['since'], 'response.summary');
  exampleSource.putAt(review, ['recover'], { max: 1, brief: 'review-again.md' });
  const { errors } = exampleSource.check(
    config,
    exampleSource.schemas(),
    exampleSource.templates({ 'review-again.md': '{{diffSince}}\n' }),
  );
  assert.deepEqual(errors, []);
});
