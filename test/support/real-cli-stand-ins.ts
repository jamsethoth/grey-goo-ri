// Stand-ins for the real CLIs an Agent's command must not start unless its call allows them (#743): each a copy of
// node named for one, so `--version` prints node's version, in a directory put first on PATH until the case ends,
// beside node's own directory and nothing else, so no case can reach a real one. And the stand-in a launch would start.
import type { TestContext } from 'node:test';
import { copyFileSync, existsSync, linkSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import * as caseEnv from './case-env.ts';
import * as tempDirectory from './temp-directory.ts';

export const REAL_CLIS = ['claude', 'codex', 'gh'] as const;

const ON_WINDOWS = process.platform === 'win32';
// The extensions a bare name is tried with on PATH: Windows' executable ones, as exec's argvOf tries them.
const EXTENSIONS = ON_WINDOWS ? ['.com', '.exe', '.bat', '.cmd'] : [''];

// The stand-ins' directory, first on PATH for the rest of the case with node's beside it, and that PATH. The directory
// is Windows' final path for it, the spelling a guarded PATH hands down, so startedStandIn knows it on an 8.3 TEMP.
export function standIns(t: TestContext) {
  const directory = realpathSync.native(tempDirectory.tempDirectory(t, 'gg real clis-'));
  const [first, ...rest] = REAL_CLIS.map((name) => join(directory, ON_WINDOWS ? `${name}.exe` : name));
  // A copy on Windows, whose loader runs no link to an executable elsewhere; the others link to it, at no cost.
  if (ON_WINDOWS) copyFileSync(process.execPath, first!);
  else symlinkSync(process.execPath, first!);
  for (const file of rest) {
    if (ON_WINDOWS) linkSync(first!, file);
    else symlinkSync(process.execPath, file);
  }
  const path = [directory, dirname(process.execPath)].join(delimiter);
  caseEnv.caseEnv(t, { PATH: path });
  return { directory, path };
}

// The PATH a launch starts its command on: its own environment's, over gg's, whatever its name's case.
const pathOf = (env: Record<string, string> | undefined) =>
  Object.entries(env ?? {}).findLast(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? process.env.PATH ?? '';

// The stand-in, by its name, that a launch's command would start, or null: a path starts as named, a bare name the
// first file of it on the PATH the launch starts it on.
export function startedStandIn(
  directory: string,
  launched: { command: string; env?: Record<string, string>; cwd?: string },
): string | null {
  const cwd = launched.cwd ?? process.cwd();
  const candidates = /[\\/]/.test(launched.command)
    ? [resolve(cwd, launched.command)]
    : pathOf(launched.env)
        .split(delimiter)
        .filter(Boolean)
        .flatMap((entry) =>
          EXTENSIONS.map((extension) => resolve(cwd, entry.replace(/"/g, ''), launched.command + extension)),
        );
  const found = candidates.find((file) => existsSync(file));
  const same = (left: string, right: string) =>
    ON_WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (found === undefined || !same(dirname(found), resolve(directory))) return null;
  return basename(found, extname(found));
}
