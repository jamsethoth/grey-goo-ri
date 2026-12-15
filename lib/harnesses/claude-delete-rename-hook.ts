// The PreToolUse hook gg's Claude settings file installs for a workspace-write Agent on Windows (#724, ADR 0025 point
// 6): Claude refuses a deletion spelled with -Confirm:$false and every rename there. The hook takes the switch off the
// deletion, which Claude then judges, and approves a rename whose two paths are inside the worktree or the scratch
// directory. A command it cannot read plainly gets no answer, and stays Claude's to refuse.
import { realpathSync } from 'node:fs';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pathEntry from '../path-entry.ts';
import * as referencePaths from '../reference-paths.ts';

const { basename, dirname, isAbsolute, join, relative, resolve } = win32;

export interface HookOptions {
  // The directories a rename may stay in: the worktree, and the Visit's scratch directory when it has one.
  roots: string[];
  // The path a link leads to, failing with ENOENT for a path that does not exist.
  realpath?: (path: string) => string;
  // Whether the disk holds that name, a link to nothing included.
  isNamed?: (path: string) => boolean;
}

interface PreToolUse {
  matcher: string;
  hooks: { type: 'command'; command: string; args: string[] }[];
}

// The hooks key of gg's settings file for an Agent whose renames stay in `roots`. With `args` Claude starts the program
// itself: a shell would expand a $ or a backtick in a path, and is PowerShell, which cannot start a quoted one, where
// Claude finds no Git Bash.
export function settings(roots: string[]): { PreToolUse: PreToolUse[] } {
  const args = [fileURLToPath(import.meta.url), ...roots].map((path) => path.replaceAll('\\', '/'));
  return { PreToolUse: [{ matcher: 'PowerShell', hooks: [{ type: 'command', command: process.execPath, args }] }] };
}

// A command's word: whole in one pair of quotes, or without any and not a comment, a splatted variable or a -- mark.
const WORD = `'[^']*'|"[^"]*"|(?![#@]|--)[^\\s'"]+`;
// trim() would take a byte order mark off an end too, where PowerShell reads it as part of the word.
const COMMAND = new RegExp(`^[ \\t\\r\\n]*(?:${WORD})(?:[ \\t]+(?:${WORD}))*[ \\t\\r\\n]*$`);
// A path PowerShell reads as it is written: no variable, wildcard, list, backtick or ~, and no colon but a drive's. A
// network path is left out, since opening it would send this machine's login to the host it names.
const PLAIN = /^(?![\\/]{2})(?:[A-Za-z]:(?=[\\/]))?[\w .\\/@+=#%!-]+$/;
// A name Windows reads as a device: with a separator after it PowerShell makes a file of it, which git cannot add.
const DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i;
const CONFIRM_OFF = /^-confirm:\$false$/i;
// -Confirm in any spelling PowerShell takes: shortened, or by its alias -cf.
const CONFIRM = /^-c/i;
const SWITCH = /^-(?:force|recurse)$/i;
// Which of a rename's two paths each parameter that takes one gives.
const VALUED = new Map<string, 'from' | 'to'>([
  ['-path', 'from'],
  ['-literalpath', 'from'],
  ['-destination', 'to'],
]);

const isOnDisk = (path: string) => pathEntry.pathEntry(path) !== undefined;
const unquoted = (word: string) => word.replace(/^(['"])(.*)\1$/, '$2');
// PowerShell ends a single-quoted string at a curly single quote too, which a directory's name can hold.
const quoted = (path: string) => `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

// The source, destination and -Force of a rename's words, or null when a word is none of them or one comes twice.
function renameOf(words: string[]): { from: string; to: string; force: boolean } | null {
  const named: { from?: string; to?: string } = {};
  const positional: string[] = [];
  let force = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const place = VALUED.get(word.toLowerCase());
    if (place !== undefined) {
      const value = words[(i += 1)];
      if (named[place] !== undefined || value === undefined || value.startsWith('-')) return null;
      named[place] = value;
    } else if (/^-force$/i.test(word) && !force) force = true;
    else if (word.startsWith('-')) return null;
    else positional.push(word);
  }
  const { from = positional.shift(), to = positional.shift() } = named;
  return from === undefined || to === undefined || positional.length ? null : { from, to, force };
}

// Whether `path` leads inside one of the roots, past none of its names that start with a dot (.git, .claude), as it
// is on the disk; a path that does not exist yet is judged by its nearest directory that does.
function isInside(path: string, options: HookOptions): boolean {
  const { roots, realpath = realpathSync.native, isNamed = isOnDisk } = options;
  const real = (wanted: string): string => {
    try {
      return realpath(wanted);
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT' && !isNamed(wanted);
      if (!missing || dirname(wanted) === wanted) throw err;
      return join(real(dirname(wanted)), basename(wanted));
    }
  };
  // PowerShell drops a name's last dots and spaces, where node keeps them, so `out.` would pass for a new file.
  if (path.split('\\').some((name) => /[ .]$/.test(name) || DEVICE.test(name))) return false;
  const target = real(path);
  return roots.some((root) => {
    const rest = relative(real(root), target);
    return rest !== '' && !isAbsolute(rest) && !rest.split('\\').some((name) => name.startsWith('.'));
  });
}

// What the hook answers about `command`, run from `cwd`: the command to run in its place, and its approval of a rename.
function answerTo(command: string, cwd: string, options: HookOptions) {
  if (!COMMAND.test(command)) return null;
  const [name, ...given] = command.match(new RegExp(WORD, 'g'))!;
  const words = given.filter((word) => !CONFIRM_OFF.test(word));
  // PowerShell refuses -Confirm given twice, and one that stands where a parameter's value should.
  const beforeConfirm = given[given.findIndex((word) => CONFIRM_OFF.test(word)) - 1] ?? '';
  if (given.filter((word) => CONFIRM.test(word)).length > 1) return null;
  if (beforeConfirm.startsWith('-') && !SWITCH.test(beforeConfirm)) return null;
  if (/^remove-item$/i.test(name!)) {
    if (words.length === given.length || !words.every((word) => PLAIN.test(unquoted(word)))) return null;
    return { command: ['Remove-Item', ...words].join(' ') };
  }
  const rename = /^move-item$/i.test(name!) ? renameOf(words) : null;
  if (rename === null) return null;
  const named = [rename.from, rename.to].map(unquoted);
  if (!named.every((path) => PLAIN.test(path))) return null;
  const paths = named.map((path) => resolve(cwd, path));
  if (!paths.every((path) => isInside(path, options))) return null;
  // PowerShell refuses `a.txt/` where a.txt is a file, so the separator a path ends in, which resolve drops, goes back.
  const [from, to] = paths.map((path, i) => quoted(path + /[\\/]?$/.exec(named[i]!)![0]));
  return {
    permissionDecision: 'allow',
    command: `Move-Item -LiteralPath ${from} -Destination ${to}${rename.force ? ' -Force' : ''}`,
  };
}

// The hook's stdout for `input`, the hook input Claude sends, or null when it has nothing to say.
export function respond(input: unknown, options: HookOptions): string | null {
  // A hook that fails would leave its error in the Agent's call, so whatever it cannot read leaves it silent.
  try {
    if (!referencePaths.isRecord(input) || !referencePaths.isRecord(input.tool_input)) return null;
    const { cwd, tool_input: toolInput } = input;
    if (typeof cwd !== 'string' || typeof toolInput.command !== 'string') return null;
    const answer = answerTo(toolInput.command, cwd, options);
    if (answer === null) return null;
    const { command, ...decision } = answer;
    const updatedInput = { ...toolInput, command };
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision, updatedInput } });
  } catch {
    return null;
  }
}

// The hook process, whose arguments are its roots.
export async function main(
  roots: string[],
  stdin: AsyncIterable<unknown> | Iterable<unknown>,
  stdout: { write(text: string): unknown },
): Promise<void> {
  let text = '';
  for await (const chunk of stdin) text += String(chunk);
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return;
  }
  const said = respond(input, { roots });
  if (said !== null) stdout.write(said);
}

if (import.meta.main) await main(process.argv.slice(2), process.stdin, process.stdout);
