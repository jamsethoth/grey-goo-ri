import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as config from '../../lib/config.ts';
import * as doctor from '../../lib/doctor.ts';
import * as github from '../../lib/github.ts';
import * as labels from '../../lib/labels.ts';
import * as record from '../../lib/record.ts';
import * as shipped from '../../lib/harnesses/shipped.ts';
import * as exampleSource from '../support/example-source.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as fakeHarness from '../support/fake-harness.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// gg doctor reads no labels in these cases: the example asks nobody.
const GH = github.createGh(fakeGh.fakeGh({ branch: 'b', ticket: 1 }).gh);

// A repository, its common dir and a user directory for `gg init`, none holding a gg.json or a State Database yet.
function initRoots(t: TestContext) {
  const directory = tempDirectory.tempDirectory(t, 'gg-init-', (root) => join(root, 'repo', '.git'));
  return { repo: join(directory, 'repo'), user: join(directory, 'user'), commonDir: join(directory, 'repo', '.git') };
}
const repositoryDirectory = (root: string) => join(root, '.agents', 'gg');
const dbPath = (commonDir: string) => join(commonDir, 'gg', 'gg.db');
const knownRecord = (commonDir: string) =>
  record.createExecutionRecord({
    commonDir,
    repository: 'o/r',
    ticket: 7,
    epic: null,
    flow: { name: 'default', entry: 'red' },
    configHash: 'x',
    run: '20261016T000000Z-seed00',
    worktree: join(commonDir, 'wt'),
    branch: 'ticket/7-add',
    base: 'main',
  });
const MACHINE_SETTINGS = { maxParallel: 2, worktreeRoot: '~/worktrees' };

// A Harness that passes preflight under each name gg ships: gg doctor runs gg run's Harness preflight (#362), and the
// shipped Harnesses are stubs until slices 2 and 3, so these cases judge the configuration gg init writes.
const HARNESSES = Object.fromEntries(
  Object.keys(shipped.HARNESSES).map((name) => [name, fakeHarness.fakeHarness({ name })]),
);

// gg doctor over a repository and user directory as gg reads them, with a passing Harness under each shipped name.
async function doctorOver(repo: string, user: string, commonDir?: string) {
  return doctor.doctor({
    config: config.loadSources(repo, user),
    harnesses: HARNESSES,
    gh: GH,
    cwd: repo,
    commonDir,
  });
}

// Adds the test command the example leaves out, which only the repository can say.
function declareTest(repo: string) {
  const file = join(repositoryDirectory(repo), 'gg.json');
  const written = JSON.parse(readFileSync(file, 'utf8')) as { commands: Record<string, string> };
  written.commands.test = 'npm test';
  writeFileSync(file, JSON.stringify(written));
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg init writes the example with the repository's keys, creates the user's gg.json, and gg doctor accepts both", async (t) => {
  const { repo, user, commonDir } = initRoots(t);
  const text = doctor.init(repo, { baseBranch: 'trunk', userDirectory: user, commonDir });
  const written = repositoryDirectory(repo);
  assert.deepEqual(readdirSync(written).sort(), [...exampleSource.WRITTEN_NAMES].sort(), 'every file but doctor.txt');
  for (const name of exampleSource.WRITTEN_NAMES.filter((name) => name !== 'gg.json'))
    assert.equal(readFileSync(join(written, name), 'utf8'), exampleSource.fixtureText(name), name);
  const expected = JSON.parse(exampleSource.fixtureText('gg.json')) as {
    commands: Record<string, string>;
    baseBranch: string;
  };
  delete expected.commands.test;
  expected.baseBranch = 'trunk';
  assert.deepEqual(
    JSON.parse(readFileSync(join(written, 'gg.json'), 'utf8')),
    expected,
    "the fixture's gg.json with commands.test removed and the repository's default branch",
  );
  assert.deepEqual(JSON.parse(readFileSync(join(user, 'gg.json'), 'utf8')), MACHINE_SETTINGS);
  // The advice gg init gives the person who runs it (L9, J11).
  assert.match(text, /read-only default workflow permissions/);
  assert.match(text, /assumes the test command is deterministic/);
  // Only gg init creates the State Database (#150).
  assert.ok(text.includes(`\ngg init created the State Database at ${dbPath(commonDir)}.\n`), text);
  assert.deepEqual(record.loadAll(commonDir, 'ticket'), [], 'the State Database opens');

  declareTest(repo);
  const accepted = await doctorOver(repo, user, commonDir);
  assert.equal(accepted.exitCode, 0, accepted.text);
  assert.match(accepted.text, /\n0 errors, 3 warnings\n$/);
});

test('gg init keeps an existing user gg.json', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  mkdirSync(user, { recursive: true });
  const kept = '{ "maxParallel": 5, "worktreeRoot": "D:/wt" }\n';
  writeFileSync(join(user, 'gg.json'), kept);
  doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir });
  assert.equal(readFileSync(join(user, 'gg.json'), 'utf8'), kept);
});

// Each Agent of the example, its Persona and access, with the harness, model and effort examples/<harness>.json names.
const HARNESS_AGENTS = {
  claude: {
    implementer: {
      persona: 'implementer.md',
      access: 'workspace-write',
      harness: 'claude',
      model: 'opus',
      effort: 'high',
    },
    reviewer: { persona: 'reviewer.md', access: 'read-only', harness: 'claude', model: 'sonnet', effort: 'high' },
    senior: { persona: 'implementer.md', access: 'workspace-write', harness: 'claude', model: 'opus', effort: 'max' },
  },
  codex: {
    implementer: {
      persona: 'implementer.md',
      access: 'workspace-write',
      harness: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
    },
    reviewer: { persona: 'reviewer.md', access: 'read-only', harness: 'codex', model: 'gpt-6.1-sol', effort: 'high' },
    senior: {
      persona: 'implementer.md',
      access: 'workspace-write',
      harness: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
    },
  },
};

for (const [harness, expected] of Object.entries(HARNESS_AGENTS)) {
  // eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
  test(`gg init --harness ${harness} writes each Agent's harness, model and effort, and gg doctor accepts them`, async (t) => {
    const { repo, user, commonDir } = initRoots(t);
    doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir, harness });
    const { agents } = JSON.parse(readFileSync(join(repositoryDirectory(repo), 'gg.json'), 'utf8')) as {
      agents: unknown;
    };
    assert.deepEqual(agents, expected);
    declareTest(repo);
    const accepted = await doctorOver(repo, user, commonDir);
    assert.equal(accepted.exitCode, 0, accepted.text);
  });
}

// --harness takes a name, never a path, and writes nothing when it names no Harness examples/ holds.
test('gg init --harness with a name examples/ does not hold fails, writing nothing', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  assert.throws(
    () => doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir, harness: '../package' }),
    {
      message: 'no Harness named ../package has example settings; gg init --harness takes claude or codex',
    },
  );
  assert.equal(existsSync(repo), false, 'no repository file');
  assert.equal(existsSync(user), false, "no user's gg.json");
});

test('gg init keeps an existing repository configuration, says so and exits successfully', (t) => {
  // It returns what it says, and throws only on a failed write, so gg exits 0 (test/e2e/gg.test.ts).
  const { repo, user, commonDir } = initRoots(t);
  mkdirSync(repositoryDirectory(repo), { recursive: true });
  const file = join(repositoryDirectory(repo), 'gg.json');
  const kept = '{ "commands": { "test": "make test" } }\n';
  writeFileSync(file, kept);
  assert.ok(
    doctor
      .init(repo, { baseBranch: 'main', userDirectory: user, commonDir })
      .startsWith(`gg init kept the existing configuration and wrote none of the example: ${file} exists.\n`),
  );
  assert.deepEqual(readdirSync(repositoryDirectory(repo)), ['gg.json']);
  assert.equal(readFileSync(file, 'utf8'), kept);
});

test('gg init writes nothing over any file it would write', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  mkdirSync(repositoryDirectory(repo), { recursive: true });
  const red = join(repositoryDirectory(repo), 'red.md');
  writeFileSync(red, '# our own red Brief\n');
  assert.ok(
    doctor
      .init(repo, { baseBranch: 'main', userDirectory: user, commonDir })
      .startsWith(`gg init kept the existing configuration and wrote none of the example: ${red} exists.\n`),
  );
  assert.deepEqual(readdirSync(repositoryDirectory(repo)), ['red.md']);
});

// A clone whose configuration is committed still needs gg init once: gg.db is not committed (#150).
test('gg init creates the State Database when it keeps the existing configuration', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  mkdirSync(repositoryDirectory(repo), { recursive: true });
  writeFileSync(join(repositoryDirectory(repo), 'gg.json'), '{}\n');
  const text = doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir });
  assert.ok(text.includes(`\ngg init created the State Database at ${dbPath(commonDir)}.\n`), text);
  assert.deepEqual(record.loadAll(commonDir, 'ticket'), [], 'the State Database opens');
});

// gg init is safe to repeat (owner, 2026-11-06): it never recreates a database, so no Execution is forgotten.
test('gg init keeps an existing State Database and the records it holds, and says so', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir });
  record.save(knownRecord(commonDir));
  const text = doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir });
  assert.ok(text.includes(`\ngg init kept the State Database at ${dbPath(commonDir)}.\n`), text);
  assert.equal(record.load(commonDir, 'ticket', 7)?.ticket, 7, 'the record is kept');
});

// A gg.db at `version`, in rollback journal mode, as another gg or a crash could leave one; its bytes, to show gg init
// leaves it untouched.
function databaseAtVersion(commonDir: string, version: number): Buffer {
  mkdirSync(join(commonDir, 'gg'), { recursive: true });
  const db = new DatabaseSync(dbPath(commonDir));
  db.exec(`CREATE TABLE records (kind TEXT, n INTEGER, json TEXT); PRAGMA user_version = ${version}`);
  db.close();
  return readFileSync(dbPath(commonDir));
}

// The person decides what happens to a database no command can open (owner, #150 Q2): it may hold records, and it is
// the evidence of what went wrong.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg init refuses a State Database from a newer gg, telling the person to run the gg that wrote it, and leaves it untouched', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  const bytes = databaseAtVersion(commonDir, 2);
  assert.throws(() => doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir }), {
    message:
      `${dbPath(commonDir)} has database version 2; this gg reads version 1\n` +
      'gg init kept it untouched: run the gg that wrote it.',
  });
  assert.deepEqual(readFileSync(dbPath(commonDir)), bytes, 'the file is untouched');
  assert.deepEqual(readdirSync(join(commonDir, 'gg')), ['gg.db'], 'nothing is written beside it');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('gg init refuses a State Database it cannot read, telling the person to move it aside and keep it, and leaves it untouched', (t) => {
  const { repo, user, commonDir } = initRoots(t);
  const bytes = databaseAtVersion(commonDir, 0);
  assert.throws(() => doctor.init(repo, { baseBranch: 'main', userDirectory: user, commonDir }), {
    message:
      `${dbPath(commonDir)} has database version 0; this gg reads version 1\n` +
      'gg init kept it untouched: move it aside and keep it, since it may hold Execution Records and shows what ' +
      'went wrong, then run gg init again to create a new one.',
  });
  assert.deepEqual(readFileSync(dbPath(commonDir)), bytes, 'the file is untouched');
  assert.deepEqual(readdirSync(join(commonDir, 'gg')), ['gg.db'], 'nothing is written beside it');
});

// The labels this repository's owner gates request, which the owner authorised creating before #613's hand-back (Q5 A);
// the three `asked` ones came with #771.
const OWNER_GATE_LABELS = [
  'gg:await:owner-questions',
  'gg:decide:owner-questions:answered',
  'gg:decide:owner-questions:asked',
  'gg:decide:owner-questions:replan',
  'gg:await:owner-fix',
  'gg:decide:owner-fix:apply',
  'gg:decide:owner-fix:asked',
  'gg:await:owner-review',
  'gg:decide:owner-review:apply',
  'gg:decide:owner-review:asked',
  'gg:decide:owner-review:accept',
];

// This repository's configuration began as gg init's output (#120) and adds its owner gates (#613), so it is no longer
// the example; gg doctor reports no Problem on it, warnings included (#613 Q5 A).
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("gg doctor reports no Problem on this repository's configuration once its owner gates' labels exist", async (t) => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const { user } = initRoots(t);
  mkdirSync(user, { recursive: true });
  writeFileSync(join(user, 'gg.json'), JSON.stringify(MACHINE_SETTINGS));
  const repoLabels = [...labels.STATE_NAMES.map(labels.labelsFor().state), ...OWNER_GATE_LABELS];
  const gh = github.createGh(fakeGh.fakeGh({ branch: 'b', ticket: 1, repoLabels }).gh);
  const { text, exitCode } = await doctor.doctor({
    config: config.loadSources(repoRoot, user),
    harnesses: HARNESSES,
    gh,
    cwd: repoRoot,
  });
  assert.equal(exitCode, 0, text);
  assert.match(text, /\n0 errors\n$/);
});

// The repository commits each Agent's harness, so gg init alone gives a Flow gg doctor accepts (ADR 0022).
test("the example's Agents name a harness", () => {
  const { agents } = JSON.parse(exampleSource.fixtureText('gg.json')) as { agents: unknown };
  assert.deepEqual(agents, {
    implementer: { persona: 'implementer.md', access: 'workspace-write', harness: 'claude' },
    reviewer: { persona: 'reviewer.md', access: 'read-only', harness: 'claude' },
    senior: { persona: 'implementer.md', access: 'workspace-write', harness: 'claude' },
  });
});

interface NamedTestsSource {
  procedures: Record<string, { tests?: string | { named?: string } }>;
  flows: Record<
    string,
    {
      ticket: {
        vertices: Record<string, { procedure?: string; inputs?: Record<string, { from: unknown; pick?: string }> }>;
      };
    }
  >;
}
// Each Vertex of the example whose Procedure frees the tests an input names, with that input: where a fix reads its
// test files.
function namedTestInputs() {
  const source = JSON.parse(exampleSource.fixtureText('gg.json')) as NamedTestsSource;
  return Object.entries(source.flows).flatMap(([flowName, flow]) =>
    Object.entries(flow.ticket.vertices).flatMap(([vertexName, vertex]) => {
      const tests = vertex.procedure === undefined ? undefined : source.procedures[vertex.procedure]?.tests;
      if (typeof tests !== 'object' || tests.named === undefined) return [];
      const input = vertex.inputs?.[tests.named.replace(/^inputs\./, '')];
      return [{ site: `${flowName}.${vertexName}`, from: [input?.from].flat(), pick: input?.pick }];
    }),
  );
}

// A fix may change only the test files its Findings name, each in a field of its own, not the file a Finding is in
// (#498, Q1 A).
test("every example Vertex that frees the tests the review Findings name picks each Finding's testFile", () => {
  const fromFindings = namedTestInputs().filter(({ from }) =>
    from.some((path) => typeof path === 'string' && path.endsWith('.response.findings')),
  );
  assert.deepEqual(
    fromFindings.map(({ site }) => site),
    ['default.implementer-fix', 'default.senior-dev'],
    'the sites are found',
  );
  assert.deepEqual(
    fromFindings.map(({ site, pick }) => [site, pick]),
    fromFindings.map(({ site }) => [site, 'testFile']),
  );
});

test("the example review schema's Finding requires a string testFile", () => {
  const findings = Object.entries(exampleSource.schemas()).flatMap(([name, schema]) => {
    const { properties } = schema as { properties: { findings?: { items: object } } };
    return properties.findings ? [[name, properties.findings.items] as const] : [];
  });
  assert.deepEqual(
    findings.map(([name]) => name),
    ['review.schema.json'],
  );
  const [, items] = findings[0]! as readonly [string, { properties: Record<string, unknown>; required: string[] }];
  assert.deepEqual(items.properties.testFile, { type: 'string' });
  assert.ok(items.required.includes('testFile'), JSON.stringify(items.required));
});
