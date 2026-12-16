// gg with the arguments it is given (run 15) through bin/gg.ts in a process of its own, on real git, the fake GitHub
// and the fake Harness, whose green edits a committed test. Its repository goes under the temp directory
// its caller names in TEMP and TMPDIR.
// The test runner also loads this file with no arguments, where it does nothing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import * as gg from '../../bin/gg.ts';
import * as golden from './golden.ts';
import * as goldenRun from './golden-run.ts';
import * as keys from './keys.ts';
import * as runFixture from './run-fixture.ts';

const args = process.argv.slice(2);
if (args.length > 0) {
  const editsATest = goldenRun.greenWrites({ 'lib/add.mjs': goldenRun.RIGHT_ADD, 'test/add.test.mjs': '// edited' });
  const responses = {
    ...structuredClone(golden.firstVisitResponses),
    [keys.responseKey({ vertex: 'green', visit: 1, action: 'green' })]: editsATest,
  } as golden.GoldenOptions['responses'];
  // The caller removes the directory once this process has ended.
  const fixture = runFixture.fixture({ after: () => {} } as unknown as TestContext, { git: 'real', responses });
  const { repository, user, repositoryFile, userFile, files } = fixture.options.config;
  repository.commands = { test: `node -e "console.log('✖ adds two numbers (1ms)'); process.exit(1)"` };
  const named = Object.entries(files.repository as Record<string, { bytes: string }>);
  const written = [
    [repositoryFile, JSON.stringify(repository)],
    [userFile, JSON.stringify(user)],
    ...named.map(([name, { bytes }]) => [join(dirname(repositoryFile), name), bytes]),
  ] as [string, string][];
  for (const [path, text] of written) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  process.env.GG_HOME = dirname(userFile);
  await gg.main([...args, '--repo', fixture.mainRoot], fixture.options.deps.gh!, {
    fake: fixture.harness as unknown as Record<string, unknown>,
  });
}
