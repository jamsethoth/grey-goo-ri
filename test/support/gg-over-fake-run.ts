// gg with the arguments it is given (run 15) through bin/gg.ts in a process of its own, on real git, the fake GitHub
// and the fake Harness, whose green edits a committed test. Its repository goes under the temp directory
// its caller names in TEMP and TMPDIR.
// The test runner also loads this file with no arguments, where it does nothing.
import type { TestContext } from 'node:test';
import * as ggMainOnFixture from './gg-main-on-fixture.ts';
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
  fixture.options.config.repository.commands = {
    test: `node -e "console.log('✖ adds two numbers (1ms)'); process.exit(1)"`,
  };
  await ggMainOnFixture.ggMain(fixture)(args);
}
