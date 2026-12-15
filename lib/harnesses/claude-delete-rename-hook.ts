// The PreToolUse hook gg's Claude settings file installs for a workspace-write Agent on Windows (#724): Claude refuses
// a deletion spelled with -Confirm:$false and every rename there.
import { realpathSync } from 'node:fs';

export interface HookOptions {
  // The directories a rename may stay in: the worktree, and the Visit's scratch directory when it has one.
  roots: string[];
  // The path a link leads to, failing with ENOENT for a path that does not exist.
  realpath?: (path: string) => string;
}

interface PreToolUse {
  matcher: string;
  hooks: { type: 'command'; command: string }[];
}

// stub: the hooks key of gg's settings file for an Agent whose renames stay in `roots`.
export function settings(_roots: string[]): { PreToolUse: PreToolUse[] } {
  return { PreToolUse: [] };
}

// stub: the hook's stdout for `input`, the hook input Claude sends, or null when it has nothing to say.
export function respond(_input: unknown, { realpath: _realpath = realpathSync.native }: HookOptions): string | null {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
}

// stub: the hook process, whose arguments are its roots.
export async function main(
  _roots: string[],
  _stdin: AsyncIterable<unknown> | Iterable<unknown>,
  _stdout: { write(text: string): unknown },
): Promise<void> {
  // Green reads the input from stdin and writes what respond says.
}
