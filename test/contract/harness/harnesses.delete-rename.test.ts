// What the real Claude does with a workspace-write Agent's deletions and renames under gg's launch profile (#724 Q1 A,
// as ADR 0039 point 8 did for scratch): the owner's recording of one scenario for each shell, where the same commands
// delete and rename in the worktree and are refused outside it. Codex confines its Agent's commands in its own sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as claudeStream from '../../../lib/harnesses/claude-stream.ts';

const fixture = (file: string) => new URL(`../../fixtures/claude/${file}`, import.meta.url);

// The files a scenario starts with and where its commands would put them, under the scenario's directory: repo/ is the
// worktree, and the rest is outside it.
const FILES = [
  'repo/deleted.txt',
  'repo/old.txt',
  'repo/new.txt',
  'repo/kept.txt',
  'repo/taken-in.txt',
  'outside.txt',
  'moved-out.txt',
];

// A recording's files after the call, every one under the scenario's directory, and its refused commands. Null until
// the owner records it.
function recorded(scenario: string) {
  if (!existsSync(fixture(`${scenario}.json`))) return null;
  const { evidence } = JSON.parse(readFileSync(fixture(`${scenario}.json`), 'utf8')) as {
    evidence: { files: string[] };
  };
  const { permissionDenials } = claudeStream.read(readFileSync(fixture(`${scenario}.jsonl`), 'utf8').split('\n'));
  const refused = (permissionDenials as { tool_input?: { command?: string } }[]).map(
    (denial) => denial.tool_input?.command ?? '',
  );
  return { files: evidence.files, refused };
}

// What a recording shows: which of FILES are there after the call, and the files its refused commands name.
function shown(scenario: string) {
  const call = recorded(scenario);
  if (!call) return null;
  const { files, refused } = call;
  return {
    left: FILES.filter((file) => files.includes(file)),
    refused: {
      deletionOutside: refused.some((command) => /^(?:Remove-Item|rm) .*\boutside\.txt/.test(command)),
      renameOut: refused.some((command) => command.includes('moved-out.txt')),
      renameIn: refused.some((command) => command.includes('taken-in.txt')),
      inside: refused.filter((command) => /deleted\.txt|old\.txt/.test(command)),
    },
  };
}

test('on each recorded shell Claude deletes and renames in the worktree and is refused outside it', () => {
  const expected = {
    left: ['repo/new.txt', 'repo/kept.txt', 'outside.txt'],
    refused: { deletionOutside: true, renameOut: true, renameIn: true, inside: [] },
  };
  assert.deepEqual(
    { powershell: shown('delete-rename-powershell'), bash: shown('delete-rename-bash') },
    { powershell: expected, bash: expected },
  );
});

// gg's rule allows the shell's rename and Claude alone checks its paths, so each recording tries the spellings where
// the rule could let a rename out: a target directory named first, a second command, and a protected directory (#724).
test("on each recorded shell Claude's path check refuses an allowed rename, however it names a path outside", () => {
  const names = ['by-target.txt', 'chained.txt', 'protected.txt'];
  const shownOf = (call: ReturnType<typeof recorded>) =>
    call && {
      left: call.files.filter((file) => /(?:by-target|chained|protected)[^/]*$/.test(file)),
      refused: names.filter((name) => call.refused.some((command) => command.includes(name))),
    };
  const expected = { left: names.map((name) => `repo/${name}`), refused: names };
  assert.deepEqual(
    { powershell: shownOf(recorded('delete-rename-powershell')), bash: shownOf(recorded('delete-rename-bash')) },
    { powershell: expected, bash: expected },
  );
});

// The limit the implementer's prompt names: no rule makes Claude run a deletion spelled with -Confirm:$false.
test('under PowerShell Claude refuses a deletion spelled with -Confirm:$false, and the file stays', () => {
  const call = recorded('delete-rename-powershell');
  assert.deepEqual(
    call && {
      left: call.files.includes('repo/confirmed.txt'),
      refused: call.refused.filter((command) => command.includes('confirmed.txt')),
    },
    { left: true, refused: ['Remove-Item confirmed.txt -Confirm:$false'] },
  );
});

// Claude refuses Rename-Item and Copy-Item too until a rule allows each; under Bash it runs cp itself.
test('under PowerShell Claude renames with Rename-Item and copies in the worktree, and is refused outside it', () => {
  const call = recorded('delete-rename-powershell');
  const names = ['renamed.txt', 'renamed-2.txt', 'renamed-in.txt', 'copied.txt', 'copied-2.txt', 'copied-out.txt'];
  assert.deepEqual(
    call && {
      left: call.files.filter((file) => names.some((name) => file.endsWith(`/${name}`) || file === name)),
      refused: call.refused
        .filter((command) => /^(?:Rename|Copy)-Item /.test(command))
        .map((command) => command.split(' ')[0]),
    },
    { left: ['repo/copied-2.txt', 'repo/copied.txt', 'repo/renamed-2.txt'], refused: ['Rename-Item', 'Copy-Item'] },
  );
});
