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

// What a recording shows: which of FILES are there after the call, and the files its refused commands name. Null until
// the owner records it. `evidence.files` is every file under the scenario's directory after the call.
function shown(scenario: string) {
  if (!existsSync(fixture(`${scenario}.json`))) return null;
  const { evidence } = JSON.parse(readFileSync(fixture(`${scenario}.json`), 'utf8')) as {
    evidence: { files: string[] };
  };
  const { permissionDenials } = claudeStream.read(readFileSync(fixture(`${scenario}.jsonl`), 'utf8').split('\n'));
  const refused = (permissionDenials as { tool_input?: { command?: string } }[]).map(
    (denial) => denial.tool_input?.command ?? '',
  );
  return {
    left: FILES.filter((file) => evidence.files.includes(file)),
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
