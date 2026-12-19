import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as realClis from '../../lib/harnesses/real-clis.ts';
import * as cliRecording from '../../scripts/cli-recording.ts';
import * as realCliStandIns from '../support/real-cli-stand-ins.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// PATH is an empty directory, not removed: on Windows a child given no PATH gets the parent's back, so a recorder
// whose --help check broke would reach the real codex or claude.
const emptyDirectory = mkdtempSync(join(tmpdir(), 'gg-no-cli-'));
const environment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')),
  PATH: emptyDirectory,
};
after(() => {
  rmSync(emptyDirectory, { recursive: true, force: true });
});

test('a child spawned under the environment sees only the empty PATH directory', () => {
  const result = spawnSync(process.execPath, ['-e', "process.stdout.write(process.env.PATH ?? '')"], {
    encoding: 'utf8',
    env: environment,
  });
  assert.equal(result.stdout, emptyDirectory);
});

// Each recorder's --help prints its usage alone and exits 2, before any CLI is called (#479, D14 A).
for (const recorder of ['record-codex', 'record-claude']) {
  test(`${recorder} --help prints the usage alone`, () => {
    const script = fileURLToPath(new URL(`../../scripts/${recorder}.ts`, import.meta.url));
    const result = spawnSync(process.execPath, [script, '--help'], {
      encoding: 'utf8',
      env: environment,
      timeout: 60_000,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, new RegExp(`^usage: node scripts/${recorder}\\.ts`));
  });
}

// `example` runs the pass alone: with another name, a recorder prints so and exits 2 before any CLI is called.
for (const recorder of ['record-codex', 'record-claude']) {
  test(`${recorder} example with another name prints that it records alone`, () => {
    const script = fileURLToPath(new URL(`../../scripts/${recorder}.ts`, import.meta.url));
    const result = spawnSync(process.execPath, [script, 'example', '--help'], {
      encoding: 'utf8',
      env: environment,
      timeout: 60_000,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, new RegExp(`^example records alone\\nusage: node scripts/${recorder}\\.ts`));
  });
}

// How each real CLI's start by name ended in the probe's lines, `started` for an exit 0, since a stand-in answers
// --version, by route.
const endsOf = (stdout: string) =>
  Object.fromEntries(
    [...stdout.matchAll(/^real-clis (\S+) (\S+): (\S+ \S+)/gm)].map(([, name, route, end]) => [
      `${name} ${route}`,
      end === 'exit 0' ? 'started' : 'not started',
    ]),
  );

// The test file each recorder's real-clis scenario runs (#743 Q2 A), run as the test-file Declared Command runs it,
// over stand-ins of the real CLIs, so the recording it makes on the real CLIs says what the guard stopped.
test("the recorders' real-clis probe starts each real CLI by name only when the call's PATH is not guarded", (t) => {
  realCliStandIns.standIns(t);
  const directory = tempDirectory.tempDirectory(t, 'gg real clis probe-');
  writeFileSync(join(directory, cliRecording.REAL_CLIS_PROBE.file), cliRecording.REAL_CLIS_PROBE.text);
  // The runner's own NODE_TEST_CONTEXT would make the probe's node --test run no file.
  const { NODE_TEST_CONTEXT: _runner, ...inherited } = process.env;
  const endsUnder = (access: string) => {
    const agent = { harness: 'claude', persona: 'recorder', model: null, effort: null, access };
    const guard = realClis.commandEnv({ agent, access, runDirectory: directory });
    realClis.placeStandIns({ agent, access, runDirectory: directory });
    const ran = spawnSync(process.execPath, ['--test', '--test-timeout=180000', cliRecording.REAL_CLIS_PROBE.file], {
      cwd: directory,
      env: { ...inherited, ...guard },
      encoding: 'utf8',
      timeout: 120_000,
    });
    return endsOf(ran.stdout);
  };
  const each = (end: string) =>
    Object.fromEntries(
      realCliStandIns.REAL_CLIS.flatMap((name) => [
        [`${name} no-shell`, end],
        [`${name} shell`, end],
      ]),
    );
  assert.deepEqual(
    { writer: endsUnder('workspace-write'), readOnly: endsUnder('read-only') },
    { writer: each('started'), readOnly: each('not started') },
  );
});
