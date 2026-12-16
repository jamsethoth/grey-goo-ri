import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as childExit from '../support/child-exit.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const ggOverFakeGh = fileURLToPath(new URL('../support/gg-over-fake-gh.ts', import.meta.url));
const ggRun = fileURLToPath(new URL('../support/gg-over-fake-run.ts', import.meta.url));

test('gg run whose standard output loses its reader ends its Ticket as it would', async (t) => {
  const root = tempDirectory.tempDirectory(t, 'gg-closed-output-');
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root };
  const child = spawn(process.execPath, [ggRun, 'run', '15'], { stdio: ['ignore', 'pipe', 'pipe'], env });
  const exited = childExit.exitOf(child);
  let printed = '';
  child.stdout.on('data', (chunk: string) => {
    printed += chunk;
    if (printed.includes('green visit 1 started')) child.stdout.destroy();
  });

  const { code, err } = await exited;

  assert.equal(code, 2, err);
  const [runLog] = globSync('**/main/.git/gg/runs/*/run.log', { cwd: root });
  assert.match(readFileSync(join(root, runLog!), 'utf8'), /green integrity-violation.*\n.* #15 needs-human: .*\n$/);
  assert.deepEqual(
    globSync('**/wt/**/test/add.test.mjs', { cwd: root })
      .map((path) => readFileSync(join(root, path), 'utf8'))
      .filter((text) => text === '// edited'),
    [],
    'its violation rolled back',
  );
});

test('gg run whose standard error has no reader exits with the code of its refusal', async (t) => {
  const repo = tempDirectory.tempDirectory(t, 'gg-closed-output-');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const env = { ...process.env, GG_HOME: join(repo, 'gg-home') };
  execFileSync(process.execPath, [ggOverFakeGh, 'init', '--repo', repo], { env, timeout: 120_000 });
  // gg run refuses an Agent that names no harness with exit code 2.
  const file = join(repo, '.agents', 'gg', 'gg.json');
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll(/,\s*"harness": "\w+"/g, ''));
  const args = [ggOverFakeGh, 'run', '1', '--repo', repo];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], env });
  const exited = childExit.exitOf(child);
  child.stderr.destroy();

  assert.equal((await exited).code, 2, 'a gg that dies of its standard error exits 1');
});
