// lib/exec.ts's contract on Windows: runShell runs a line as cmd.exe reads it and gives cmd.exe's own exit code, with
// nothing added to the line. So gg cannot tell a command that does not exist from one that exits with 1 (#659).
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as childScripts from '../../support/child-scripts.ts';
import * as options from '../../support/shell-case-options.ts';
import * as timedOutShell from '../../support/timed-out-shell.ts';

const { nodeCommand } = childScripts;
const { noClock, shellOptions } = timedOutShell;

const exits = (t: TestContext, code: number) => nodeCommand(t, childScripts.PRINTS_LINE, 'ran', String(code));
// Each exit code is the one `cmd.exe /d /s /c` gives the line. rd fails with 2 and leaves the error level at 0.
const LINES: [string, (t: TestContext) => string, number][] = [
  ['a command that does not exist', () => 'gg-no-such-command --flag', 1],
  ['a program that exits with 1', (t) => exits(t, 1), 1],
  ['a failing program before &&', (t) => `${exits(t, 3)} && echo next`, 3],
  ['an echo of text in parentheses', () => 'echo (a)', 0],
  ['an echo of a closing parenthesis', () => 'echo a)', 0],
  ['a rem', () => 'rem hi', 0],
  ['a line ending in &', () => 'echo a &', 0],
  ['a line ending in ^', () => 'echo a ^', 0],
  ['rd of a missing directory', () => 'rd gg-no-such-directory', 2],
  ['a failing program before rd of a missing directory', (t) => `${exits(t, 3)} & rd gg-no-such-directory`, 2],
];
for (const [line, lineOf, code] of LINES) {
  test(`runShell: on Windows, ${line} gives exit code ${code}`, options.WIN_CASE, async (t) => {
    const exec = await import('../../../lib/exec.ts');
    const result = await exec.runShell(lineOf(t), shellOptions({ timeoutMs: 20000, signal: noClock(t) }));
    assert.equal(result.timedOut, undefined, result.output);
    assert.equal(result.code, code, result.output);
  });
}

test('on Windows, the Red Check of a missing command reads as a failing run', options.WIN_CASE, async (t) => {
  const exec = await import('../../../lib/exec.ts');
  const checks = await import('../../../lib/checks.ts');
  const run = await exec.runShell('gg-no-such-command', shellOptions({ timeoutMs: 20000, signal: noClock(t) }));
  const red = checks.redCheck(run, ['adds two numbers']);
  assert.equal(red.failure, 'missing', red.reason);
});
