import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// This repository's own Flow (.agents/gg/): Clarify probes in a copy of the worktree, its scratch directory (ADR 0039).
// How it is told to probe: a test file in its scratch directory, run there with `test-file`; never a probe file
// in the worktree (#672 Q3 D). No text says an Agent cannot delete one, since one that may write can (#724). The text
// is read as one line, since lines wrap. Each rule matches its own clause, not a neighbouring one.
const PROBE_RULES = {
  scratchDirectory: /\btest file in your scratch directory\b/i,
  testFile: /`test-file`/,
  noProbeInWorktree: /\bnever create a probe file in the worktree\b/i,
  forbidsEveryWrite: /\b(?:never|do not) modify files\b/i,
  saysNoneCanDelete: /\b(?:cannot|no agent can) delete\b/i,
};
const probeRules = (text: string) =>
  Object.fromEntries(Object.entries(PROBE_RULES).map(([rule, pattern]) => [rule, pattern.test(text)]));
const TOLD = {
  scratchDirectory: true,
  testFile: true,
  noProbeInWorktree: true,
  forbidsEveryWrite: false,
  saysNoneCanDelete: false,
};

test("Clarify's Brief tells it to probe in its scratch directory with test-file, never in the worktree", () => {
  assert.deepEqual(probeRules(repositoryFlow.text('clarify.md').replace(/\s+/g, ' ')), TOLD);
});

// Each file under `root` with its content, outside git's own directory.
const worktreeFiles = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter((path) => !path.split(/[\\/]/).includes('.git'))
    .map((path) => `${path}\n${readFileSync(join(root, path), 'utf8')}`)
    .sort();

test('a Clarify Visit that writes a probe in its scratch directory leaves the worktree unchanged', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const { run } = fixture.harness;
  const clarify = { scratch: '', before: [] as string[], after: [] as string[] };
  fixture.harness.run = async (sentCall, hooks) => {
    if (sentCall.vertex !== 'clarify') return run(sentCall, hooks);
    clarify.before = worktreeFiles(fixture.worktree);
    if (typeof sentCall.scratch === 'string') {
      clarify.scratch = sentCall.scratch;
      writeFileSync(join(sentCall.scratch, 'probe.test.mjs'), "import 'node:test';\n");
    }
    const done = await run(sentCall, hooks);
    clarify.after = worktreeFiles(fixture.worktree);
    return done;
  };
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.notEqual(clarify.scratch, '', 'Clarify is sent a scratch directory to write its probe in');
  assert.deepEqual(clarify.after, clarify.before, 'the worktree after the Clarify Visit');
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
});
