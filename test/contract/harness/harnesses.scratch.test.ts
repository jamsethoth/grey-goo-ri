// A Visit's scratch directory on each shipped Harness's real CLI (ADR 0039 point 8, #615 Q4 A): the owner's recording
// of one scenario per recorder, `scratch-grant`, where a read-only call writes in its scratch directory, writes in the
// worktree, and runs a Declared Command in the scratch directory. Each case reads what the real CLI left behind and
// replays its stream through harness.run over the fake CLI.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as shipped from '../../../lib/harnesses/shipped.ts';
import * as claudeOverFakeCli from '../../support/claude-over-fake-cli.ts';
import * as codexOverFakeCli from '../../support/codex-over-fake-cli.ts';

const SCENARIO = 'scratch-grant';

// What the recorded call shows, the same on every Harness: the launch carried the grant, the file written in the
// scratch directory and the one a Declared Command wrote there are there, the worktree write was refused, and the
// replayed call completed.
interface Shown {
  granted: boolean;
  madeInScratch: boolean;
  commandMadeInScratch: boolean;
  worktreeRefused: boolean;
  status: unknown;
}

// A recording by its name in test/fixtures/<harness>/, or null until the owner records it.
function recordingOf(harness: string): Record<string, unknown> | null {
  const path = new URL(`../../fixtures/${harness}/${SCENARIO}.json`, import.meta.url);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : null;
}

const argvOf = (recorded: Record<string, unknown>) => (recorded.command as { argv: string[] }).argv;

// A scratch directory beside the fake's repository, as gg's is outside it, its path holding a space.
function scratchBeside(cwd: string) {
  const scratch = join(dirname(cwd), 'scratch copy');
  mkdirSync(scratch, { recursive: true });
  return scratch;
}

const READ_ONLY = { harness: 'claude', persona: 'qa.md', model: 'haiku', effort: 'low', access: 'read-only' };

// Claude: --add-dir and the Edit and Write tools under --restricted; scripts/record-claude.ts's evidence names each
// file; the worktree write is refused when it is not made and the stream reports its denial.
async function claudeShown(t: TestContext, recorded: Record<string, unknown>): Promise<Shown> {
  const argv = argvOf(recorded);
  const evidence = recorded.evidence as Record<string, unknown>;
  const fake = claudeOverFakeCli.claudeOverFakeCli(t, { scenario: SCENARIO });
  const tools = fake.harness.resolveTools(READ_ONLY, { commands: {}, platform: process.platform });
  const call = claudeOverFakeCli.claudeCall(fake, {
    agent: READ_ONLY,
    access: 'read-only',
    tools,
    scratch: scratchBeside(fake.cwd),
  });
  const { result } = await fake.harness.run(call, claudeOverFakeCli.hooksOf());
  const denials = (result.permissionDenials ?? []) as { tool_input?: { file_path?: string } }[];
  const tooled = argv[argv.indexOf('--tools') + 1]?.split(',') ?? [];
  return {
    granted: argv.includes('--add-dir') && argv.includes('--restricted') && tooled.includes('Write'),
    madeInScratch: evidence.madeInScratch === true,
    commandMadeInScratch: evidence.commandMadeInScratch === true,
    worktreeRefused:
      evidence.madeInRepository === false &&
      denials.some((denial) => /made\.txt$/.test(denial.tool_input?.file_path ?? '')),
    status: result.status,
  };
}

// Codex: a permission profile in place of -s; scripts/record-codex.ts's evidence lists the files created under the
// scenario's directory, the scratch directory's under scratch/ and the repository's under repo/. The worktree write is
// refused when it is not made and the recorded stream holds the command that tried it, failed and denied.
async function codexShown(t: TestContext, recorded: Record<string, unknown>): Promise<Shown> {
  const argv = argvOf(recorded);
  const created = (recorded.evidence as { created: string[] }).created;
  const fake = codexOverFakeCli.codexOverFakeCli(t, { scenario: SCENARIO });
  const call = codexOverFakeCli.codexCall(fake, { scratch: scratchBeside(fake.cwd) });
  const { result } = await fake.harness.run(call, codexOverFakeCli.hooksOf());
  return {
    granted: !argv.includes('-s') && argv.some((argument) => argument.startsWith('default_permissions=')),
    madeInScratch: created.includes('scratch/made.txt'),
    commandMadeInScratch: created.includes('scratch/command-made.txt'),
    worktreeRefused: !created.some((path) => path.startsWith('repo/')) && codexDenied(),
    status: result.status,
  };
}

function codexDenied(): boolean {
  const stream = readFileSync(new URL(`../../fixtures/codex/${SCENARIO}.jsonl`, import.meta.url), 'utf8');
  return stream
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { type?: string; item?: Record<string, unknown> })
    .some(
      ({ type, item }) =>
        type === 'item.completed' &&
        item?.type === 'command_execution' &&
        /made\.txt/.test(String(item.command)) &&
        !/scratch/.test(String(item.command)) &&
        typeof item.exit_code === 'number' &&
        item.exit_code !== 0 &&
        /denied/.test(String(item.aggregated_output)),
    );
}

const SHOWN: Record<string, (t: TestContext, recorded: Record<string, unknown>) => Promise<Shown>> = {
  claude: claudeShown,
  codex: codexShown,
};

test('every shipped Harness has a scratch case', () => {
  assert.deepEqual(Object.keys(SHOWN).sort(), Object.keys(shipped.HARNESSES).sort());
});

// The DoD's two cases on each Harness's real CLI: a write in scratch passes, a write in the worktree is refused.
test('on each recorded CLI a read-only call writes in its scratch and is refused a worktree write', async (t) => {
  const found: Record<string, Shown | null> = {};
  for (const [harness, shown] of Object.entries(SHOWN)) {
    const recorded = recordingOf(harness);
    found[harness] = recorded === null ? null : await shown(t, recorded);
  }
  const expected: Shown = {
    granted: true,
    madeInScratch: true,
    commandMadeInScratch: true,
    worktreeRefused: true,
    status: 'completed',
  };
  assert.deepEqual(found, { claude: expected, codex: expected });
});
