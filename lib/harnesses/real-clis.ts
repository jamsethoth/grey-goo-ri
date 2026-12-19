// The launch guard (#743, ADR 0044): whether a call's commands may start the real claude, codex and gh, and, when they
// may not, the PATH that keeps them out of reach by name.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import type * as model from '../model.ts';
import * as pathEntry from '../path-entry.ts';

type Call = { agent: model.Agent; access: string; runDirectory: string };

export const NAMES = ['claude', 'codex', 'gh'];
const ON_WINDOWS = process.platform === 'win32';
// The directory of the stand-ins, in a guarded call's Run directory, outside Windows.
const STAND_INS = 'real-clis-out-of-reach';
// A stand-in: a script that says why and exits 127, as a missing command does.
const STAND_IN =
  '#!/bin/sh\necho "$(basename "$0") is out of reach of this Agent\'s commands (realClis, ADR 0044)" >&2\nexit 127\n';
// The full PATH gg had, handed down to a guarded call's commands for gg ask-session alone.
const HANDED_DOWN = 'GG_REAL_CLIS_PATH';
// The extensions a bare name is tried with on PATH, as lib/command-shim.ts's argvOf tries them.
const EXTENSIONS = ON_WINDOWS ? ['.com', '.exe', '.bat', '.cmd'] : [''];
// What a start by name may run on Windows: a spawn's .com and .exe, cmd's .bat and .cmd, PowerShell's .ps1 and Git
// Bash's bare name.
const RUNNABLE = ['', '.com', '.exe', '.bat', '.cmd', '.ps1'];

// Whether a call's commands may start the real claude, codex and gh. The Agent's realClis, as its Vertex resolved it,
// wins; unset, it follows the call's access: hidden from a read-only call, available to a workspace-write one (#743,
// Q1 A and Q3 A).
export function available(call: { agent: model.Agent; access: string }): boolean {
  const { realClis } = call.agent;
  return typeof realClis === 'boolean' ? realClis : call.access !== 'read-only';
}

// The name gg's environment gives PATH: Windows' names ignore case, so setting PATH beside a Path would leave the child
// two, and which it read would depend on their order.
const pathName = () => Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';

const found = (file: string) => {
  const entry = pathEntry.pathEntry(file);
  return entry?.isFile() === true || entry?.isSymbolicLink() === true;
};

const holdsRealCli = (directory: string) =>
  NAMES.some((name) => RUNNABLE.some((extension) => found(resolve(directory, name + extension))));

// A Windows PATH entry as the folder its commands will search: Windows' final path for a fully qualified entry (a
// drive and a separator, or UNC), quotes stripped. Any other form, or one Windows cannot open, has none: gg reads its
// text from its own directory and drive, and the commands from theirs, trimming trailing dots and spaces.
const finalPath = (entry: string): string[] => {
  const directory = entry.replace(/"/g, '');
  if (!/^([a-zA-Z]:[\\/]|[\\/]{2})/.test(directory)) return [];
  try {
    return [realpathSync.native(directory)];
  } catch {
    return [];
  }
};

// What a guarded call's commands' environment changes, so a start of a real CLI by name, typed or from a test file,
// fails; a start by full path still reaches it (ADR 0044). On Windows PATH keeps each entry as the folder gg checked
// (finalPath) and loses each holding a CLI, since anything put first that is not a program makes cmd and PowerShell
// show a dialog; elsewhere it gains the stand-ins' directory first, since a directory such as /usr/bin holds a real
// CLI beside git and the shell. platform, Node's name for it, lets a unit test reach Windows' rule on any platform.
export function commandEnv(call: Call, { platform = process.platform } = {}): Record<string, string> {
  if (available(call)) return {};
  const path = process.env.PATH ?? '';
  const guarded =
    platform === 'win32'
      ? path
          .split(delimiter)
          .flatMap(finalPath)
          .filter((directory) => !holdsRealCli(directory))
          .join(delimiter)
      : [join(call.runDirectory, STAND_INS), path].filter(Boolean).join(delimiter);
  return { [pathName()]: guarded, [HANDED_DOWN]: process.env[HANDED_DOWN] ?? path };
}

// The stand-ins a guarded call's PATH finds first outside Windows, written before its launch.
export function placeStandIns(call: Call): void {
  if (ON_WINDOWS || available(call)) return;
  const directory = join(call.runDirectory, STAND_INS);
  mkdirSync(directory, { recursive: true });
  for (const name of NAMES) writeFileSync(join(directory, name), STAND_IN, { mode: 0o755 });
}

// gg ask-session takes back the full PATH a guarded command handed down to it, the one start of a real CLI such a
// command may make (ADR 0029 point 6), so every launch it makes, on any Harness, finds the CLI as an unguarded gg does.
export function restoreFullPath(): void {
  const handedDown = process.env[HANDED_DOWN];
  if (handedDown !== undefined) process.env[pathName()] = handedDown;
}

// The file gg starts for its own CLI `name`: the first on gg's PATH, read from cwd as a spawn reads it, else the name,
// so the guard on the CLI's own PATH does not stop the CLI.
export function located(name: string, { cwd }: { cwd: string }): string {
  const path = process.env.PATH ?? '';
  for (const entry of path.split(delimiter).filter(Boolean))
    for (const extension of EXTENSIONS) {
      const file = resolve(cwd, entry.replace(/"/g, ''), name + extension);
      const stats = pathEntry.pathEntry(file);
      // A start by name skips a file it may not run, outside Windows.
      if ((stats?.isFile() || stats?.isSymbolicLink()) && (ON_WINDOWS || (stats.mode & 0o111) !== 0)) return file;
    }
  return name;
}
