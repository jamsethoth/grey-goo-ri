// An Agent CLI as a Harness launches it, replaying one recorded call (FAKE_CLI_RECORDING.jsonl) on stdout, with the
// recording's exit code; a command whose argv FAKE_CLI_COMMANDS holds prints its recorded answer instead, its
// stderr too (test/support/cli-replay.ts, #480). A model call reads its stdin to the end first, writes what it
// received (argv and stdin) to FAKE_CLI_RECEIVED and its own pid to FAKE_CLI_PID, and copies FAKE_CLI_TRANSCRIPT_FROM
// to FAKE_CLI_TRANSCRIPT when it is given one. Before its output it writes into its working directory each file the
// recorded call changed (`changes`: path to content, null for one it deleted), so gg finds the tree as the call left
// it. FAKE_CLI_MODE changes the replay: `no-result` leaves out each line whose `type` is FAKE_CLI_RESULT_TYPE,
// `garbage` sends a line that is not JSON after the first line, `hang` leaves out the result line and then outlives
// any case, so only a kill ends it, `hang-no-transcript` hangs as `hang` does (its launcher gives it no transcript),
// and `signal` leaves out the result line and then ends itself with SIGTERM; a hang writes its pid to FAKE_CLI_SENT
// once its lines are sent, which its launcher's clocks wait for. FAKE_CLI_STDERR is written to stderr
// first. FAKE_CLI_ORPHAN starts a descendant before the replay, through a middle process that exits once the
// descendant has written its pid to that file, so the descendant is an orphan the CLI left: detached on Windows, which
// keeps it out of the job libuv gives node's children; elsewhere in the CLI's process group, as a CLI's own children
// are. With FAKE_CLI_HELPER (a JSON argv) the descendant starts instead under a helper, a re-run of this script with
// those arguments that writes its pid to FAKE_CLI_HELPER_PID (and, ending by itself, its exit to FAKE_CLI_HELPER_EXIT)
// and stays, as a CLI's sandbox helper stays while the command it started runs (#483 Q1 A); the CLI waits for the
// descendant's pid before its replay. Its tests copy it alone to a directory whose path holds spaces, so it imports
// nothing. The test runner also loads this file with no FAKE_CLI_RECORDING, where it does nothing.
// With FAKE_CLI_STARTS a model call, before its replay, tries to start each name FAKE_CLI_STARTS_NAMES lists (the real
// CLIs) the two ways an Agent's commands can (#743): typed, through a shell, and from a test file the test-file
// Declared Command runs, a re-run of this script under node --test in role `starts`, which writes what it saw to
// FAKE_CLI_STARTS_OUT. It writes to FAKE_CLI_STARTS whether each started, and the environment the commands got.
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// As test/support/child-scripts.ts's LIVES_MS: longer than any case.
const LIVES_MS = 600_000;

const role = process.env.FAKE_CLI_ROLE;
const orphanFile = process.env.FAKE_CLI_ORPHAN;
const { FAKE_CLI_HELPER: helperArgs, FAKE_CLI_HELPER_PID: helperFile, FAKE_CLI_HELPER_EXIT: helperExit } = process.env;
const recording = process.env.FAKE_CLI_RECORDING;
const answered = commandAnswer(process.env.FAKE_CLI_COMMANDS);
if (role === 'starts' && process.env.FAKE_CLI_STARTS_OUT)
  writeFileSync(process.env.FAKE_CLI_STARTS_OUT, JSON.stringify(startsByName(false, process.env)));
else if (role === 'orphan' && orphanFile) {
  writeFileSync(orphanFile, String(process.pid));
  setTimeout(() => {}, LIVES_MS);
} else if (role === 'helper' && orphanFile && helperFile) {
  writeFileSync(helperFile, String(process.pid));
  // A helper that ends by itself says so; one a cleanup kills cannot, so no exit file means it stayed until cleanup.
  if (helperExit) process.on('exit', () => writeFileSync(helperExit, String(process.pid)));
  startOrphan(orphanFile);
  setTimeout(() => {}, LIVES_MS);
} else if (role === 'middle' && orphanFile) startOrphan(orphanFile);
else if (answered) {
  if (answered.stderr) process.stderr.write(answered.stderr);
  process.stdout.write(answered.stdout);
  process.exitCode = answered.exitCode;
} else if (recording) await replay(recording, process.env.FAKE_CLI_MODE ?? 'replay');

// The recorded answer to this argv, when it is a command that is no model call.
function commandAnswer(commandsPath: string | undefined) {
  if (!commandsPath) return undefined;
  const asked = JSON.stringify(process.argv.slice(2));
  const answers = JSON.parse(readFileSync(commandsPath, 'utf8')) as {
    argv: string[];
    stdout: string;
    stderr?: string;
    exitCode: number;
  }[];
  return answers.find(({ argv }) => JSON.stringify(argv) === asked);
}

function pidWritten(pidFile: string) {
  return existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8')) > 0;
}

// This script re-run in `role` with `args`, detached on Windows so it outlives the process that started it.
function startDetached(role: string, args: string[] = []) {
  spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    detached: process.platform === 'win32',
    stdio: 'ignore',
    env: { ...process.env, FAKE_CLI_ROLE: role },
  }).unref();
}

function startOrphan(pidFile: string) {
  startDetached('orphan');
  const written = setInterval(() => {
    if (pidWritten(pidFile)) clearInterval(written);
  }, 20);
}

async function startUnderHelper(pidFile: string, args: string[]) {
  startDetached('helper', args);
  while (!pidWritten(pidFile)) await new Promise((resolve) => setTimeout(resolve, 20));
}

// Each file the recorded call changed, written into the working directory as the call left it.
function writeChanges(changes: Record<string, string | null>) {
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) rmSync(path, { force: true });
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
}

// A stand-in of a real CLI is node, so `--version` prints node's version only when one of them started.
function startedOf(ran: SpawnSyncReturns<string>) {
  return ran.stdout?.trim() === process.version ? 'started' : 'not started';
}

// Whether each name FAKE_CLI_STARTS_NAMES lists started, through a shell as a typed command, or with none as a test
// file's spawn: the shell is the route under test, so AGENTS.md's no-shell rule is set aside on purpose. A
// declaration, since role `starts` calls it before the module's constants are set.
function startsByName(shell: boolean, env: NodeJS.ProcessEnv) {
  const options = { shell, env, encoding: 'utf8' as const, timeout: 60_000 };
  return Object.fromEntries(
    (JSON.parse(process.env.FAKE_CLI_STARTS_NAMES ?? '[]') as string[]).map((name) => [
      name,
      startedOf(shell ? spawnSync(`${name} --version`, options) : spawnSync(name, ['--version'], options)),
    ]),
  );
}

// A variable set, replacing any of the same name in another case, since Windows' names ignore case.
function setVariable(env: NodeJS.ProcessEnv, name: string, value: string) {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
  env[name] = value;
}

// A declaration, as the replay, which the module awaits before its later constants are set, calls it.
function escaped(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The environment an Agent's command gets: the CLI's own, with the variables put over it by each -c key that
// FAKE_CLI_COMMAND_ENV names, the CLI's setting for its commands' environment, dotted (`<key>.PATH="..."`) or as an
// inline table (`<key>={PATH="..."}`). The test runner's NODE_TEST_CONTEXT, which no real CLI has, would make the test
// file's node --test run no file.
function commandEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const key = process.env.FAKE_CLI_COMMAND_ENV;
  if (!key) return env;
  const argv = process.argv.slice(2);
  for (const override of argv.filter((_arg, index) => argv[index - 1] === '-c')) {
    const dotted = new RegExp(`^${escaped(key)}\\.("?)([A-Za-z_]\\w*)\\1=(".*")$`, 's').exec(override);
    if (dotted) setVariable(env, dotted[2]!, JSON.parse(dotted[3]!) as string);
    const table = new RegExp(`^${escaped(key)}=\\{(.*)\\}$`, 's').exec(override)?.[1] ?? '';
    for (const [, name, value] of table.matchAll(/"?([A-Za-z_]\w*)"?\s*=\s*("(?:[^"\\]|\\.)*")/g))
      setVariable(env, name!, JSON.parse(value!) as string);
  }
  return env;
}

// What an Agent's commands start of the real CLIs, typed and from a test file run as the test-file Declared Command
// runs it (`node --test --test-timeout=180000`, .agents/gg/gg.json), null when that test file did not run. Typed
// through a shell, as an Agent's command is, so `node` is found on the guarded PATH: AGENTS.md's no-shell rule aside.
function writeStarts(startsFile: string) {
  const env = commandEnv();
  const testFileStarts = join(dirname(startsFile), 'test file starts.json');
  rmSync(testFileStarts, { force: true });
  spawnSync(`node --test --test-timeout=180000 "${fileURLToPath(import.meta.url)}"`, {
    shell: true,
    env: { ...env, FAKE_CLI_ROLE: 'starts', FAKE_CLI_STARTS_OUT: testFileStarts },
    stdio: 'ignore',
    timeout: 120_000,
  });
  const testFile = existsSync(testFileStarts) ? (JSON.parse(readFileSync(testFileStarts, 'utf8')) as unknown) : null;
  writeFileSync(startsFile, JSON.stringify({ typed: startsByName(true, env), testFile, env }));
}

async function replay(recordingPath: string, mode: string) {
  let stdin = '';
  for await (const chunk of process.stdin) stdin += String(chunk);
  const received = process.env.FAKE_CLI_RECEIVED;
  if (received) writeFileSync(received, JSON.stringify({ argv: process.argv.slice(2), stdin }));
  if (process.env.FAKE_CLI_STARTS) writeStarts(process.env.FAKE_CLI_STARTS);
  if (process.env.FAKE_CLI_PID) writeFileSync(process.env.FAKE_CLI_PID, String(process.pid));
  if (process.env.FAKE_CLI_STDERR) process.stderr.write(`${process.env.FAKE_CLI_STDERR}\n`);
  if (orphanFile && helperArgs) await startUnderHelper(orphanFile, JSON.parse(helperArgs) as string[]);
  else if (orphanFile) {
    spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: 'ignore',
      env: { ...process.env, FAKE_CLI_ROLE: 'middle' },
    });
  }
  const lines = readFileSync(`${recordingPath}.jsonl`, 'utf8').split('\n').filter(Boolean);
  const { exitCode, changes = {} } = JSON.parse(readFileSync(`${recordingPath}.json`, 'utf8')) as {
    exitCode: number;
    changes?: Record<string, string | null>;
  };
  writeChanges(changes);
  const { FAKE_CLI_TRANSCRIPT: transcript, FAKE_CLI_TRANSCRIPT_FROM: from } = process.env;
  if (transcript && from) {
    mkdirSync(dirname(transcript), { recursive: true });
    copyFileSync(from, transcript);
  }
  const resultType = process.env.FAKE_CLI_RESULT_TYPE;
  const noResult = lines.filter((line) => (JSON.parse(line) as { type: string }).type !== resultType);
  const sent = {
    replay: lines,
    'no-result': noResult,
    garbage: [lines[0], 'not a JSON line', ...lines.slice(1)],
    hang: noResult,
    'hang-no-transcript': noResult,
    signal: noResult,
  }[mode];
  if (!sent) throw new Error(`the fake CLI has no mode ${mode}`);
  process.stdout.write(sent.map((line) => `${line}\n`).join(''), () => {
    if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
    else if (mode.startsWith('hang') && process.env.FAKE_CLI_SENT)
      writeFileSync(process.env.FAKE_CLI_SENT, String(process.pid));
  });
  if (mode.startsWith('hang')) setTimeout(() => {}, LIVES_MS);
  else if (mode !== 'signal') process.exitCode = exitCode;
}
