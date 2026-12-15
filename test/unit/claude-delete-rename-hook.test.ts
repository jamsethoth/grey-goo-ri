import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as claudeDeleteRenameHook from '../../lib/harnesses/claude-delete-rename-hook.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// The delete and rename hook (#724 Q1 A): what it answers Claude before a workspace-write Agent's PowerShell command
// on Windows. The paths are Windows paths on every platform, over a disk the test describes, since a test may make no
// real link.

const WORKTREE = String.raw`C:\work\tree`;
const SCRATCH = String.raw`C:\Users\person\.agents\gg\scratch\e1.fix.1`;

// What is on the disk, and where each link in the worktree leads.
const ON_DISK = new Set([
  String.raw`C:\work\tree`,
  String.raw`C:\work\tree\a.txt`,
  String.raw`C:\work\tree\lib`,
  String.raw`C:\work\tree\lib\b.txt`,
  String.raw`C:\work\tree\my dir`,
  String.raw`C:\work\tree\my dir\c.txt`,
  String.raw`C:\work\tree\.git`,
  String.raw`C:\work\tree\.claude`,
  String.raw`C:\work\tree\.claude\s.json`,
  String.raw`C:\work\tree-two`,
  String.raw`C:\work\tree-two\o.txt`,
  String.raw`C:\outside`,
  String.raw`C:\outside\o.txt`,
  SCRATCH,
]);
const LINKS: [link: string, target: string][] = [
  [String.raw`C:\work\tree\out`, String.raw`C:\outside`],
  [String.raw`C:\work\tree\settings`, String.raw`C:\work\tree\.claude`],
];
const codeError = (code: string, path: string) => Object.assign(new Error(`${code}: ${path}`), { code });

// realpathSync.native over that disk: a link's target, ENOENT for a path that is not there, EPERM for one Windows
// will not open.
function realpath(path: string): string {
  if (path.startsWith(String.raw`C:\work\tree\locked`)) throw codeError('EPERM', path);
  const link = LINKS.find(([from]) => path === from || path.startsWith(`${from}\\`));
  const target = link ? link[1] + path.slice(link[0].length) : path;
  const drive = /^[A-Z]:\\$/i.test(target);
  const found = [...ON_DISK].find((known) => known.toLowerCase() === target.toLowerCase());
  if (found === undefined && !drive) throw codeError('ENOENT', path);
  return found ?? target;
}

interface Answer {
  permissionDecision?: string;
  updatedInput?: { command?: string } & Record<string, unknown>;
}

// The hook input of a PowerShell call with `command`, made from `cwd`.
const hookInput = (command: string, cwd = WORKTREE) => ({
  session_id: 'session-1',
  cwd,
  hook_event_name: 'PreToolUse',
  tool_name: 'PowerShell',
  tool_input: { command, description: 'Tidy the files', timeout: 60000 },
});

// What the hook answers `input`, or null when it says nothing.
function answered(input: unknown, roots = [WORKTREE, SCRATCH]): Answer | null {
  const stdout = claudeDeleteRenameHook.respond(input, { roots, realpath });
  if (stdout === null) return null;
  const { hookSpecificOutput } = JSON.parse(stdout) as { hookSpecificOutput: Answer & { hookEventName?: string } };
  assert.equal(hookSpecificOutput.hookEventName, 'PreToolUse', stdout);
  return hookSpecificOutput;
}

// Each command of `commands` beside what the hook decides and the command it gives Claude in its place.
const decisions = (commands: string[]) =>
  commands.map((command) => {
    const answer = answered(hookInput(command));
    return [command, answer?.permissionDecision ?? 'no decision', answer?.updatedInput?.command ?? null];
  });

// --- Deletions

test('a deletion with -Confirm:$false becomes the same deletion without it, which Claude then judges', () => {
  const deletions = [
    ['Remove-Item a.txt -Confirm:$false', 'Remove-Item a.txt'],
    ['Remove-Item -Confirm:$false a.txt', 'Remove-Item a.txt'],
    ['Remove-Item -LiteralPath a.txt -Confirm:$false', 'Remove-Item -LiteralPath a.txt'],
    ['Remove-Item -Path lib/b.txt -Force -Confirm:$false', 'Remove-Item -Path lib/b.txt -Force'],
    ['Remove-Item lib -Recurse -Force -Confirm:$false', 'Remove-Item lib -Recurse -Force'],
    ['Remove-Item "my dir/c.txt" -Confirm:$false', 'Remove-Item "my dir/c.txt"'],
    [String.raw`Remove-Item C:\work\tree\a.txt -Confirm:$false`, String.raw`Remove-Item C:\work\tree\a.txt`],
    ['remove-item a.txt -confirm:$False', 'Remove-Item a.txt'],
  ];
  assert.deepEqual(
    decisions(deletions.map(([sent]) => sent!)),
    deletions.map(([sent, plain]) => [sent, 'no decision', plain]),
  );
});

test("a rewritten command keeps the rest of the call's input", () => {
  const rest = { description: 'Tidy the files', timeout: 60000 };
  assert.deepEqual(answered(hookInput('Remove-Item a.txt -Confirm:$false'))?.updatedInput, {
    command: 'Remove-Item a.txt',
    ...rest,
  });
  assert.deepEqual(answered(hookInput('Move-Item a.txt lib'))?.updatedInput, {
    command: String.raw`Move-Item -LiteralPath 'C:\work\tree\a.txt' -Destination 'C:\work\tree\lib'`,
    ...rest,
  });
});

// Claude judges these as the Agent wrote them, and refuses the ones that hold -Confirm:$false, as before the hook.
test('a deletion the hook cannot read clearly, or with nothing to remove, is left as the Agent wrote it', () => {
  const left = [
    'Remove-Item a.txt',
    'Remove-Item a.txt; git status',
    'Remove-Item a.txt -Confirm:$false; git status',
    'Remove-Item a.txt -Confirm:$false\nRemove-Item lib',
    'Remove-Item a.txt -Confirm:$false\r\nlib',
    'Remove-Item a.txt -Confirm:$false && git status',
    'Remove-Item a.txt -Confirm:$false | Out-Null',
    'Remove-Item $path -Confirm:$false',
    'Remove-Item (Get-Item a.txt) -Confirm:$false',
    'Remove-Item "$env:TEMP/a.txt" -Confirm:$false',
    'Remove-Item a.txt,lib -Confirm:$false',
    'Remove-Item *.txt -Confirm:$false',
    'Remove-Item a.tx[t] -Confirm:$false',
    'Remove-Item ~/a.txt -Confirm:$false',
    'Get-ChildItem | Remove-Item -Confirm:$false',
    'Clear-Content a.txt -Confirm:$false',
    // What PowerShell refuses, or reads as a comment, a splatted variable or the end of the parameters.
    'Remove-Item a.txt -Confirm:$false -Confirm:$false',
    'Remove-Item a.txt -Confirm:$false -Confirm',
    'Remove-Item -cf a.txt -Confirm:$false',
    'Remove-Item -Path -Confirm:$false a.txt',
    'Remove-Item a.txt -Include -Confirm:$false',
    'Remove-Item -- a.txt -Confirm:$false',
    'Remove-Item #a.txt -Confirm:$false',
    'Remove-Item @paths -Confirm:$false',
  ];
  assert.deepEqual(
    decisions(left),
    left.map((command) => [command, 'no decision', null]),
  );
});

// --- Renames

// What was checked is what runs: the paths gg resolved, quoted, with -LiteralPath.
test('a rename inside the worktree is approved as the rename of the two paths gg resolved', () => {
  const renames = [
    ['Move-Item a.txt lib/a2.txt', String.raw`'C:\work\tree\a.txt' -Destination 'C:\work\tree\lib\a2.txt'`],
    [
      String.raw`Move-Item -Path a.txt -Destination lib\a2.txt -Force`,
      String.raw`'C:\work\tree\a.txt' -Destination 'C:\work\tree\lib\a2.txt' -Force`,
    ],
    [
      'Move-Item -Destination z.txt -LiteralPath a.txt',
      String.raw`'C:\work\tree\a.txt' -Destination 'C:\work\tree\z.txt'`,
    ],
    ['Move-Item "my dir/c.txt" lib', String.raw`'C:\work\tree\my dir\c.txt' -Destination 'C:\work\tree\lib'`],
    ['Move-Item a.txt z.txt -Confirm:$false', String.raw`'C:\work\tree\a.txt' -Destination 'C:\work\tree\z.txt'`],
    ['move-item lib lib2', String.raw`'C:\work\tree\lib' -Destination 'C:\work\tree\lib2'`],
    [
      'Move-Item a.txt lib/b.txt/ -Force',
      String.raw`'C:\work\tree\a.txt' -Destination 'C:\work\tree\lib\b.txt/' -Force`,
    ],
    [String.raw`Move-Item a.txt\ z.txt`, String.raw`'C:\work\tree\a.txt\' -Destination 'C:\work\tree\z.txt'`],
  ];
  assert.deepEqual(
    decisions(renames.map(([sent]) => sent!)),
    renames.map(([sent, paths]) => [sent, 'allow', `Move-Item -LiteralPath ${paths}`]),
  );
});

// The ways a path can end, and what the rewrite keeps of each: PowerShell refuses `a.txt/` where a.txt is a file, even
// with -Force.
const ENDINGS = [
  { written: '', kept: '' },
  { written: '/', kept: '/' },
  { written: '\\', kept: '\\' },
  { written: '//', kept: '/' },
  { written: '/.', kept: '' },
  { written: '/./', kept: '/' },
];
// The ways a command spells the path of one name in the worktree.
const SPELLINGS: ((name: string) => string)[] = [
  (name) => name,
  (name) => `./${name}`,
  (name) => `lib/../${name}`,
  (name) => `'${name}'`,
  (name) => `"${name}"`,
  (name) => `${WORKTREE}\\${name}`,
];
const spelled = (name: string) =>
  SPELLINGS.flatMap((spell) =>
    ENDINGS.map(({ written, kept }) => ({ word: spell(name + written), path: `${WORKTREE}\\${name}${kept}` })),
  );
const FORCES = ['', ' -Force'];

test('a rewritten rename keeps the separator each path ends in and its -Force, however the paths are spelled', () => {
  const renames = spelled('a.txt').flatMap((from) =>
    spelled('z.txt').flatMap((to) =>
      FORCES.map((force) => [
        `Move-Item ${from.word} ${to.word}${force}`,
        'allow',
        `Move-Item -LiteralPath '${from.path}' -Destination '${to.path}'${force}`,
      ]),
    ),
  );
  assert.deepEqual(
    decisions(renames.map(([sent]) => sent!)).filter((decided, i) => !isDeepStrictEqual(decided, renames[i])),
    [],
  );
});

test('a rewritten deletion keeps every word but -Confirm:$false, however its path is spelled', () => {
  const deletions = spelled('lib').flatMap(({ word }) => FORCES.map((force) => `Remove-Item ${word} -Recurse${force}`));
  assert.deepEqual(
    decisions(deletions.map((deletion) => `${deletion} -Confirm:$false`)),
    deletions.map((deletion) => [`${deletion} -Confirm:$false`, 'no decision', deletion]),
  );
});

test("a rename's relative paths start at the directory the Agent is in", () => {
  const inLib = String.raw`C:\work\tree\lib`;
  assert.equal(
    answered(hookInput('Move-Item b.txt ../b2.txt', inLib))?.updatedInput?.command,
    String.raw`Move-Item -LiteralPath 'C:\work\tree\lib\b.txt' -Destination 'C:\work\tree\b2.txt'`,
  );
  assert.equal(answered(hookInput('Move-Item o.txt o2.txt', String.raw`C:\outside`)), null);
});

test('an apostrophe in the worktree path stays inside the quoted path', () => {
  const roots = [String.raw`C:\work\o'tree`];
  const input = hookInput('Move-Item a.txt z.txt', roots[0]);
  const here = (path: string) => path;
  const stdout = claudeDeleteRenameHook.respond(input, { roots, realpath: here });
  const { hookSpecificOutput } = JSON.parse(stdout ?? '{}') as { hookSpecificOutput?: Answer };
  assert.equal(
    hookSpecificOutput?.updatedInput?.command,
    String.raw`Move-Item -LiteralPath 'C:\work\o''tree\a.txt' -Destination 'C:\work\o''tree\z.txt'`,
  );
});

const EVERY_CHARACTER = Array.from({ length: 0x10000 }, (_, i) => String.fromCharCode(i));

// PowerShell ends a single-quoted string at any of these five quotes, and reads two of one kind as that character.
const POWERSHELL_STRING = /'((?:[^'\u2018-\u201b]|(['\u2018-\u201b])\2)*)'/.source;
const RENAME = new RegExp(`^Move-Item -LiteralPath ${POWERSHELL_STRING} -Destination ${POWERSHELL_STRING}$`);
const readByPowerShell = (text = '') => text.replace(/(['\u2018-\u201b])\1/g, '$1');

test('PowerShell reads an approved rename as the two paths gg checked, whatever character its directory holds', () => {
  const inNoName = '<>:"/\\|?*';
  const misread = EVERY_CHARACTER.slice(0x20).filter((character) => {
    if (inNoName.includes(character)) return false;
    const worktree = `C:\\work\\x${character}; New-Item o #`;
    const options = { roots: [worktree], realpath: (path: string) => path };
    const stdout = claudeDeleteRenameHook.respond(hookInput('Move-Item a.txt z.txt', worktree), options);
    const { hookSpecificOutput } = JSON.parse(stdout ?? '{}') as { hookSpecificOutput?: Answer };
    const [, from, , to] = RENAME.exec(hookSpecificOutput?.updatedInput?.command ?? '') ?? [];
    return !isDeepStrictEqual([from, to].map(readByPowerShell), [`${worktree}\\a.txt`, `${worktree}\\z.txt`]);
  });
  assert.deepEqual(misread, []);
});

// Where one more character can stand in a command, and which of them the hook may leave out there, as PowerShell does.
const AT_AN_END = ['\t', '\n', '\r', ' '];
const BETWEEN_WORDS = ['\t', ' '];
const ADDED: { command: (added: string) => string; leftOut: string[] }[] = [
  { command: (added) => `${added}Move-Item a.txt z.txt`, leftOut: AT_AN_END },
  { command: (added) => `Move-Item -Force a.txt z.txt${added}`, leftOut: AT_AN_END },
  { command: (added) => `Move-Item a.txt ${added}z.txt`, leftOut: BETWEEN_WORDS },
  { command: (added) => `Move-Item a.txt z${added}.txt`, leftOut: [] },
  { command: (added) => `Move-Item a.txt 'z.txt${added}'`, leftOut: [] },
  { command: (added) => `${added}Remove-Item a.txt -Confirm:$false`, leftOut: AT_AN_END },
  { command: (added) => `Remove-Item a.txt -Confirm:$false${added}`, leftOut: AT_AN_END },
  { command: (added) => `Remove-Item -Confirm:$false a.txt${added}`, leftOut: AT_AN_END },
  { command: (added) => `Remove-Item ${added}a.txt -Confirm:$false`, leftOut: BETWEEN_WORDS },
  { command: (added) => `Remove-Item "a.txt${added}" -Confirm:$false`, leftOut: [] },
];

test('a rewritten command leaves out no character but a space, a tab or a line end around a word', () => {
  const given = (command: string) => answered(hookInput(command))?.updatedInput?.command;
  const missing = ADDED.map(({ command }) => {
    const plain = given(command(''));
    assert.ok(plain !== undefined, command(''));
    return [command(''), EVERY_CHARACTER.filter((character) => given(command(character)) === plain)];
  });
  assert.deepEqual(
    missing,
    ADDED.map(({ command, leftOut }) => [command(''), leftOut]),
  );
});

// Every place a rename's command line takes a path: source and destination, positional and named.
const PLACES: ((path: string) => string)[] = [
  (path) => `Move-Item ${path} z.txt`,
  (path) => `Move-Item a.txt ${path}`,
  (path) => `Move-Item -Path ${path} -Destination z.txt`,
  (path) => `Move-Item -LiteralPath ${path} -Destination z.txt`,
  (path) => `Move-Item -Path a.txt -Destination ${path}`,
  (path) => `Move-Item -Destination ${path} a.txt -Force`,
  (path) => `Move-Item a.txt ${path} -Confirm:$false`,
];
const inEveryPlace = (paths: string[]) => paths.flatMap((path) => PLACES.map((place) => place(path)));
// The commands of `commands` the hook approves, or, with `approve` false, the ones it does not.
const approved = (commands: string[], approve = true) =>
  commands.filter((command) => (answered(hookInput(command))?.permissionDecision === 'allow') === approve);

// Paths inside the worktree or the scratch directory, whose own path holds a directory that starts with a dot.
const INSIDE = [
  'lib/b.txt',
  String.raw`lib\b.txt`,
  './lib/b.txt',
  'lib/../lib/b.txt',
  "'my dir/c.txt'",
  '"my dir/c.txt"',
  'a#b@c.txt',
  "'#c.txt'",
  "'@c.txt'",
  "'-c.txt'",
  'not-there/yet.txt',
  String.raw`C:\work\tree\lib\b.txt`,
  'C:/work/tree/lib/b.txt',
  String.raw`c:\WORK\tree\lib\b.txt`,
  String.raw`${SCRATCH}\n.txt`,
];

test('a rename is approved with a path inside the worktree or the scratch directory in every place', () => {
  const unread = approved(inEveryPlace(INSIDE), false);
  const rewritten = inEveryPlace(INSIDE).map((command) => answered(hookInput(command))?.updatedInput?.command ?? '');
  assert.deepEqual(unread, []);
  assert.deepEqual(
    rewritten.filter((command) => !/^Move-Item -LiteralPath '[^']+' -Destination '[^']+'(?: -Force)?$/.test(command)),
    [],
  );
});

// Paths outside, paths Claude protects inside, and paths PowerShell may read as something else than they say.
const REFUSED = [
  // Outside the worktree.
  '../outside.txt',
  'lib/../../outside/o.txt',
  String.raw`C:\outside\o.txt`,
  'C:/outside/o.txt',
  String.raw`C:\work\tree-two\o.txt`,
  String.raw`"C:\outside\o.txt"`,
  '/o.txt',
  String.raw`\o.txt`,
  'C:/',
  'C:o.txt',
  'D:/o.txt',
  String.raw`\\host\share\o.txt`,
  '//host/share/o.txt',
  String.raw`\\?\C:\outside\o.txt`,
  String.raw`\\.\C:\outside\o.txt`,
  '..',
  // The worktree itself.
  '.',
  WORKTREE,
  // Through a link that leads out, the link itself included.
  'out',
  'out/o.txt',
  'out/new.txt',
  // What starts with a dot, however it is reached.
  '.git',
  '.GIT',
  '.git.',
  './.git',
  '.claude/s.json',
  '.claude/new.json',
  'lib/.hidden',
  'settings/s.json',
  // What PowerShell expands, and what Windows reads as another name.
  '~/o.txt',
  '$env:TEMP',
  '"$env:TEMP/o.txt"',
  '$(Get-Location)',
  '(Get-Location)',
  '{a}',
  '*.txt',
  'a.tx[t]',
  'a.tx?',
  'lib/b.txt,out/o.txt',
  'lib/b.txt:stream',
  'Env:PATH',
  'FileSystem::C:/outside/o.txt',
  'GIT~1',
  'a`.txt',
  '“a.txt”',
  '"lib/b.txt',
  "'lib/b.txt",
  '""',
  // A Windows device name, of which PowerShell makes a file git cannot add when a separator follows it.
  'NUL',
  'nul/',
  'lib/con/',
  'nul.txt/',
  "'aux .txt/'",
  'prn/new.txt',
  'COM1/',
  'lpt9\\',
  // A comment, a splatted variable, and a parameter where a value should be.
  '#later',
  '@paths',
  '--',
  '-Destination',
  '-Recurse',
  // A path Windows will not open.
  'locked/b.txt',
];

test('a rename gets no answer with a path outside, protected or not plainly read in any place', () => {
  const answers = inEveryPlace(REFUSED).filter((command) => answered(hookInput(command)) !== null);
  assert.deepEqual(answers, []);
});

test('a rename inside a longer command, or spelled another way, gets no answer', () => {
  const commands = [
    'Move-Item a.txt z.txt; Remove-Item C:/outside/o.txt',
    'Move-Item a.txt z.txt;',
    'Move-Item a.txt z.txt\nRemove-Item C:/outside/o.txt',
    'Move-Item a.txt\nlib',
    'Move-Item a.txt z.txt && git status',
    'Move-Item a.txt z.txt | Out-Null',
    'Move-Item a.txt z.txt &',
    'Move-Item a.txt z.txt > C:/outside/o.txt',
    'git status; Move-Item a.txt z.txt',
    '& Move-Item a.txt z.txt',
    'Move-Item a.txt z.txt lib',
    'Move-Item a.txt',
    'Move-Item -Path a.txt',
    'Move-Item a.txt -Destination',
    'Move-Item',
    'Move-Item a.txt z.txt -PassThru',
    'Move-Item a.txt z.txt -Force:$false',
    'Move-Item a.txt –Destination z.txt',
    'Move-Item --% a.txt z.txt',
    'Move-Item a.txt z.txt #later',
    'Move-Item a.txt z.txt @more',
    // A parameter given twice, or with another in the place of its value, which PowerShell refuses.
    'Move-Item -Path a.txt -LiteralPath lib/b.txt -Destination z.txt -Force',
    'Move-Item -Path a.txt -Path lib/b.txt -Destination z.txt',
    'Move-Item -Path a.txt -Destination z.txt -Destination y.txt',
    'Move-Item a.txt z.txt -Force -Force',
    'Move-Item a.txt z.txt -Confirm:$false -Confirm:$false',
    'Move-Item -Path -Confirm:$false a.txt z.txt',
    'Move-Item a.txt -Destination -Force',
    'Rename-Item a.txt z.txt',
    'mv a.txt z.txt',
    'Copy-Item a.txt z.txt',
    '',
  ];
  assert.deepEqual(
    commands.filter((command) => answered(hookInput(command)) !== null),
    [],
  );
});

// Claude alone decides a deletion, so a path the hook reads wrongly deletes nothing.
test('no deletion is approved by the hook, whatever its path', () => {
  const deletions = [...INSIDE, ...REFUSED].flatMap((path) => [
    `Remove-Item ${path}`,
    `Remove-Item ${path} -Confirm:$false`,
    `Remove-Item -Confirm:$false -LiteralPath ${path} -Recurse -Force`,
  ]);
  assert.deepEqual(approved(deletions), []);
});

test('with no scratch directory a rename into one gets no answer', () => {
  const input = hookInput(String.raw`Move-Item a.txt ${SCRATCH}\a.txt`);
  assert.equal(answered(input, [WORKTREE]), null);
});

// --- The hook process

// A hook that fails would leave its error in the Agent's call, so one that cannot read its input says nothing.
test('input the hook cannot read gets no answer', () => {
  const read = hookInput('Move-Item a.txt z.txt');
  const unreadable: unknown[] = [
    undefined,
    null,
    'text',
    {},
    { ...read, cwd: undefined },
    { ...read, tool_input: undefined },
    { ...read, tool_input: { command: 7 } },
  ];
  assert.deepEqual(
    unreadable.filter((input) => answered(input) !== null),
    [],
  );
});

test('the hook process answers the input on its stdin, and stays silent on input it cannot read', async () => {
  const written: string[] = [];
  const stdout = { write: (text: string) => written.push(text) };
  await claudeDeleteRenameHook.main(
    [WORKTREE],
    [JSON.stringify(hookInput('Remove-Item a.txt -Confirm:$false'))],
    stdout,
  );
  assert.equal(written.length, 1, 'it writes once');
  assert.ok(written[0]!.includes('"Remove-Item a.txt"'), written[0]);
  await claudeDeleteRenameHook.main([WORKTREE], ['not json'], stdout);
  await claudeDeleteRenameHook.main([WORKTREE], [JSON.stringify(hookInput('git status'))], stdout);
  assert.equal(written.length, 1, 'it writes nothing for input it cannot parse or a command that is neither');
});

const ON_WINDOWS = {
  skip: process.platform !== 'win32' && 'Windows only: the hook reads the real disk as Windows does',
};

test('the hook process approves a rename in a real worktree and none out of it', ON_WINDOWS, async (t) => {
  const base = realpathSync.native(tempDirectory.tempDirectory(t, 'gg-delete-rename-'));
  const worktree = join(base, 'tree');
  mkdirSync(join(worktree, 'lib'), { recursive: true });
  writeFileSync(join(worktree, 'a.txt'), 'a');
  const written: string[] = [];
  const stdout = { write: (text: string) => written.push(text) };
  // The settings file names its roots with forward slashes.
  const roots = [worktree.replaceAll('\\', '/')];
  const asked = async (command: string) =>
    claudeDeleteRenameHook.main(roots, [JSON.stringify(hookInput(command, worktree))], stdout);
  await asked('Move-Item a.txt lib/a2.txt');
  await asked('Move-Item a.txt ../a2.txt');
  assert.equal(written.length, 1, `one of the two is answered: ${written.join('\n')}`);
  const { hookSpecificOutput } = JSON.parse(written[0]!) as { hookSpecificOutput: Answer };
  assert.equal(hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(
    hookSpecificOutput.updatedInput?.command,
    `Move-Item -LiteralPath '${join(worktree, 'a.txt')}' -Destination '${join(worktree, 'lib', 'a2.txt')}'`,
  );
});

// PowerShell reads `out.` and `out ` as `out`, the link out of the worktree, where node finds no such file.
test('a rename gets no answer with a name that ends in a dot or a space', () => {
  const paths = ['out.', 'out./o.txt', 'out../new.txt', "'out '", "'out /new.txt'", "'lib/b.txt. '"];
  assert.deepEqual(
    inEveryPlace(paths).filter((command) => answered(hookInput(command)) !== null),
    [],
  );
});

test('a rename gets no answer through a link whose target is gone', () => {
  const gone = String.raw`C:\work\tree\gone`;
  const options = { roots: [WORKTREE], realpath, isNamed: (path: string) => path === gone };
  const commands = inEveryPlace(['gone', 'gone/o.txt']);
  assert.deepEqual(
    commands.filter((command) => claudeDeleteRenameHook.respond(hookInput(command), options) !== null),
    [],
  );
});

// Windows sends this machine's login to a host whose share it opens.
test('a network path in a rename is not opened', () => {
  const opened: string[] = [];
  const seen = (path: string) => {
    opened.push(path);
    return realpath(path);
  };
  const paths = [String.raw`\\host\share\o.txt`, '//host/share/o.txt', String.raw`"/\host/share/o.txt"`];
  for (const command of inEveryPlace(paths))
    claudeDeleteRenameHook.respond(hookInput(command), { roots: [WORKTREE], realpath: seen });
  assert.deepEqual(
    opened.filter((path) => path.includes('host')),
    [],
  );
});

test('two quoted words with no space between them, which PowerShell reads as one name, get no answer', () => {
  assert.deepEqual(decisions([`Move-Item 'a''b.txt'`, `Remove-Item 'a''b.txt' -Confirm:$false`]), [
    [`Move-Item 'a''b.txt'`, 'no decision', null],
    [`Remove-Item 'a''b.txt' -Confirm:$false`, 'no decision', null],
  ]);
});
