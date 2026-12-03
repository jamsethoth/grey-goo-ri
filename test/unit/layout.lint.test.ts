import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

const root = fileURLToPath(new URL('../..', import.meta.url));

// A sample path such as lib/sample.ts is outside tsconfig.json's program, so these cases lint without types, and
// without gg's typed rules, as layout.test.ts's do.
const eslint = new ESLint({
  cwd: root,
  overrideConfig: [
    { files: ['**/*.ts'], ...tseslint.configs.disableTypeChecked },
    { rules: { 'gg/no-map-to-json': 'off', 'gg/no-json-parse-assertion': 'off' } },
  ],
});
const lintFindings = async (filePath: string, text: string) => {
  const [result] = await eslint.lintText(text, { filePath });
  return result.messages.map((message) => message.ruleId);
};

// throwIfNoEntry suppresses only a missing path: one gg cannot read still throws, so a PATH entry or --repo read with
// it fails on an unreachable share. lib/path-entry.ts reads an entry without it (#548).
test('lint fails throwIfNoEntry in lib, bin and scripts', async () => {
  const text =
    "import { lstatSync } from 'node:fs';\n\nexport const entry = lstatSync('x', { throwIfNoEntry: false });\n";
  for (const filePath of ['lib/sample.ts', 'lib/harnesses/sample.ts', 'bin/sample.ts', 'scripts/sample.ts'])
    assert.deepEqual(await lintFindings(filePath, text), ['no-restricted-syntax'], filePath);
});

// The option's name, wherever it is written: a quoted key fails the format check, but these pass it.
test('lint fails throwIfNoEntry as a computed key, a member assignment or a template string', async () => {
  const forms = {
    computed:
      "import { lstatSync } from 'node:fs';\n\nexport const entry = lstatSync('x', { ['throwIfNoEntry']: false });\n",
    member: 'export const quiet = (options: Record<string, boolean>) => {\n  options.throwIfNoEntry = false;\n};\n',
    templateKey:
      "import { lstatSync } from 'node:fs';\n\nexport const entry = lstatSync('x', { [`throwIfNoEntry`]: false });\n",
    templateMember:
      'export const quiet = (options: Record<string, boolean>) => {\n  options[`throwIfNoEntry`] = false;\n};\n',
  };
  for (const [form, text] of Object.entries(forms))
    assert.deepEqual(await lintFindings('lib/sample.ts', text), ['no-restricted-syntax'], form);
});

// Every case takes the suite's one limit, which scripts/run-suite.ts passes as --test-timeout (#600, D5 A).
test('lint fails a timeout written in a case or hook call, the shared value too', async () => {
  const forms = {
    test: "import { test } from 'node:test';\n\ntest('x', { timeout: 50 }, () => {});\n",
    it: "import { it } from 'node:test';\n\nit('x', { timeout: 50 }, () => {});\n",
    describe: "import { describe } from 'node:test';\n\ndescribe('x', { timeout: 50 }, () => {});\n",
    suite: "import { suite } from 'node:test';\n\nsuite('x', { timeout: 50 }, () => {});\n",
    'test.skip': "import { test } from 'node:test';\n\ntest.skip('x', { timeout: 50 }, () => {});\n",
    't.test':
      "import { test } from 'node:test';\n\n" +
      "test('x', async (t) => {\n  await t.test('y', { timeout: 50 }, () => {});\n});\n",
    before: "import { before } from 'node:test';\n\nbefore(() => {}, { timeout: 50 });\n",
    beforeEach: "import { beforeEach } from 'node:test';\n\nbeforeEach(() => {}, { timeout: 50 });\n",
    'the shared value': "import { test } from 'node:test';\n\ntest('x', { timeout: 900_000 }, () => {});\n",
    'a cast': "import { test } from 'node:test';\n\ntest('x', { timeout: 50 } as object, () => {});\n",
    'a conditional':
      "import { test } from 'node:test';\n\ntest('x', process.env.CI ? { timeout: 50 } : {}, () => {});\n",
  };
  for (const [form, text] of Object.entries(forms))
    assert.deepEqual(await lintFindings('test/unit/sample.test.ts', text), ['no-restricted-syntax'], form);
});

test('lint passes a child process limit, retry data and a case with no options', async () => {
  const forms = {
    // A unit file may not import child_process (layout.test.ts), so the call takes spawnSync as a parameter.
    spawnSync:
      'export const run = (spawnSync: (command: string, options: { timeout: number }) => void) =>\n' +
      "  spawnSync('node', { timeout: 50 });\n",
    retryData: 'export const RETRY = { timeout: 3 };\n',
    plain: "import { after, test } from 'node:test';\n\ntest('x', () => {});\nafter(() => {});\n",
    'a limit in a case body':
      'export const run = (\n  test: (name: string, body: () => void) => void,\n' +
      '  spawnSync: (command: string, options: { timeout: number }) => void,\n' +
      ") => test('x', () => spawnSync('node', { timeout: 50 }));\n",
  };
  for (const [form, text] of Object.entries(forms))
    assert.deepEqual(await lintFindings('test/unit/sample.test.ts', text), [], form);
});
