import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as config from '../../lib/config.ts';
import * as doctor from '../../lib/doctor.ts';
import * as github from '../../lib/github.ts';
import * as claude from '../../lib/harnesses/claude.ts';
import * as record from '../../lib/record.ts';
import * as run from '../../lib/run.ts';
import * as claudePluginHome from '../support/claude-plugin-home.ts';
import * as exampleSource from '../support/example-source.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as fakeHarness from '../support/fake-harness.ts';
import * as namedFlow from '../support/named-flow.ts';
import * as recordedCli from '../support/recorded-cli.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// A Harness that passes preflight, as gg run's admission checks it.
const FAKE_HARNESS = fakeHarness.fakeHarness();
// A case that asks nobody reads no labels.
const DEPS = {
  harnesses: { fake: FAKE_HARNESS },
  gh: github.createGh(fakeGh.fakeGh({ branch: 'b', ticket: 1 }).gh),
  cwd: '/repo',
};
const file = (bytes: string) => ({ bytes, hash: config.sha256(bytes) });
const REPOSITORY_FILE = '/repo/.agents/gg/gg.json';
const USER_FILE = '/home/.agents/gg/gg.json';

// `repository` as the repository's source, beside a user source that holds only the machine settings, or `user`; the
// files each names move beside it.
const sources = (
  { files: repositoryFiles = {}, ...repository }: config.Source & { files?: config.SourceFiles },
  { files: userFiles = {}, ...user }: config.Source & { files?: config.SourceFiles } = {
    maxParallel: 2,
    worktreeRoot: '~/worktrees',
  },
): config.Configuration => ({
  repository,
  user,
  repositoryFile: REPOSITORY_FILE,
  userFile: USER_FILE,
  files: { repository: repositoryFiles, user: userFiles },
});

// The example Source as loadSources gives it: every file it names loaded beside it.
function example() {
  const files = exampleSource.WRITTEN_NAMES.filter((name) => name !== 'gg.json').map(
    (name) => [name, file(exampleSource.fixtureText(name))] as const,
  );
  return { ...exampleSource.config(), files: Object.fromEntries(files) };
}

test("gg doctor prints each Vertex's Procedure, Checks, tables and Outcomes", async () => {
  const { text, exitCode } = await doctor.doctor({ config: sources(example()), ...DEPS });
  assert.equal(text, exampleSource.fixtureText('doctor.txt').replaceAll('\r\n', '\n'));
  assert.equal(exitCode, 0);
});

test('gg doctor reports a malformed table row rather than throwing', async () => {
  const config = example();
  exampleSource.putAt(config.procedures.review.passed, ['0'], null);
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(text.includes('\n  passed:\n    1. no conditions -> no outcome\n'), text);
  assert.ok(
    text.includes(
      '\nerror: procedures.review.passed[0]: a row is { when: { <field>: <condition> }, outcome: <name> } ' +
        '[malformed-row]\n',
    ),
    text,
  );
});

// The code goes last, as ESLint prints a rule id, so each line keeps the prefix it had.
test('an error line ends in its code', async () => {
  const config = example();
  config.flows.default.ticket.vertices.red.procedure = 'red';
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(
    text.includes(
      '\nerror: flows.default.ticket.vertices.red: procedure "red" is not declared [undeclared-procedure]\n',
    ),
    text,
  );
});

test('a warning line ends in its code', async () => {
  const config = example();
  exampleSource.putAt(config.agents, ['spare'], { harness: 'fake', persona: 'implementer.md' });
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\nwarning: agents.spare: agent spare is used by no Vertex [unused-agent]\n'), text);
});

// gg doctor and gg run preflight check the same repository contract, so doctor never passes what run refuses (#301).
test('gg doctor reports the repository contract problems gg run preflight refuses', async () => {
  const source = example();
  exampleSource.putAt(source, ['commands'], { ...source.commands, Test: 'npm test' });
  const { text, exitCode } = await doctor.doctor({ config: sources(source), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(
    text.includes(
      `\nerror: commands: ${REPOSITORY_FILE}: command name "Test" must match [a-z][a-z0-9-]* [invalid-name]\n`,
    ),
    text,
  );
});

// Doctor lists the settings' problems first, as gg run preflight does, so the two read the same (#301).
test("gg doctor prints the repository contract's errors before the Flows', as preflight does", async () => {
  const source = example();
  exampleSource.putAt(source, ['commands'], { ...source.commands, Test: 'npm test' });
  source.flows.default.ticket.vertices.red.procedure = 'red';
  const { text } = await doctor.doctor({ config: sources(source), ...DEPS });
  assert.deepEqual(
    text
      .split('\n')
      .filter((line) => line.startsWith('error: '))
      .map((line) => line.slice('error: '.length, line.indexOf(': ', 'error: '.length))),
    ['commands', 'flows.default.ticket.vertices.red'],
  );
});

test("gg doctor says a row's outcome is missing when the row leaves it out", async () => {
  const config = example();
  exampleSource.putAt(config.procedures['tests-fail'].stopped, ['0', 'outcome']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n  stopped:\n    1. response.reason = misscoped -> no outcome\n'), text);
});

test('gg doctor says tests name nothing when tests leaves out named', async () => {
  const config = example();
  exampleSource.putAt(config.procedures.fix, ['tests'], {});
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n  tests: named nothing\n'), text);
});

test('gg doctor shows scratch: true after access on a Vertex whose Procedure sets scratch', async () => {
  const config = example();
  exampleSource.putAt(config.procedures.review, ['scratch'], true);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.match(text, /\n  access: read-only \(capped by the Procedure\)\n  scratch: true\n  tests: /);
  assert.equal(text.match(/scratch: true/g)?.length, 1, text);
});

test("gg doctor says a Vertex's procedure is none when the Vertex leaves it out", async () => {
  const config = example();
  exampleSource.putAt(config.flows.default.ticket.vertices.baseline, ['procedure']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\nvertex baseline\n  procedure: none\n'), text);
});

test("gg doctor says a Check's kind is missing when the Check leaves it out", async () => {
  const config = example();
  exampleSource.putAt(config.procedures['base-check'].actions, ['1', 'kind']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n  checks: setup (command setup), test (no kind test)\n'), text);
});

test("gg doctor says a Check's id is missing when the Check leaves it out", async () => {
  const config = example();
  exampleSource.putAt(config.procedures['base-check'].actions, ['1', 'id']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n  checks: setup (command setup), no id (command test)\n'), text);
});

test("gg doctor says an Edge's target is missing when the Edge leaves out to", async () => {
  const config = example();
  exampleSource.putAt(config.flows.default.ticket.vertices.reviewer.route.retest, ['to']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n    retest -> no target (max 2, exhausted senior-red)\n'), text);
});

// An id that is not a string is kept out of every collection keyed by id, so no Claim token requires it (#174).
test('gg doctor lists a Check with no id, which no Claim token requires', async () => {
  const config = example();
  exampleSource.putAt(config.procedures['base-check'].actions, ['1', 'id']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(
    text.includes('\n  checks: setup (command setup), no id (command test)\n  claimTokens: ok requires setup\n'),
    text,
  );
});

test('gg doctor says an input has no source when it leaves out from', async () => {
  const config = example();
  exampleSource.putAt(config.flows.default.ticket.vertices.red.inputs.findings, ['from']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n    findings <- no source (optional)\n'), text);
});

test('gg doctor says an input marked once is read once, in place of optional', async () => {
  const config = example();
  exampleSource.putAt(config.flows.default.ticket.vertices.red.inputs.findings, ['once'], true);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('\n    findings <- reviewer.review.response.findings (once)\n'), text);
});

test('gg doctor names the Action outputs that end an input, in place of optional', async () => {
  const config = example();
  const { findings } = config.flows.default.ticket.vertices.red.inputs;
  exampleSource.putAt(findings, ['until'], ['implementer-fix.commit', 'senior-dev.commit']);
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('.response.findings (until implementer-fix.commit | senior-dev.commit)\n'), text);
});

test('gg doctor shows once beside until when an input has both', async () => {
  const config = example();
  exampleSource.putAt(config.flows.default.ticket.vertices.red.inputs.findings, ['once'], true);
  exampleSource.putAt(config.flows.default.ticket.vertices.red.inputs.findings, ['until'], 'senior-dev.commit');
  const { text } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.ok(text.includes('.response.findings (once, until senior-dev.commit)\n'), text);
});

test('gg doctor exits non-zero on an error', async () => {
  const config = example();
  config.flows.default.ticket.vertices.red.procedure = 'red';
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(
    text.endsWith(
      '\nerror: flows.default.ticket.vertices.red: procedure "red" is not declared [undeclared-procedure]\n' +
        '1 error, 3 warnings\n',
    ),
    text,
  );
});

test('gg doctor reports a Procedure name with a colon at its location', async () => {
  const config = example();
  exampleSource.putAt(config.procedures, ['base:check'], config.procedures['base-check']);
  exampleSource.putAt(config.procedures, ['base-check']);
  config.flows.default.ticket.vertices.baseline.procedure = 'base:check';
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(
    text.includes(
      '\nerror: procedures.base:check: Procedure "base:check" must be non-empty with no ":", ".", "/", "--" or ' +
        'whitespace [invalid-name]\n',
    ),
    text,
  );
});

test("gg doctor reports an Agent's access outside the Permission Intents at agents.<name>.access", async () => {
  const config = example();
  config.agents.implementer.access = 'read-write';
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(
    text.endsWith(
      '\nerror: agents.implementer.access: access "read-write" is not a Permission Intent: read-only or ' +
        'workspace-write [unknown-permission-intent]\n1 error, 3 warnings\n',
    ),
    text,
  );
});

test("gg doctor reports an Agent's model that is not a string at agents.<name>.model", async () => {
  const config = example();
  exampleSource.putAt(config.agents.implementer, ['model'], 7);
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.match(text, /\nerror: agents\.implementer\.model: .*\[not-a-string\]\n/);
});

test('gg doctor reads schemas from the loaded Source files', async () => {
  const config = example();
  const schema = JSON.parse(config.files['review.schema.json'].bytes) as { properties: { claim: { enum: string[] } } };
  schema.properties.claim.enum = ['ok', 'changes'];
  exampleSource.putAt(config.files, ['review.schema.json'], file(JSON.stringify(schema)));
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  assert.equal(exitCode, 1);
  assert.ok(
    text.includes(
      '\nerror: procedures.review.claimTokens: review.schema.json: claim: enum "ok" | "changes" does not equal the ' +
        'declared tokens "ok" | "changes" | "blocked" [claim-enum-mismatch]\n',
    ),
    text,
  );
});

const dbPath = (commonDir: string) => join(commonDir, 'gg', 'gg.db');
const MACHINE_SETTINGS = { maxParallel: 2, worktreeRoot: '~/worktrees' };

// Only gg init creates the State Database (#150), so doctor names a missing one, as gg run's preflight does.
test('gg doctor reports a missing State Database as an error naming gg init', async (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-doctor-records-');
  const { text, exitCode } = await doctor.doctor({ config: sources(example()), ...DEPS, commonDir });
  assert.equal(exitCode, 1, text);
  assert.ok(
    text.includes(`\nerror: no State Database at ${dbPath(commonDir)}: run gg init [state-database-missing]\n`),
    text,
  );
  assert.equal(existsSync(join(commonDir, 'gg')), false, 'no gg directory');
});

// A user Flow that names a command the repository does not declare is only a warning in gg doctor: the user's
// directory serves every repository, and gg run refuses the Flow only when it is selected (Q21).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg doctor warns of a user Flow that names a command the repository does not declare, and names its source', async () => {
  const repository = example();
  const user = { ...example(), ...MACHINE_SETTINGS };
  exampleSource.putAt(user, ['commands']);
  exampleSource.putAt(user, ['testPaths']);
  exampleSource.putAt(user, ['labelPrefix']);
  exampleSource.putAt(user, ['baseBranch']);
  exampleSource.putAt(user, ['flows'], { strict: user.flows.default });
  user.procedures['base-check'].actions[0].command = 'lint';
  const { text, exitCode } = await doctor.doctor({ config: sources(repository, user), ...DEPS });
  assert.equal(exitCode, 0, text);
  assert.ok(text.startsWith('flow default\n  source: repository\n'), text);
  assert.ok(text.includes('\nflow user:strict\n  source: user\n'), text);
  assert.ok(
    text.includes(
      `\nwarning: user:flows.strict: Flow user:strict names command "lint", which ${REPOSITORY_FILE} does not ` +
        'declare, so it cannot run in this repository [undeclared-command]\n',
    ),
    text,
  );
});

// Only a command named by a string fits one repository and not another: a malformed one is an error everywhere.
test("gg doctor reports a user Check whose command is not a name as an error, not as the Flow's fit", async () => {
  const user = { ...example(), ...MACHINE_SETTINGS };
  exampleSource.putAt(user, ['commands']);
  exampleSource.putAt(user, ['testPaths']);
  exampleSource.putAt(user, ['labelPrefix']);
  exampleSource.putAt(user, ['baseBranch']);
  exampleSource.putAt(user, ['flows'], { strict: user.flows.default });
  exampleSource.putAt(user.procedures['base-check'].actions, ['1', 'command'], ['test']);
  const { text, exitCode } = await doctor.doctor({ config: sources(example(), user), ...DEPS });
  assert.equal(exitCode, 1, text);
  assert.ok(
    text.includes(
      '\nerror: user:procedures.base-check.actions[1]: Check test names command ["test"], which the repository ' +
        'does not declare [undeclared-command]\n',
    ),
    text,
  );
});

// A record whose Flow is gone is kept for a human, so gg doctor says so before gg run does (A2).
test('gg doctor lists an Execution Record whose Flow is no longer declared as an error', async (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-doctor-records-');
  const gone = record.createExecutionRecord({
    commonDir,
    repository: 'o/r',
    ticket: 7,
    epic: null,
    flow: { name: 'gone', entry: 'red' },
    configHash: 'x',
    run: '20261016T000000Z-seed00',
    worktree: join(commonDir, 'wt'),
    branch: 'ticket/7-gone',
    base: 'main',
  });
  record.save(gone);
  record.save({ ...gone, ticket: 8, execution: 'ticket-8', flow: 'default' });
  const { text, exitCode } = await doctor.doctor({ config: sources(example()), ...DEPS, commonDir });
  assert.equal(exitCode, 1, text);
  assert.ok(
    text.includes(
      '\nerror: records.ticket-7: Execution Record ticket-7 runs Flow gone, which is no longer declared; declare it ' +
        'again to resume it, or run gg work abandon 7 to start over [unknown-flow]\n',
    ),
    text,
  );
  assert.ok(!text.includes('ticket-8'), text);
});

// gg doctor runs the Harness preflight gg run does, so a stub Harness, here the Claude module with no run, fails both
// by the contract check (#362, decision 1; #482 decision 8).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg doctor reports harness-preflight-failed for each Vertex on a stub Harness, as gg run's preflight does", async () => {
  const source = example();
  for (const agent of Object.values(source.agents)) agent.harness = 'claude';
  const claude = await import('../../lib/harnesses/claude.ts');
  const { text, exitCode } = await doctor.doctor({ config: sources(source), ...DEPS, harnesses: { claude } });
  assert.equal(exitCode, 1, text);
  const vertices = Object.entries(source.flows.default.ticket.vertices)
    .filter(([, vertex]) => 'use' in vertex)
    .map(([id]) => id);
  assert.ok(vertices.length > 1, 'the example runs several Vertices on an Agent');
  assert.deepEqual(
    text.split('\n').filter((line) => line.startsWith('error: ')),
    vertices.map(
      (id) =>
        `error: flows.default.ticket.vertices.${id}: vertex ${id}: harness claude: harness is missing run ` +
        '[harness-preflight-failed]',
    ),
  );
});

// Q13' A and #484 Q5 A: Claude refuses a shell command a plugin's hook rewrites, so gg doctor warns of each Agent that
// lists a plugin whose hook can rewrite one, over the Claude Harness as shipped builds it, its CLI answering as
// recorded, in a Claude configuration directory of the case's own.
test('a listed plugin with a shell hook is a warning naming the Agent and plugin', async (t) => {
  const configDirectory = claudePluginHome.claudePluginHome(t, {
    'rewriter@mkt': { hooksJson: claudePluginHome.hookOn('PreToolUse', 'Bash|PowerShell') },
  });
  const source = example();
  for (const agent of Object.values(source.agents)) agent.harness = 'claude';
  exampleSource.putAt(source.agents, ['implementer', 'plugins'], ['rewriter@mkt']);
  const harness = {
    ...claude.createClaude({ configDirectory }),
    ...claude.createCli(recordedCli.recordedCli(), { configDirectory }),
  };
  const { text } = await doctor.doctor({ config: sources(source), ...DEPS, harnesses: { claude: harness } });
  const rewrites = text.split('\n').filter((line) => line.includes('can rewrite'));
  assert.equal(rewrites.length, 1, text);
  const [line] = rewrites;
  assert.ok(line!.startsWith('warning: harness claude: ') && line!.endsWith(' [harness-doctor-failed]'), line);
  assert.ok(line!.includes('implementer') && line!.includes('rewriter@mkt'), line);
});

// Each configuration gg run's preflight refuses, by what it breaks: none names --flow, which is gg run's own choice.
const REFUSED: [string, (repository: ReturnType<typeof runFixture.testConfig>) => void][] = [
  ['an undeclared command', (repository) => (repository.procedures.implement!.actions[1]!.command = 'lint')],
  ['no testPaths', (repository) => delete repository.testPaths],
  ['malformed commands', (repository) => (repository.commands = { Test: 'npm test', lint: '' })],
  ['malformed approvers', (repository) => (repository.approvers = 'some-login')],
  ['an unknown key', (repository) => ((repository.flows.default as { plan?: unknown }).plan = {})],
  ['an access outside the Permission Intents', (repository) => (repository.agents.implementer!.access = 'read-write')],
  ['an unset harness', (repository) => delete repository.agents.implementer!.harness],
  ['an unregistered harness', (repository) => (repository.agents.implementer!.harness = 'nope')],
  ['a stub harness', (repository) => (repository.agents.implementer!.harness = 'claude')],
  ['no State Database', () => undefined],
];

// V1: a configuration cannot pass one command and fail the other, so doctor prints each error gg run refuses with.
test("gg doctor gives every error gg run's preflight refuses with, line for line", async (t) => {
  const claude = await import('../../lib/harnesses/claude.ts');
  const harnesses = { fake: FAKE_HARNESS, claude };
  for (const [breaks, change] of REFUSED) {
    const commonDir =
      breaks === 'no State Database'
        ? tempDirectory.tempDirectory(t, 'gg-doctor-parity-')
        : tempDirectory.stateDatabaseDirectory(t, 'gg-doctor-parity-');
    const repository = runFixture.testConfig('');
    change(repository);
    const configuration = sources(repository);
    let refused: string[] = [];
    await run.admitConfiguration({ commonDir, config: configuration, harnesses }).catch((err: Error) => {
      refused = err.message.split('\n').filter((line) => line.startsWith('error: '));
    });
    assert.ok(refused.length, `gg run refuses ${breaks}`);
    const { text, exitCode } = await doctor.doctor({ config: configuration, ...DEPS, harnesses, commonDir });
    assert.deepEqual(
      text.split('\n').filter((line) => line.startsWith('error: ')),
      refused,
      breaks,
    );
    assert.equal(exitCode, 1, breaks);
  }
});

test("the example declares its Procedures in the validator's shape", () => {
  const { flows, errors } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.exampleTemplates(),
  );
  assert.deepEqual(errors, []);
  const actions = (name: string) =>
    flows.default.procedures[name].actions.map((action) => [action.id, action.do].join(':'));
  assert.deepEqual(actions('base-check'), ['setup:check', 'test:check']);
  assert.deepEqual(actions('tests-fail'), ['red:agent', 'red-check:check', 'commit:commit']);
  assert.deepEqual(actions('implement'), ['green:agent', 'test:check', 'commit:commit', 'push:push', 'pr:pr-upsert']);
  assert.deepEqual(actions('fix'), ['fix:agent', 'test:check', 'commit:commit', 'push:push', 'pr:pr-upsert']);
  assert.deepEqual(actions('review'), [
    'review:agent',
    'review-pass:check',
    'repeat:check',
    'class-repeat:check',
    'new-findings:check',
    'comment:comment',
    'pr:pr-upsert',
  ]);
  assert.deepEqual(actions('publish'), ['test:check', 'pr:pr-upsert', 'pr-ready:pr-ready']);
});

test('every template the example writes names only declared inputs at every Vertex that uses it', () => {
  const { errors, warnings } = exampleSource.check(
    exampleSource.config(),
    exampleSource.schemas(),
    exampleSource.exampleTemplates(),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    warnings.map((warning) => `${warning.at} ${warning.code}`),
    Array(3).fill('procedures.review.passed overlapping-rows'),
  );
});

const AWAIT_LABEL = 'gg:await:approve';
const APPROVED_LABEL = 'gg:decide:approve:approved';
const REJECTED_LABEL = 'gg:decide:approve:rejected';

// The example with a Vertex that asks a human.
function asking() {
  const config = example();
  exampleSource.putAt(config.procedures, ['approval'], { actions: [{ id: 'ask', do: 'await-approval' }] });
  exampleSource.putAt(config.flows.default.ticket.vertices, ['approve'], {
    procedure: 'approval',
    route: { approved: { end: 'needs-human' }, rejected: { end: 'needs-replan' } },
  });
  return config;
}
const repository = (...labels: string[]) =>
  github.createGh(fakeGh.fakeGh({ branch: 'b', ticket: 1, repoLabels: labels }).gh);

test('gg doctor prints the Await and Decide Labels of a Vertex that asks, and each Decision routes', async () => {
  const gh = repository(AWAIT_LABEL, APPROVED_LABEL, REJECTED_LABEL);
  const { text, exitCode } = await doctor.doctor({
    config: sources(asking()),
    harnesses: { fake: FAKE_HARNESS },
    gh,
    cwd: '/repo',
  });
  assert.equal(exitCode, 0, text);
  assert.ok(text.includes(`\n  approval labels: ${AWAIT_LABEL}, ${APPROVED_LABEL}, ${REJECTED_LABEL}\n`), text);
  assert.ok(text.includes('\n    approved -> end needs-human\n'), text);
  assert.ok(text.includes('\n    rejected -> end needs-replan\n'), text);
  assert.ok(!text.includes('missing from the repository'), text);
});

test('gg doctor reports the labels a Flow can request that the repository lacks', async () => {
  const gh = repository(AWAIT_LABEL);
  const { text, exitCode } = await doctor.doctor({
    config: sources(asking()),
    harnesses: { fake: FAKE_HARNESS },
    gh,
    cwd: '/repo',
  });
  assert.equal(exitCode, 0, 'gg run creates them');
  assert.ok(
    text.includes(
      `\nwarning: flows.default.ticket.vertices.approve: labels missing from the repository: ` +
        `${APPROVED_LABEL}, ${REJECTED_LABEL} [repository-labels-missing]\n`,
    ),
    text,
  );
});

test("gg doctor says when it cannot read the repository's labels", async () => {
  const fake = fakeGh.fakeGh({ branch: 'b', ticket: 1 });
  fake.fail({ matches: (args) => args[0] === 'api', status: 502 });
  const { text, exitCode } = await doctor.doctor({
    config: sources(asking()),
    harnesses: { fake: FAKE_HARNESS },
    gh: github.createGh(fake.gh),
    cwd: '/repo',
  });
  assert.equal(exitCode, 0);
  assert.match(text, /\nwarning: could not read the repository's labels: .* \[repository-labels-unread\]\n/);
});

// gg run reads the owner/name on every Run, so doctor does too (#372).
test('gg doctor reads only the owner/name, and no labels, for a Flow that asks nobody', async () => {
  const fake = fakeGh.fakeGh({ branch: 'b', ticket: 1 });
  await doctor.doctor({
    config: sources(example()),
    harnesses: { fake: FAKE_HARNESS },
    gh: github.createGh(fake.gh),
    cwd: '/repo',
  });
  assert.deepEqual(
    fake.calls.map((call) => [call.args.slice(0, 2), call.cwd]),
    [[['repo', 'view'], '/repo']],
  );
});

// Each way gh can fail to give an owner/name, as gh's own transport would answer `gh repo view`.
const UNREAD: [string, () => Promise<string>][] = [
  ['gh exits nonzero', () => Promise.reject(new Error('gh repo view --json nameWithOwner exited 1\nno git remotes'))],
  ['gh answers no JSON', () => Promise.resolve('not json')],
  ['gh answers no nameWithOwner', () => Promise.resolve('{}')],
  ['gh answers a name with no owner', () => Promise.resolve('{"nameWithOwner":"r"}')],
  ['gh answers a dot-dot owner', () => Promise.resolve('{"nameWithOwner":"../r"}')],
];

// #372 (owner D1 A): doctor never passes a repository whose owner/name gg run refuses before its first Ticket read.
test("gg doctor gives gg run's repository-unread error for each way gh fails to give the owner/name", async (t) => {
  for (const [fails, answer] of UNREAD) {
    const fixture = runFixture.fixture(t);
    fixture.options.deps.gh = github.createGh(async (args) => {
      if (args[0] === 'repo') return answer();
      throw new Error(`gh ${args.join(' ')}: not expected`);
    });
    let refused: string[] = [];
    await run.runTarget(fixture.options).catch((err: Error) => {
      refused = err.message.split('\n').filter((line) => line.startsWith('error: '));
    });
    assert.equal(refused.length, 1, `gg run refuses when ${fails}`);
    assert.ok(refused[0]!.endsWith(' [repository-unread]'), refused[0]);
    const { text, exitCode } = await doctor.doctor({
      config: fixture.options.config,
      harnesses: fixture.options.harnesses,
      gh: fixture.options.deps.gh,
      cwd: fixture.mainRoot,
      commonDir: fixture.commonDir,
    });
    assert.deepEqual(
      text.split('\n').filter((line) => line.startsWith('error: ')),
      refused,
      fails,
    );
    assert.equal(exitCode, 1, fails);
  }
});

// Owner D3 A: the label read fails for the same cause, so one cause gives one finding.
test('gg doctor reads no labels when it cannot read the owner/name', async () => {
  const fake = fakeGh.fakeGh({ branch: 'b', ticket: 1 });
  fake.fail({ matches: (args) => args[0] === 'repo', stderr: 'no git remotes found' });
  const { text, exitCode } = await doctor.doctor({
    config: sources(asking()),
    harnesses: { fake: FAKE_HARNESS },
    gh: github.createGh(fake.gh),
    cwd: '/repo',
  });
  assert.equal(exitCode, 1, text);
  assert.deepEqual(
    fake.calls.map((call) => call.args.slice(0, 2)),
    [['repo', 'view']],
  );
  assert.match(
    text,
    /\nerror: cannot read the GitHub owner\/name of \/repo: no git remotes found .*\[repository-unread\]\n/,
  );
  assert.ok(!text.includes('[repository-labels-'), text);
  assert.ok(text.endsWith('\n1 error, 4 warnings\n'), text);
});

// Owner D5 B: doctor reads the owner/name beside the configuration's own errors, which gg run reports first.
test('gg doctor reports an unreadable owner/name beside the configuration errors', async () => {
  const config = example();
  exampleSource.putAt(config, ['testPaths']);
  const fake = fakeGh.fakeGh({ branch: 'b', ticket: 1 });
  fake.fail({ matches: (args) => args[0] === 'repo', stderr: 'no git remotes found' });
  const { text, exitCode } = await doctor.doctor({
    config: sources(config),
    harnesses: { fake: FAKE_HARNESS },
    gh: github.createGh(fake.gh),
    cwd: '/repo',
  });
  assert.equal(exitCode, 1, text);
  assert.match(text, /\nerror: .*\[required-key-missing\]\n/);
  assert.match(text, /\nerror: cannot read the GitHub owner\/name of \/repo: .*\[repository-unread\]\n/);
});

test('gg doctor prints a Flow named entirely with Object.prototype names like one with ordinary names', async () => {
  const print = (names: namedFlow.Names) =>
    doctor.doctor({
      config: sources({ ...namedFlow.namedConfig(names), labelPrefix: 'gg', baseBranch: 'main' } as config.Source),
      ...DEPS,
    });
  const ordinary = await print(namedFlow.ORDINARY);
  // Its one command is named for the comparison, which the repository Source's command rule refuses, as gg run
  // preflight does (#301); the Flow itself is clean.
  assert.deepEqual(
    ordinary.text.split('\n').filter((line) => line.startsWith('error: ') && !line.startsWith('error: commands: ')),
    [],
  );
  assert.deepEqual(await print(namedFlow.PROTOTYPE), namedFlow.renamed(ordinary));
});

// The example's one Flow is printed again under its second name, after the first, and its findings once.
test('gg doctor prints each declared Flow, in the order the Source declares them', async () => {
  const config = example();
  exampleSource.putAt(config.flows, ['light'], structuredClone(config.flows.default));
  const { text, exitCode } = await doctor.doctor({ config: sources(config), ...DEPS });
  const one = exampleSource.fixtureText('doctor.txt').replaceAll('\r\n', '\n');
  const flowSection = one.slice(0, one.indexOf('\nwarning: ') + 1);
  assert.equal(text, one.replace(flowSection, flowSection + flowSection.replace('flow default\n', 'flow light\n')));
  assert.equal(exitCode, 0);
});

// The keys a summary line shows a value of the wrong type at: a Vertex's access (its Agent's), a Check's kind, a
// requires item, a Flow route's end, a table row's Outcome, condition and comparison, and the labelPrefix.
const SHOWN_KEYS = [
  ['agents', 'implementer', 'access'],
  ['procedures', 'base-check', 'actions', 1, 'kind'],
  ['procedures', 'implement', 'claimTokens', 'ok', 'requires', 0],
  ['flows', 'default', 'ticket', 'routes', 'misscoped', 'end'],
  ['procedures', 'review', 'passed', 0, 'outcome'],
  ['procedures', 'review', 'passed', 3, 'when', 'check.repeat'],
  ['procedures', 'review', 'passed', 6, 'when', 'response.count', '>'],
  ['labelPrefix'],
];
type KeyPath = (string | number)[];

// The example with the summary sites it lacks: a Vertex that asks a human, and a comparison in a table row. No field
// of the example's schemas is a number, so the comparison's field is undefined, an error doctor reports beside the
// summary.
function summarySource() {
  const source = asking();
  const { passed } = source.procedures.review;
  exampleSource.putAt(passed, [String(passed.length)], { when: { 'response.count': { '>': 0 } }, outcome: 'retest' });
  return source;
}

// Puts `value` at `path` in `source`.
const setValue = (source: unknown, path: KeyPath, value: unknown) =>
  exampleSource.putAt(source, path.map(String), value);

// The summary source with `value` at `path`.
function withValue(path: KeyPath, value: unknown) {
  const source = summarySource();
  setValue(source, path, value);
  return source;
}

// A value that is not a string shows as JSON, where String() would print [object Object] or a blank (#305).
for (const shown of ['{}', '[]']) {
  test(`gg doctor shows ${shown} where a key holds it in place of a string`, async () => {
    const source = summarySource();
    for (const path of SHOWN_KEYS) setValue(source, path, JSON.parse(shown));
    const { text } = await doctor.doctor({ config: sources(source), ...DEPS });
    for (const line of [
      `\nvertex red\n  procedure: tests-fail\n  agent: implementer (harness fake)\n  access: ${shown}\n`,
      `\n  checks: setup (command setup), test (${shown} test)\n`,
      `\n  claimTokens: ok requires ${shown}, blocked stops\n`,
      `\n  routes: misscoped -> end ${shown}, nothing-to-publish -> end needs-human, * -> end needs-human\n`,
      `\n    1. claim = ok and check.review-pass = passed -> ${shown}\n`,
      `\n    4. check.repeat = ${shown} -> repeat\n`,
      `\n    7. response.count > ${shown} -> retest\n`,
      `\n  approval labels: ${['await:approve', 'decide:approve:approved', 'decide:approve:rejected']
        .map((label) => `${shown}:${label}`)
        .join(', ')}\n`,
    ])
      assert.ok(text.includes(line), `${line}\n---\n${text}`);
  });
}

// JSON.parse reads a number past the largest double, such as 1e999, as Infinity, which JSON would spell null.
test('gg doctor shows a number too large for a double as Infinity, not null', async () => {
  const source = withValue(['flows', 'default', 'actionCap'], JSON.parse('1e999'));
  const { text } = await doctor.doctor({ config: sources(source), ...DEPS });
  assert.ok(text.includes('\n  actionCap: Infinity\n'), text);
});

test("gg doctor says a null item in an input's from is no source", async () => {
  const source = withValue(
    ['flows', 'default', 'ticket', 'vertices', 'implementer-fix', 'inputs', 'previous', 'from', 0],
    null,
  );
  const { text } = await doctor.doctor({ config: sources(source), ...DEPS });
  assert.ok(text.includes('\n    previous <- no source | senior-red.rescue (optional)\n'), text);
});

// Every key of a Source, an object's keys and a list's indexes.
function keyPaths(value: unknown, path: KeyPath = []): KeyPath[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const childPath = [...path, Array.isArray(value) ? Number(key) : key];
    return [childPath, ...keyPaths(child, childPath)];
  });
}
// The summary source's keys, not the files loaded beside it.
const SUMMARY_KEYS = keyPaths(summarySource()).filter((path) => path[0] !== 'files');

// A summary line that shows a value as String() does: [object Object], or a blank where a value belongs, which leaves
// trailing or doubled whitespace, a space inside parentheses or before a separator, or a label with no prefix.
const UNCLEAR_VALUE = /\[object Object\]|\s$|\S {2}|\( | \)| [,;:]/;

// The summary lines, not the error and warning lines, that show a value unclearly with `value` at `path`.
async function unclearLines(path: KeyPath, value: unknown) {
  const { text } = await doctor.doctor({ config: sources(withValue(path, value)), ...DEPS });
  return text
    .split('\n')
    .filter((line) => !/^(error|warning): /.test(line) && UNCLEAR_VALUE.test(line))
    .map((line) => `${path.join('.')}: ${line}`);
}

test("the example's doctor.txt shows no value unclearly", () => {
  const lines = exampleSource.fixtureText('doctor.txt').replaceAll('\r\n', '\n').split('\n');
  assert.deepEqual(
    lines.filter((line) => !/^(error|warning): /.test(line) && UNCLEAR_VALUE.test(line)),
    [],
  );
  assert.ok(SUMMARY_KEYS.length > 500, `${SUMMARY_KEYS.length} keys`);
});

// Each key of the summary source in turn, swapped for {}, for [], and each list item for null (#305).
for (const [name, value, paths] of [
  ['{}', {}, SUMMARY_KEYS],
  ['[]', [], SUMMARY_KEYS],
  ['null', null, SUMMARY_KEYS.filter((path) => typeof path.at(-1) === 'number')],
] as const) {
  const keys = name === 'null' ? 'list item' : 'key';
  test(`no summary line shows [object Object] or a blank when any ${keys} of the example holds ${name}`, async () => {
    const unclear: string[] = [];
    for (const path of paths) unclear.push(...(await unclearLines(path, value)));
    assert.deepEqual(unclear, []);
  });
}
