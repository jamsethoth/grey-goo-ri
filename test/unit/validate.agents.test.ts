import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fallback from '../../lib/fallback.ts';
import * as claude from '../../lib/harnesses/claude.ts';
import * as contract from '../../lib/harnesses/contract.ts';
import * as outcome from '../../lib/outcome.ts';
import * as agentChecks from '../../lib/validate/agents.ts';
import type * as report from '../../lib/validate/report.ts';
import * as exampleSource from '../support/example-source.ts';

// The Agent keys the validator checks (#386). A case about a rule asserts which one fired and where.
/* eslint-disable id-denylist -- a Problem's key is at */

const VERTICES = 'flows.default.ticket.vertices';

// Every Agent key the interpreter reads is checked wherever an Agent key is written (#386), so a Run cannot fail on one
// at Visit entry: agentChecks.AGENT_FIELDS is model.Agent's declared keys, and each must be here.
const AGENT_KEY_ERRORS: Record<string, { under: boolean; code: string }> = {
  harness: { under: false, code: 'invalid-name' },
  persona: { under: true, code: 'file-not-named' },
  model: { under: true, code: 'not-a-string' },
  effort: { under: true, code: 'not-a-string' },
  network: { under: true, code: 'not-a-boolean' },
};
const AGENT_SITES = {
  'a declared Agent': (config: exampleSource.Source) => ({ site: config.agents.implementer, at: 'agents.implementer' }),
  "a Vertex's override of its Agent": (config: exampleSource.Source) => ({
    site: config.flows.default.ticket.vertices.red,
    at: `${VERTICES}.red`,
  }),
  'an inline Vertex Agent': (config: exampleSource.Source) => {
    const red = config.flows.default.ticket.vertices.red;
    exampleSource.putAt(red, ['use']);
    for (const [key, value] of Object.entries(config.agents.implementer)) exampleSource.putAt(red, [key], value);
    return { site: red, at: `${VERTICES}.red` };
  },
};

test('the Agent keys checked at each site are every key the Resolved Flow declares for an Agent', () => {
  assert.deepEqual(Object.keys(AGENT_KEY_ERRORS).sort(), Object.keys(agentChecks.AGENT_FIELDS).sort());
});

for (const key of Object.keys(agentChecks.AGENT_FIELDS))
  for (const [where, place] of Object.entries(AGENT_SITES))
    test(`an Agent's ${key} of the wrong type at ${where} is an error there, and the Flow does not resolve`, () => {
      const config = exampleSource.config();
      const { site, at } = place(config);
      exampleSource.putAt(site, [key], { wrong: true });
      const { under, code } = AGENT_KEY_ERRORS[key]!;
      const { errors, flows } = exampleSource.check(config);
      assert.deepEqual(exampleSource.firedRules(errors), [{ at: under ? `${at}.${key}` : at, code }]);
      // The check that reports the key types it, so the Agent it sits in is not typed (#391).
      assert.equal(flows.default, undefined);
    });

test("an Agent with no persona is one error at the Agent, used or not, which a Vertex's own does not excuse", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.reviewer, ['persona']);
  exampleSource.putAt(config.flows.default.ticket.vertices.reviewer, ['persona'], 'reviewer.md');
  exampleSource.putAt(config.agents, ['spare'], { harness: 'fake' });
  const { errors } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'agents.reviewer', code: 'required-key-missing' },
    { at: 'agents.spare', code: 'required-key-missing' },
  ]);
  assert.deepEqual(errors[0]!.params, { key: 'persona' });
});

test('an inline Vertex Agent with no persona is an error at the Vertex', () => {
  const config = exampleSource.config();
  const red = config.flows.default.ticket.vertices.red;
  exampleSource.putAt(red, ['use']);
  exampleSource.putAt(red, ['harness'], 'fake');
  exampleSource.putAt(red, ['access'], 'workspace-write');
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: `${VERTICES}.red`, code: 'required-key-missing' },
  ]);
});

test("a Vertex may override its Agent's persona with another file", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.flows.default.ticket.vertices.red, ['persona'], 'reviewer.md');
  const { errors, flows } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.equal(flows.default!.ticket.vertices.red!.agent!.persona, 'reviewer.md');
});

test('an empty persona names no file, and a null one is only a null', () => {
  const config = exampleSource.config();
  config.agents.reviewer.persona = ' ';
  exampleSource.putAt(config.agents.senior, ['persona'], null);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: 'agents.senior.persona', code: 'null-value' },
    { at: 'agents.reviewer.persona', code: 'file-not-named' },
  ]);
});

// An Agent asking for more access than its Procedure allows is refused, never capped, so the Harness sees the access
// the call runs with (#424, Q1 A).
test('a workspace-write Agent on a read-only Procedure is an access-conflict that names the fix', () => {
  const config = exampleSource.config();
  config.agents.reviewer.access = 'workspace-write';
  const { errors } = exampleSource.check(config);
  assert.deepEqual(exampleSource.firedRules(errors), [{ at: `${VERTICES}.reviewer`, code: 'access-conflict' }]);
  assert.ok(errors[0]!.message.includes('"review"'), errors[0]!.message);
  assert.ok(errors[0]!.message.includes('"reviewer"'), errors[0]!.message);
  assert.ok(errors[0]!.message.includes('set "access": "read-only" on the Vertex'), errors[0]!.message);
  assert.deepEqual(errors[0]!.params, { procedure: 'review', agent: 'reviewer' });
});

// Every combination of the Procedure's, the Agent's and the Vertex's access: a Vertex either runs with the access its
// Agent asks for, or, asking for workspace-write on a read-only Procedure, is an access-conflict at the Vertex. Only
// access-conflict is read: a review that may write breaks the review Procedure's other rules.
test('every Vertex runs with the access its Agent asks for, or is an access-conflict', () => {
  const accesses = [undefined, 'read-only', 'workspace-write'];
  const wrong: string[] = [];
  for (const procedureAccess of [undefined, 'read-only'])
    for (const agentAccess of accesses)
      for (const vertexAccess of accesses) {
        const config = exampleSource.config();
        exampleSource.putAt(config, ['procedures', 'review', 'access'], procedureAccess);
        exampleSource.putAt(config, ['agents', 'reviewer', 'access'], agentAccess);
        exampleSource.putAt(config, ['flows', 'default', 'ticket', 'vertices', 'reviewer', 'access'], vertexAccess);
        const { errors, flows } = exampleSource.check(config);
        const asked = vertexAccess ?? agentAccess ?? 'read-only';
        const fired = JSON.stringify(exampleSource.firedRules(errors.filter(({ code }) => code === 'access-conflict')));
        const runs = flows.default?.ticket.vertices.reviewer?.access;
        const conflict = procedureAccess === 'read-only' && asked === 'workspace-write';
        const expected = conflict ? JSON.stringify([{ at: `${VERTICES}.reviewer`, code: 'access-conflict' }]) : '[]';
        if (fired !== expected || (!conflict && runs !== asked))
          wrong.push(
            `procedure ${procedureAccess}, agent ${agentAccess}, vertex ${vertexAccess}: ${fired}, runs ${runs}`,
          );
      }
  assert.deepEqual(wrong, []);
});

// An Agent's timeouts is { stallMs, wallMs }, each optional and a positive integer of ms; the defaults are the
// Harness's (#395, decision 1 of #429).
const TIMEOUTS_FORMS: { form: string; timeouts: unknown; under: string; code: string }[] = [
  { form: 'a number', timeouts: 5, under: '', code: 'not-an-object' },
  { form: 'a list', timeouts: [60000], under: '', code: 'not-an-object' },
  { form: 'an unknown key', timeouts: { stall: 60000 }, under: '', code: 'unknown-key' },
  { form: 'a zero stallMs', timeouts: { stallMs: 0 }, under: '.stallMs', code: 'not-a-positive-integer' },
  { form: 'a negative stallMs', timeouts: { stallMs: -1 }, under: '.stallMs', code: 'not-a-positive-integer' },
  { form: 'a fractional wallMs', timeouts: { wallMs: 1.5 }, under: '.wallMs', code: 'not-a-positive-integer' },
  { form: 'a string wallMs', timeouts: { wallMs: '60000' }, under: '.wallMs', code: 'not-a-positive-integer' },
];
for (const { form, timeouts, under, code } of TIMEOUTS_FORMS)
  for (const [where, place] of Object.entries(AGENT_SITES))
    test(`timeouts of ${form} is an error at ${where}`, () => {
      const config = exampleSource.config();
      const { site, at } = place(config);
      exampleSource.putAt(site, ['timeouts'], timeouts);
      const { errors, flows } = exampleSource.check(config);
      assert.deepEqual(exampleSource.firedRules(errors), [{ at: `${at}.timeouts${under}`, code }]);
      assert.equal(flows.default, undefined);
    });

test('timeouts of { stallMs, wallMs }, either left out, resolve into the Agent', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['timeouts'], { stallMs: 60000, wallMs: 3600000 });
  exampleSource.putAt(config.flows.default.ticket.vertices.green, ['timeouts'], { wallMs: 7200000 });
  const { errors, flows } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  const { vertices } = flows.default!.ticket;
  assert.deepEqual(vertices.red!.agent!.timeouts, { stallMs: 60000, wallMs: 3600000 });
  assert.deepEqual(vertices.green!.agent!.timeouts, { wallMs: 7200000 });
});

// An Agent's realClis says whether its commands may start the real claude, codex and gh; true or false, checked
// wherever an Agent key is written and overridable per Vertex (#743, Q3 A).
const REAL_CLIS_FORMS: { form: string; realClis: unknown }[] = [
  { form: 'a string', realClis: 'true' },
  { form: 'a number', realClis: 0 },
  { form: 'a list', realClis: ['claude'] },
];
for (const { form, realClis } of REAL_CLIS_FORMS)
  for (const [where, place] of Object.entries(AGENT_SITES))
    test(`realClis of ${form} is not-a-boolean at ${where}, and the Flow does not resolve`, () => {
      const config = exampleSource.config();
      const { site, at } = place(config);
      exampleSource.putAt(site, ['realClis'], realClis);
      const { errors, flows } = exampleSource.check(config);
      assert.deepEqual(exampleSource.firedRules(errors), [{ at: `${at}.realClis`, code: 'not-a-boolean' }]);
      assert.equal(flows.default, undefined);
    });

for (const realClis of [true, false])
  for (const [where, place] of Object.entries(AGENT_SITES))
    test(`realClis of ${realClis} at ${where} is accepted and resolves into the Vertex's Agent`, () => {
      const config = exampleSource.config();
      const { site } = place(config);
      exampleSource.putAt(site, ['realClis'], realClis);
      const { errors, flows } = exampleSource.check(config);
      assert.deepEqual(errors, []);
      assert.equal(flows.default!.ticket.vertices.red!.agent!.realClis, realClis);
    });

test("a Vertex's realClis wins over its Agent's, and a Vertex that sets none keeps its Agent's", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['realClis'], false);
  exampleSource.putAt(config.flows.default.ticket.vertices.green, ['realClis'], true);
  const { errors, flows } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  const { vertices } = flows.default!.ticket;
  assert.equal(vertices.red!.agent!.realClis, false);
  assert.equal(vertices.green!.agent!.realClis, true);
});

// An Agent's resolutionPolicy is its retry budgets, each optional and a whole number 0 or more; a budget left out
// keeps its shipped value (#435, Q1 A and Q2 A).
const POLICY_FORMS: { form: string; policy: unknown; under: string; code: string }[] = [
  { form: 'a number', policy: 5, under: '', code: 'not-an-object' },
  { form: 'a list', policy: [1, 2], under: '', code: 'not-an-object' },
  { form: 'an unknown budget', policy: { nonsense: 1 }, under: '', code: 'unknown-key' },
  { form: 'a negative transient', policy: { transient: -1 }, under: '.transient', code: 'not-a-non-negative-integer' },
  { form: 'a fractional parse', policy: { parse: 1.5 }, under: '.parse', code: 'not-a-non-negative-integer' },
  { form: 'a string timeout', policy: { timeout: '1' }, under: '.timeout', code: 'not-a-non-negative-integer' },
];
for (const { form, policy, under, code } of POLICY_FORMS)
  for (const [where, place] of Object.entries(AGENT_SITES))
    test(`a resolutionPolicy of ${form} is an error at ${where}`, () => {
      const config = exampleSource.config();
      const { site, at } = place(config);
      exampleSource.putAt(site, ['resolutionPolicy'], policy);
      const { errors, flows } = exampleSource.check(config);
      assert.deepEqual(exampleSource.firedRules(errors), [{ at: `${at}.resolutionPolicy${under}`, code }]);
      assert.equal(flows.default, undefined);
    });

// Every budget the Transition Table spends may be set, at every site an Agent key is written: 0 resolves into the
// Agent, and a negative one is an error at that budget.
test('every retry budget the Transition Table spends is a budget a resolutionPolicy may set, 0 or more', () => {
  const wrong: string[] = [];
  for (const budget of Object.keys(outcome.DEFAULT_RESOLUTION_POLICY))
    for (const [where, place] of Object.entries(AGENT_SITES))
      for (const value of [0, -1]) {
        const config = exampleSource.config();
        const { site, at } = place(config);
        exampleSource.putAt(site, ['resolutionPolicy'], { [budget]: value });
        const { errors, flows } = exampleSource.check(config);
        const fired = JSON.stringify(exampleSource.firedRules(errors));
        const refused = [{ at: `${at}.resolutionPolicy.${budget}`, code: 'not-a-non-negative-integer' }];
        const expected = JSON.stringify(value < 0 ? refused : []);
        const resolves = flows.default !== undefined;
        if (fired !== expected || resolves !== value >= 0)
          wrong.push(`${budget} ${value} at ${where}: ${fired}, resolves ${resolves}`);
      }
  assert.deepEqual(wrong, []);
});

// The Agent keys the Capability matrix rules on, each with a value that asks for it. A listed field is refused where
// its Harness declares it unsupported; a Permission Intent where it is hint or unsupported, since an intent runs as
// asked or fails (ADR 0006, Q1 A and Q2 A of #429).
const CAPABILITY_KEYS = contract.CAPABILITY_FIELDS.filter((field) => agentChecks.AGENT_KEYS.includes(field));
const ASKING: Record<string, unknown> = {
  skills: ['tdd'],
  mcp: ['github'],
  plugins: ['alpha'],
  contextBudget: 100000,
  access: 'workspace-write',
  network: true,
};
const PERMISSION_INTENTS = new Set(['access', 'network']);
const EXACT = Object.fromEntries(CAPABILITY_KEYS.map((field) => [field, 'exact']));

test('every Agent key the Capability matrix rules on is asked for in the capability cases', () => {
  assert.deepEqual(Object.keys(ASKING).sort(), [...CAPABILITY_KEYS].sort());
});

// Each key, at each site, on a Harness declaring it exact, hint or unsupported and every other key exact. The fake
// Harness the other Agents run on declares no Capabilities, which the validator leaves to the contract check.
function capabilityErrors(intents: boolean) {
  const wrong: string[] = [];
  for (const field of CAPABILITY_KEYS.filter((key) => PERMISSION_INTENTS.has(key) === intents))
    for (const level of ['exact', 'hint', 'unsupported'])
      for (const [where, place] of Object.entries(AGENT_SITES)) {
        const config = exampleSource.config();
        const { site, at } = place(config);
        exampleSource.putAt(site, ['harness'], 'limited');
        exampleSource.putAt(site, [field], ASKING[field]);
        const limited = { capabilities: { ...EXACT, [field]: level } };
        const { errors } = exampleSource.checkOn(config, { fake: {}, limited });
        const refused = intents ? level !== 'exact' : level === 'unsupported';
        const code = intents ? 'unenforceable-permission-intent' : 'unsupported-agent-field';
        const fired = JSON.stringify(exampleSource.firedRules(errors));
        const expected = JSON.stringify(refused ? [{ at: `${at}.${field}`, code }] : []);
        if (fired !== expected) wrong.push(`${field} ${level} at ${where}: ${fired}, expected ${expected}`);
      }
  return wrong;
}

test('an Agent listing a field its Harness declares unsupported is an error', () => {
  assert.deepEqual(capabilityErrors(false), []);
});

test('a permission intent its Harness cannot enforce is an error', () => {
  assert.deepEqual(capabilityErrors(true), []);
});

test('a read-only Claude Agent listing MCP servers is an error', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.reviewer, ['harness'], 'claude');
  exampleSource.putAt(config.agents.reviewer, ['mcp'], ['github']);
  const { errors } = exampleSource.checkOn(config, { fake: {}, claude });
  assert.deepEqual(exampleSource.firedRules(errors), [{ at: 'agents.reviewer.mcp', code: 'unsupported-agent-field' }]);
  assert.deepEqual(errors[0]!.params, { field: 'mcp', harness: 'claude' });
});

// The field is the Agent's but the Harness the Vertex's own, so the Vertex is where the two meet.
test('a field its Agent lists, unsupported by the Harness its Vertex sets, is an error at the Vertex', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['mcp'], ['github']);
  exampleSource.putAt(config.flows.default.ticket.vertices.red, ['harness'], 'limited');
  const limited = { capabilities: { ...EXACT, mcp: 'unsupported' } };
  const { errors } = exampleSource.checkOn(config, { fake: {}, limited });
  assert.deepEqual(exampleSource.firedRules(errors), [{ at: `${VERTICES}.red`, code: 'unsupported-agent-field' }]);
});

// An Agent that writes no access asks for read-only, so its Harness must enforce access; one that writes no network
// asks for nothing.
test('an Agent writing no access still asks for read-only, which a Harness that only hints access refuses', () => {
  const config = exampleSource.config();
  config.agents.reviewer.harness = 'limited';
  exampleSource.putAt(config.agents.reviewer, ['access']);
  const limited = { capabilities: { ...EXACT, access: 'hint', network: 'unsupported' } };
  const { errors } = exampleSource.checkOn(config, { fake: {}, limited });
  assert.deepEqual(exampleSource.firedRules(errors), [
    { at: 'agents.reviewer', code: 'unenforceable-permission-intent' },
  ]);
});

// A recovery resumes its agent Action's Session; on a Harness that cannot resume one it would run without the Session
// it was written for, so each Vertex whose Procedure recovers is refused. An Attempt retry falls back to a fresh
// Session and is not refused (Q3 A of #429).
test('a Vertex whose Procedure recovers, on a Harness that cannot resume a Session, is an error', () => {
  const fired = (supported: boolean) => {
    const sessionResume = { supported, preconditions: [] };
    const harnesses = { fake: { capabilities: { ...EXACT, sessionResume } } };
    return exampleSource.firedRules(exampleSource.checkOn(exampleSource.config(), harnesses).errors);
  };
  const config = exampleSource.config();
  const recoveringProcedures = new Set(
    Object.entries(config.procedures).flatMap(([name, procedure]) => ('recover' in procedure ? [name] : [])),
  );
  const vertices = Object.entries(config.flows.default.ticket.vertices);
  const recovers = (vertex: (typeof vertices)[number][1]) => recoveringProcedures.has(vertex.procedure);
  const recovering = vertices
    .filter(([, vertex]) => recovers(vertex))
    .map(([id]) => ({ at: `${VERTICES}.${id}`, code: 'session-resume-unsupported' }));
  // The rule is not vacuous: some Vertices recover, and some that run an Agent do not.
  assert.ok(recovering.length > 0);
  assert.ok(vertices.some(([, vertex]) => 'use' in vertex && !recovers(vertex)));
  assert.deepEqual(fired(false), recovering);
  assert.deepEqual(fired(true), []);
});

// Q1 A of #611: an Agent's fallback is a list of { use, when }, `use` a declared Agent, `when` a Rule Table condition
// over ADR 0037's six fields; #610's other refusals are below. Each Agent a Vertex's Agent reaches through the lists
// resolves at the Vertex, as declared at agents.<name>.
test("a declared Agent's fallback list is accepted, and each Agent it reaches resolves at a Vertex", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents, ['backup'], {
    persona: 'implementer.md',
    access: 'workspace-write',
    harness: 'fake',
    model: 'other-model',
  });
  const toSenior = [{ use: 'senior', when: { 'failure.class': 'quota' } }];
  const toBackup = [{ use: 'backup', when: { visit: { '>=': 3 }, vertex: 'red' } }];
  exampleSource.putAt(config.agents.implementer, ['fallback'], toSenior);
  exampleSource.putAt(config.agents.senior, ['fallback'], toBackup);
  const { errors, flows } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  const red = flows.default!.ticket.vertices.red!;
  assert.deepEqual(red.agent!.fallback, toSenior);
  assert.deepEqual(red.fallbacks, {
    senior: {
      persona: 'implementer.md',
      access: 'workspace-write',
      harness: 'fake',
      model: null,
      effort: null,
      fallback: toBackup,
    },
    backup: {
      persona: 'implementer.md',
      access: 'workspace-write',
      harness: 'fake',
      model: 'other-model',
      effort: null,
    },
  });
});

// ADR 0037 point 1: a Vertex or a Flow names no fallback; its Agent's list is the one read.
test("a Vertex's own fallback key stays an unknown key, where its Agent's is accepted", () => {
  const config = exampleSource.config();
  const list = [{ use: 'senior', when: { 'failure.class': 'quota' } }];
  exampleSource.putAt(config.agents.implementer, ['fallback'], list);
  exampleSource.putAt(config.flows.default.ticket.vertices.red, ['fallback'], list);
  assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
    { at: `${VERTICES}.red`, code: 'unknown-key' },
  ]);
});

const QUOTA = { 'failure.class': 'quota' };
// Each form names the params its Problem must carry, among any others.
const FALLBACK_FORMS: { form: string; list: unknown; under: string; code: string; params: Record<string, unknown> }[] =
  [
    { form: 'not a list', list: { use: 'senior', when: QUOTA }, under: '', code: 'not-a-list', params: {} },
    { form: 'an entry that is not an object', list: ['senior'], under: '[0]', code: 'not-an-object', params: {} },
    {
      form: 'an entry with no when',
      list: [{ use: 'senior' }],
      under: '[0]',
      code: 'required-key-missing',
      params: { key: 'when' },
    },
    {
      form: 'an entry with no use',
      list: [{ when: QUOTA }],
      under: '[0]',
      code: 'required-key-missing',
      params: { key: 'use' },
    },
    {
      form: 'an entry with a key besides use and when',
      list: [{ use: 'senior', when: QUOTA, after: 2 }],
      under: '[0]',
      code: 'unknown-key',
      params: { key: 'after' },
    },
    {
      form: 'an entry naming an undeclared Agent',
      list: [{ use: 'nobody', when: QUOTA }],
      under: '[0]',
      code: 'undeclared-agent',
      params: { agent: 'nobody' },
    },
    {
      form: 'a when that is not an object',
      list: [{ use: 'senior', when: 'quota' }],
      under: '[0].when',
      code: 'not-an-object',
      params: {},
    },
    {
      form: 'a when reading a field ADR 0037 does not list',
      list: [{ use: 'senior', when: { 'failure.kind': 'quota' } }],
      under: '[0].when',
      code: 'unknown-key',
      params: { key: 'failure.kind' },
    },
    {
      form: 'a when condition no Rule Table takes',
      list: [{ use: 'senior', when: { visit: [3] } }],
      under: '[0].when',
      code: 'invalid-rule-condition',
      params: { field: 'visit' },
    },
  ];
for (const { form, list, under, code, params } of FALLBACK_FORMS)
  test(`a fallback of ${form} is one error at agents.implementer.fallback${under}`, () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.agents.implementer, ['fallback'], list);
    const { errors } = exampleSource.check(config);
    assert.deepEqual(exampleSource.firedRules(errors), [{ at: `agents.implementer.fallback${under}`, code }]);
    const given = errors[0]!.params as Record<string, unknown>;
    assert.deepEqual(Object.fromEntries(Object.keys(params).map((key) => [key, given[key]])), params);
  });

test('a when may read each field ADR 0037 lists', () => {
  const config = exampleSource.config();
  const when = {
    'failure.class': 'quota',
    outcome: 'harness-transient',
    visit: { '>=': 3 },
    vertex: 'red',
    'run.quota': true,
    'run.unavailable': false,
  };
  assert.deepEqual(Object.keys(when), fallback.WHEN_FIELDS);
  exampleSource.putAt(config.agents.implementer, ['fallback'], [{ use: 'senior', when }]);
  assert.deepEqual(exampleSource.check(config).errors, []);
});

// #610: what the validator holds a fallback to beside its shape (ADR 0037 points 2 to 5).
const reported = (problems: report.Problem[]) => problems.map(({ at, code, params }) => ({ at, code, params }));
const agentWarnings = (warnings: report.Problem[]) => warnings.filter((warning) => warning.at.startsWith('agents.'));
const to = (use: string, when: Record<string, unknown> = QUOTA) => ({ use, when });
const WRITING = { persona: 'implementer.md', access: 'workspace-write', harness: 'fake' };

test('a chain of Agents only fallbacks name, one reached by two entries, gives no error and no warning', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['fallback'], [to('one'), to('two', { 'run.quota': true })]);
  exampleSource.putAt(config.agents, ['one'], { ...WRITING, fallback: [to('two', { visit: { '>=': 3 } })] });
  exampleSource.putAt(config.agents, ['two'], WRITING);
  const { errors, warnings } = exampleSource.check(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(agentWarnings(warnings), []);
});

// Q2 A: an Agent a Vertex's Agent reaches through the lists is used; one only an unused Agent names never runs.
test('an Agent no Vertex reaches, even through fallbacks, is still unused, and one a Vertex reaches is not', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['fallback'], [to('reached')]);
  exampleSource.putAt(config.agents, ['reached'], WRITING);
  exampleSource.putAt(config.agents, ['spare'], { ...WRITING, fallback: [to('spare-backup'), to('reached')] });
  exampleSource.putAt(config.agents, ['spare-backup'], WRITING);
  assert.deepEqual(reported(agentWarnings(exampleSource.check(config).warnings)), [
    { at: 'agents.spare', code: 'unused-agent', params: { agent: 'spare' } },
    { at: 'agents.spare-backup', code: 'unused-agent', params: { agent: 'spare-backup' } },
  ]);
});

// Point 3: a cycle is refused whatever its length and conditions, once, at the Agent on it declared first. The Agents
// are declared in the order implementer, reviewer, senior, backup, spare, and a Vertex uses each of the first three.
const CYCLES: {
  form: string;
  lists: Record<string, { use: string; when: Record<string, unknown> }[]>;
  cycles: string[][];
  resolves: boolean;
}[] = [
  {
    form: 'an Agent naming itself',
    lists: { implementer: [to('implementer')] },
    cycles: [['implementer']],
    resolves: false,
  },
  {
    form: 'two Agents whose conditions never hold together',
    lists: { implementer: [to('senior', { vertex: 'red' })], senior: [to('implementer', { vertex: 'green' })] },
    cycles: [['implementer', 'senior']],
    resolves: false,
  },
  {
    form: "three Agents, through a list's second entry",
    lists: { implementer: [to('senior')], senior: [to('spare'), to('backup')], backup: [to('implementer')] },
    cycles: [['implementer', 'senior', 'backup']],
    resolves: false,
  },
  {
    form: "two Agents a Vertex's Agent leads to and is not on",
    lists: { implementer: [to('senior')], senior: [to('backup')], backup: [to('senior')] },
    cycles: [['senior', 'backup']],
    resolves: false,
  },
  {
    form: 'two Agents no Vertex reaches',
    lists: { backup: [to('spare')], spare: [to('backup')] },
    cycles: [['backup', 'spare']],
    resolves: true,
  },
  {
    form: 'one Agent, beside a second cycle apart from it',
    lists: { implementer: [to('implementer')], backup: [to('spare')], spare: [to('backup')] },
    cycles: [['implementer'], ['backup', 'spare']],
    resolves: false,
  },
];
for (const { form, lists, cycles, resolves } of CYCLES)
  test(`a fallback cycle is one error at the list of its first declared Agent: ${form}`, () => {
    const config = exampleSource.config();
    for (const name of ['backup', 'spare']) exampleSource.putAt(config.agents, [name], { ...WRITING });
    for (const [name, list] of Object.entries(lists)) exampleSource.putAt(config.agents, [name, 'fallback'], list);
    const { errors, flows } = exampleSource.check(config);
    assert.deepEqual(
      reported(errors),
      cycles.map((cycle) => ({ at: `agents.${cycle[0]}.fallback`, code: 'fallback-cycle', params: { cycle } })),
    );
    assert.equal(flows.default !== undefined, resolves);
  });

// Point 5: every entry of every declared Agent's list, used or not. An Agent that writes no access is read-only.
test("a fallback whose access differs from its Agent's is an error at its entry, none written being read-only", () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['fallback'], [to('senior'), to('reviewer')]);
  const { access: _writes, ...noAccess } = WRITING;
  const reading = { ...noAccess, access: 'read-only' };
  const everyAccess = [to('to-none'), to('to-reading'), to('to-writing')];
  exampleSource.putAt(config.agents, ['from-none'], { ...noAccess, fallback: everyAccess });
  exampleSource.putAt(config.agents, ['from-reading'], { ...reading, fallback: everyAccess });
  exampleSource.putAt(config.agents, ['from-writing'], { ...WRITING, fallback: everyAccess });
  exampleSource.putAt(config.agents, ['to-none'], noAccess);
  exampleSource.putAt(config.agents, ['to-reading'], reading);
  exampleSource.putAt(config.agents, ['to-writing'], WRITING);
  const code = 'fallback-access-differs';
  const wider = { access: 'workspace-write', expected: 'read-only' };
  const narrower = { access: 'read-only', expected: 'workspace-write' };
  assert.deepEqual(reported(exampleSource.check(config).errors), [
    { at: 'agents.implementer.fallback[1]', code, params: { agent: 'reviewer', ...narrower } },
    { at: 'agents.from-none.fallback[2]', code, params: { agent: 'to-writing', ...wider } },
    { at: 'agents.from-reading.fallback[2]', code, params: { agent: 'to-writing', ...wider } },
    { at: 'agents.from-writing.fallback[0]', code, params: { agent: 'to-none', ...narrower } },
    { at: 'agents.from-writing.fallback[1]', code, params: { agent: 'to-reading', ...narrower } },
  ]);
});

// Q1 A: every value below is tried on every field ADR 0037 lists: each name the engine gives a failure, an Outcome or
// a fixed row, each Vertex id, a mistyped one of each, and the other kinds of condition a Rule Table takes.
const WHEN_VALUES: unknown[] = [
  ...new Set<string>([
    ...Object.keys(outcome.FAILURE_CLASSES),
    ...outcome.ENGINE_OUTCOMES,
    ...outcome.FIXED_ROWS.map(({ name }) => name),
    ...Object.keys(exampleSource.config().flows.default.ticket.vertices),
  ]),
  ...['audit', 'qouta', 'harness-timeuot', 'gren', '3', 'true'],
  ...[-1, 0, 1, 3, { '>=': 3 }, { '<': 1 }, true, false],
];
// The Problems at each value as a condition on `field`, one entry for each in implementer's list. A second Flow of the
// same gg.json has the Vertex audit.
function triedOn(field: string) {
  const config = exampleSource.config();
  const { ticket } = config.flows.default;
  const audit = { procedure: 'base-check', route: { ok: 'red' } };
  exampleSource.putAt(config.flows, ['second'], { ticket: { ...ticket, vertices: { ...ticket.vertices, audit } } });
  const list = WHEN_VALUES.map((value) => to('senior', { [field]: value }));
  exampleSource.putAt(config.agents.implementer, ['fallback'], list);
  const { errors, warnings } = exampleSource.check(config);
  const problemsAt = (problems: report.Problem[], index: number) =>
    problems
      .filter((problem) => problem.at === `agents.implementer.fallback[${index}].when`)
      .map(({ code, params }) => ({ code: code as string, params: params as Record<string, unknown> }));
  return WHEN_VALUES.map((value, index) => ({
    field,
    value,
    errors: problemsAt(errors, index),
    warnings: problemsAt(warnings, index),
  }));
}

// What each field can hold of them. A comparison is not a value, so one no Visit meets (visit < 1) is left alone.
const HELD: Record<string, unknown[]> = {
  'failure.class': [
    'transient',
    'rate-limited',
    'auth',
    'quota',
    'budget',
    'permission',
    'rejected',
    'invalid',
    'unknown',
  ],
  outcome: ['harness-timeout', 'harness-transient', 'harness-unparsed', 'harness-handoff'],
  visit: [1, 3, { '>=': 3 }, { '<': 1 }],
  vertex: [
    'baseline',
    'red',
    'green',
    'senior-green',
    'reviewer',
    'senior-red',
    'implementer-fix',
    'senior-dev',
    'publish',
    'audit',
  ],
  'run.quota': [true, false],
  'run.unavailable': [true, false],
};
for (const field of fallback.WHEN_FIELDS)
  test(`a when value ${field} can never hold is one error at its when, and each it can hold is accepted`, () => {
    const tried = triedOn(field);
    const accepted = tried.filter(({ errors }) => errors.length === 0);
    assert.deepEqual(
      accepted.map(({ value }) => value),
      HELD[field],
    );
    // A stop no entry catches has its own code, below.
    const mismatched = tried.filter(({ errors }) => errors.length > 0 && errors[0]!.code !== 'fallback-never-caught');
    assert.deepEqual(
      mismatched.map(({ errors }) => errors.map(({ code, params }) => [code, params.field, params.condition])),
      mismatched.map(({ value }) => [['rule-condition-mismatch', field, value]]),
    );
  });

// Point 4: both stop before the list is read, so no entry catches one, by whichever field names it.
test('a when naming integrity-violation or cleanup-unconfirmed is refused as never caught, and no other is', () => {
  const tried = fallback.WHEN_FIELDS.flatMap(triedOn);
  const neverCaught = tried.filter(({ errors }) => errors.some(({ code }) => code === 'fallback-never-caught'));
  assert.deepEqual(
    neverCaught.map(({ errors }) => errors),
    [
      [{ code: 'fallback-never-caught', params: { field: 'failure.class', value: 'cleanup-unconfirmed' } }],
      [{ code: 'fallback-never-caught', params: { field: 'failure.class', value: 'integrity-violation' } }],
      [{ code: 'fallback-never-caught', params: { field: 'outcome', value: 'cleanup-unconfirmed' } }],
      [{ code: 'fallback-never-caught', params: { field: 'outcome', value: 'integrity-violation' } }],
    ],
  );
});

// Point 4: a login or a spending limit fixes these, not another Agent. The entry is still taken.
test('a when naming the Failure Class auth or budget is a warning and no error, and no other value warns', () => {
  const warned = fallback.WHEN_FIELDS.flatMap(triedOn).filter(({ warnings }) => warnings.length > 0);
  assert.deepEqual(warned, [
    {
      field: 'failure.class',
      value: 'auth',
      errors: [],
      warnings: [{ code: 'fallback-user-fixed', params: { failureClass: 'auth' } }],
    },
    {
      field: 'failure.class',
      value: 'budget',
      errors: [],
      warnings: [{ code: 'fallback-user-fixed', params: { failureClass: 'budget' } }],
    },
  ]);
});

test('two fallback cycles sharing an Agent are one error naming every Agent on them, at the first declared', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['fallback'], [to('one'), to('two')]);
  exampleSource.putAt(config.agents, ['one'], { ...WRITING, fallback: [to('implementer')] });
  exampleSource.putAt(config.agents, ['two'], { ...WRITING, fallback: [to('implementer'), to('after')] });
  exampleSource.putAt(config.agents, ['after'], WRITING);
  assert.deepEqual(reported(exampleSource.check(config).errors), [
    { at: 'agents.implementer.fallback', code: 'fallback-cycle', params: { cycle: ['implementer', 'one', 'two'] } },
  ]);
});

// A value its own check refused is unknown, so what compares it waits (problems.md, What one run cannot report).
test('an access that is no Permission Intent is one error at its Agent, and no fallback differs from it', () => {
  const config = exampleSource.config();
  exampleSource.putAt(config.agents.implementer, ['fallback'], [to('mistyped')]);
  exampleSource.putAt(config.agents, ['mistyped'], { ...WRITING, access: 'read-write', fallback: [to('reviewer')] });
  assert.deepEqual(reported(exampleSource.check(config).errors), [
    { at: 'agents.mistyped.access', code: 'unknown-permission-intent', params: { access: 'read-write' } },
  ]);
});

for (const { form, path } of [
  { form: 'the Flows', path: ['flows'] },
  { form: 'a Flow', path: ['flows', 'second'] },
  { form: "a Flow's ticket", path: ['flows', 'second', 'ticket'] },
  { form: "a Flow's Vertices", path: ['flows', 'second', 'ticket', 'vertices'] },
])
  test(`a when naming a Vertex is not refused while ${form} cannot be read`, () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.flows, ['second'], structuredClone(config.flows.default));
    exampleSource.putAt(config, path, 'malformed');
    exampleSource.putAt(config.agents.implementer, ['fallback'], [to('senior', { vertex: 'audit' })]);
    const { errors } = exampleSource.check(config);
    assert.ok(errors.length > 0);
    assert.deepEqual(
      errors.filter(({ code }) => code === 'rule-condition-mismatch'),
      [],
    );
  });

for (const malformed of ['x', 7, true, [], null])
  test(`a fallback naming an Agent that is ${JSON.stringify(malformed)} does not differ in access from it`, () => {
    const config = exampleSource.config();
    exampleSource.putAt(config.agents.implementer, ['fallback'], [to('bad')]);
    exampleSource.putAt(config.agents, ['bad'], malformed);
    const at = 'agents.bad';
    assert.deepEqual(exampleSource.firedRules(exampleSource.check(config).errors), [
      ...(malformed === null ? [{ at, code: 'null-value' }] : []),
      { at, code: 'not-an-object' },
    ]);
  });

// One Problem for each field: two that read the same are printed once (report.dedupe).
for (const stop of fallback.NEVER_CAUGHT)
  test(`a when naming ${stop} in both its fields is one error for each`, () => {
    const config = exampleSource.config();
    exampleSource.putAt(
      config.agents.implementer,
      ['fallback'],
      [to('senior', { 'failure.class': stop, outcome: stop })],
    );
    const at = 'agents.implementer.fallback[0].when';
    assert.deepEqual(reported(exampleSource.check(config).errors), [
      { at, code: 'fallback-never-caught', params: { field: 'failure.class', value: stop } },
      { at, code: 'fallback-never-caught', params: { field: 'outcome', value: stop } },
    ]);
  });
