import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as childExit from '../../support/child-exit.ts';
import * as exampleRun from '../../support/example-run.ts';
import * as golden from '../../support/golden.ts';
import * as repositoryFlow from '../../support/repository-flow-run.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));

// The gg-answer steps' command that reads a Ticket's Execution Record (#614 D1 A), run as a session runs it, on the
// fixture's State Database in place of the main checkout's.
function readRecord(t: TestContext, { commonDir }: Pick<golden.GoldenFixture, 'commonDir'>) {
  const steps = readFileSync(`${root}.agents/skills/gg-answer/SKILL.md`, 'utf8');
  const code = /^node --input-type=module -e "(.*)"\r?$/m.exec(steps)?.[1] ?? '';
  const filled = code
    .replace("'.git'", `'${commonDir.replaceAll('\\', '/')}'`)
    .replace('<ticket>', String(golden.TICKET));
  const child = spawn(process.execPath, ['--input-type=module', '-e', filled], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.signal.addEventListener('abort', () => child.kill());
  return childExit.exitOf(child);
}

test("the gg-answer steps' command prints the state and the Terminal Reason gg recorded", async (t) => {
  const response = { ...repositoryFlow.clarifyResponse([]), claim: 'blocked', reason: 'environment', diagnosis: 'No.' };
  const fixture = await repositoryFlow.repositoryFixture(t, {
    [exampleRun.call('clarify', 1, 'clarify')]: { files: {}, response },
  });
  await repositoryFlow.runAnswering(fixture, []);
  const { code, err, stdout } = await readRecord(t, fixture);
  assert.deepEqual({ code, err }, { code: 0, err: '' });
  assert.match(stdout ?? '', /^needs-human - The agent made a blocked Claim at clarify/);
});

// A fault's Terminal Reason leaves the error to its comment, which a stop after a resume may not post.
test("the gg-answer steps' command prints the error of a fault", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const { deps } = fixture.options;
  deps.exec = { ...deps.exec, runShell: () => Promise.reject(new Error('the suite broke')) };
  await repositoryFlow.runAnswering(fixture, []);
  const { stdout } = await readRecord(t, fixture);
  assert.match(stdout ?? '', /^fault - An unexpected fault .*the suite broke/s);
});
