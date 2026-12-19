// The fake CLI child any Harness's medium tests launch (#480, Q3 A), over gg's real launch and a stand-in recording
// that is neither Claude's nor Codex's (test/fixtures/stand-in-cli/): its replay, the modes that leave the result out
// or hang, the transcript it writes where it is told, a command that is no model call, and what a model call's
// commands start of the real CLIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as cliReplay from '../../support/cli-replay.ts';
import * as processProbe from '../../support/process-probe.ts';
import * as realCliStandIns from '../../support/real-cli-stand-ins.ts';

const RECORDINGS = fileURLToPath(new URL('../../fixtures/stand-in-cli', import.meta.url));
const STAND_IN = { recordings: RECORDINGS, resultType: 'done' };
const SAID = [
  '{"type":"started","session":"stand-in-session-1"}',
  '{"type":"said","text":"working"}',
  '{"type":"done","answer":"heliotrope"}',
];

// A launch of the stand-in CLI over the fake, and the lines it printed.
async function launchOver(fake: cliReplay.FakeCli, changes: { args?: string[]; stallMs?: number } = {}) {
  const lines: string[] = [];
  const ended = await fake.launch({
    command: 'stand-in',
    args: changes.args ?? ['run', '--json'],
    cwd: fake.cwd,
    input: 'the prompt',
    wallMs: 60_000,
    ...(changes.stallMs !== undefined && { stallMs: changes.stallMs }),
    onLine: (line) => lines.push(line),
  });
  return { ended, lines };
}

test("the fake replays each model call's recording in turn, with its exit code and the files it changed", async (t) => {
  const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: ['said', 'refused'] });
  const first = await launchOver(fake);
  const second = await launchOver(fake, { args: ['run', 'again'] });
  assert.deepEqual(
    {
      first: { lines: first.lines, code: first.ended.code },
      second: { code: second.ended.code, lastLine: second.lines.at(-1) },
      made: existsSync(join(fake.cwd, 'made.txt')) ? readFileSync(join(fake.cwd, 'made.txt'), 'utf8') : null,
      calls: fake.calls().map(({ recording, argv, stdin }) => ({ recording, argv, stdin })),
    },
    {
      first: { lines: SAID, code: 0 },
      second: { code: 3, lastLine: '{"type":"refused","reason":"no key"}' },
      made: 'made by the stand-in\n',
      calls: [
        { recording: 'said', argv: ['run', '--json'], stdin: 'the prompt' },
        { recording: 'refused', argv: ['run', 'again'], stdin: 'the prompt' },
      ],
    },
  );
});

test('no-result leaves out the line of the result type', async (t) => {
  const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', mode: 'no-result' });
  const { ended, lines } = await launchOver(fake);
  assert.deepEqual({ lines, code: ended.code }, { lines: SAID.slice(0, 2), code: 0 });
});

test('a hang leaves out the result line and is ended by the stall clock', async (t) => {
  const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', mode: 'hang' });
  const { ended, lines } = await launchOver(fake, { stallMs: 1_000 });
  assert.deepEqual({ lines, timedOut: ended.timedOut }, { lines: SAID.slice(0, 2), timedOut: 'stall' });
});

test("a hang's clocks count from its last line, however slowly the fake starts", async (t) => {
  // Every mode of the fake that hangs (FakeCliOptions.mode).
  const hangs = ['hang', 'hang-no-transcript'];
  const ended = [];
  for (const mode of hangs) {
    const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', mode });
    const launched = await launchOver(fake, { stallMs: 1 });
    ended.push({ mode, lines: launched.lines, timedOut: launched.ended.timedOut });
  }
  assert.deepEqual(
    ended,
    hangs.map((mode) => ({ mode, lines: SAID.slice(0, 2), timedOut: 'stall' })),
  );
});

test('the fake writes the transcript where it is told, from the file it is told', async (t) => {
  const fake = cliReplay.fakeCli(t, {
    ...STAND_IN,
    scenario: 'said',
    transcript: ({ recording, home }) => ({
      path: join(home, 'sessions', 'stand-in.jsonl'),
      from: `${recording}.jsonl`,
    }),
  });
  await launchOver(fake);
  const transcript = join(fake.home, 'sessions', 'stand-in.jsonl');
  assert.equal(existsSync(transcript) ? readFileSync(transcript, 'utf8') : null, `${SAID.join('\n')}\n`);
});

test('a command that is no model call prints its recorded answer and replays nothing', async (t) => {
  const fake = cliReplay.fakeCli(t, {
    ...STAND_IN,
    scenario: 'said',
    commands: [{ argv: ['--version'], stdout: 'stand-in 1.0.0\n', exitCode: 0 }],
  });
  const { ended, lines } = await launchOver(fake, { args: ['--version'] });
  assert.deepEqual(
    { lines, code: ended.code, calls: fake.calls().length },
    { lines: ['stand-in 1.0.0'], code: 0, calls: 0 },
  );
});

// #743: what a model call's commands start of the real CLIs by name, typed and from a test file, under the CLI's own
// PATH and under the one a -c key of the CLI's setting for its commands' environment gives them, dotted or as a table.
test("starts says which real CLIs a model call's commands start, under the PATH the CLI gives them", async (t) => {
  realCliStandIns.standIns(t);
  const nodeOnly = JSON.stringify(dirname(process.execPath));
  const key = 'stand_in.command_env';
  const env = () => ({ FAKE_CLI_COMMAND_ENV: key });
  const found = [];
  for (const setting of [[], ['-c', `${key}.PATH=${nodeOnly}`], ['-c', `${key}={PATH=${nodeOnly}}`]]) {
    const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', starts: true, env });
    await launchOver(fake, { args: ['run', ...setting] });
    const starts = fake.starts();
    found.push(starts && { typed: starts.typed, testFile: starts.testFile });
  }
  const each = (outcome: string) => ({ claude: outcome, codex: outcome, gh: outcome });
  const unreached = { typed: each('not started'), testFile: each('not started') };
  assert.deepEqual(found, [{ typed: each('started'), testFile: each('started') }, unreached, unreached]);
});

test('garbage sends a line that is not JSON after the first line', async (t) => {
  const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', mode: 'garbage' });
  const { ended, lines } = await launchOver(fake);
  assert.deepEqual({ lines, code: ended.code }, { lines: [SAID[0], 'not a JSON line', ...SAID.slice(1)], code: 0 });
});

// Loaded into each process of the fake: a helper loses the timer that keeps it, so it ends by itself once its command
// has written its pid, as no helper the Codex launcher cases run does.
const HELPER_ENDS = `if (process.env.FAKE_CLI_ROLE === 'helper') {
  const later = globalThis.setTimeout;
  globalThis.setTimeout = (run, ms, ...rest) => (ms === 600000 ? undefined : later(run, ms, ...rest));
}
`;

// The Codex launcher cases read no exit file as the helper staying (#483 D3 A), so a helper that ends by itself must
// write one, through the env the fixture passes and the path it returns; the call is cancelled once it has.
test('a helper that ends by itself writes its exit file', async (t) => {
  let preload = '';
  const env = () => ({ NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
  const fake = cliReplay.fakeCli(t, { ...STAND_IN, scenario: 'said', mode: 'hang', orphan: true, helper: [], env });
  preload = join(fake.directory, 'helper ends.mjs');
  writeFileSync(preload, HELPER_ENDS);
  const controller = new AbortController();
  const abort = () => controller.abort();
  void processProbe.waitFor(() => existsSync(fake.helperExitFile), t.signal).then(abort, abort);
  const ended = await fake.launch({
    command: 'stand-in',
    args: ['run', '--json'],
    cwd: fake.cwd,
    input: 'the prompt',
    wallMs: 60_000,
    signal: controller.signal,
    onLine: () => {},
  });
  assert.deepEqual(
    { exitFile: existsSync(fake.helperExitFile), timedOut: ended.timedOut },
    { exitFile: true, timedOut: null },
  );
});
