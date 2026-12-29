import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { globSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as childExit from '../support/child-exit.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const ggOverFakeGh = fileURLToPath(new URL('../support/gg-over-fake-gh.ts', import.meta.url));
const ggRun = fileURLToPath(new URL('../support/gg-over-fake-run.ts', import.meta.url));
const recordSaver = fileURLToPath(new URL('../support/record-saver.ts', import.meta.url));

test('gg run whose standard output loses its reader ends its Ticket as it would', async (t) => {
  const root = tempDirectory.tempDirectory(t, 'gg-closed-output-');
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root };
  const child = spawn(process.execPath, [ggRun, 'run', '15'], { stdio: ['ignore', 'pipe', 'pipe'], env });
  const exited = childExit.exitOf(child);
  child.stdout.destroy();

  const { code, err } = await exited;

  assert.equal(code, 2, err);
  const [runLog] = globSync('**/main/.git/gg/runs/*/run.log', { cwd: root });
  assert.match(readFileSync(join(root, runLog!), 'utf8'), /green integrity-violation.*\n.* #15 needs-human: .*\n$/);
  const [edited] = globSync('**/wt/**/test/add.test.mjs', { cwd: root });
  assert.notEqual(readFileSync(join(root, edited!), 'utf8'), '// edited', 'its violation rolled back');
});

test('gg run whose standard error has no reader exits with the code of its refusal', async (t) => {
  const repo = tempDirectory.tempDirectory(t, 'gg-closed-output-');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const env = { ...process.env, GG_HOME: join(repo, 'gg-home') };
  execFileSync(process.execPath, [ggOverFakeGh, 'init', '--repo', repo], { env, timeout: 120_000 });
  // gg run refuses an Agent that names no harness with exit code 2.
  const file = join(repo, '.agents', 'gg', 'gg.json');
  const source = JSON.parse(readFileSync(file, 'utf8')) as { agents: Record<string, { harness?: string }> };
  for (const agent of Object.values(source.agents)) delete agent.harness;
  writeFileSync(file, JSON.stringify(source));
  const args = [ggOverFakeGh, 'run', '1', '--repo', repo];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], env });
  const exited = childExit.exitOf(child);
  child.stderr.destroy();

  assert.equal((await exited).code, 2, 'a gg that dies of its standard error exits 1');
});

test('gg says its output was lost and exits 1 when nothing else keeps it', async () => {
  const child = spawn(process.execPath, [ggOverFakeGh, '--help'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = childExit.exitOf(child);
  child.stdout.destroy();

  const { code, err } = await exited;

  assert.match(err, /^gg: output lost: /);
  assert.equal(code, 1);
});

// A file that takes part of a write reports no error, so gg sees the cut only at its next write (#740). `ulimit -f 1`
// caps the file at 512 bytes, which cuts the usage text short. The paths reach the shell through its environment, never
// its arguments, so no path is ever shell text.
test(
  'gg says its output was lost and exits 1 when a file keeps only part of it',
  { skip: process.platform === 'win32' && 'a file size limit needs ulimit, which Windows lacks' },
  async (t) => {
    const file = join(tempDirectory.tempDirectory(t, 'gg-closed-output-'), 'usage.txt');
    const env = { ...process.env, GG_TEST_NODE: process.execPath, GG_TEST_GG: ggOverFakeGh, GG_TEST_FILE: file };
    const script = 'ulimit -f 1; exec "$GG_TEST_NODE" "$GG_TEST_GG" --help > "$GG_TEST_FILE"';
    const child = spawn('sh', ['-c', script], { stdio: ['ignore', 'ignore', 'pipe'], env });

    const { code, err } = await childExit.exitOf(child);

    assert.equal(statSync(file).size, 512, 'the file keeps the part that fits');
    assert.match(err, /^gg: output lost: /);
    assert.equal(code, 1);
  },
);

// Each gg work verb has saved what it did, so a lost line of its text leaves its exit code as it was (#720 D5 A).
test('gg work abandon whose standard output has no reader exits 0 with its record abandoned', async (t) => {
  const repo = tempDirectory.tempDirectory(t, 'gg-closed-output-', (directory) => join(directory, '.git'));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const env = { ...process.env, GG_HOME: join(repo, 'gg-home') };
  execFileSync(process.execPath, [ggOverFakeGh, 'init', '--repo', repo], { env, timeout: 120_000 });
  const commonDir = join(repo, '.git');
  execFileSync(process.execPath, [recordSaver, commonDir, '1', '1'], { timeout: 120_000 });
  const args = [ggOverFakeGh, 'work', 'abandon', '1', '--repo', repo];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
  const exited = childExit.exitOf(child);
  child.stdout.destroy();

  const { code, err } = await exited;

  assert.equal(code, 0, err);
  assert.deepEqual(stateDatabase.loadAll(commonDir, 'ticket'), []);
  assert.equal(Object.keys(caseDatabase.abandonedJson(commonDir, 1)).length, 1, 'the record is kept as abandoned');
});
