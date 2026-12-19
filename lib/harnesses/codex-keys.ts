// The -c keys of the Codex launch profile, for lib/harnesses/codex.ts alone: TOML values, the keys every empty start
// sets, a budgeted Agent's hand-off keys, and the sandbox, its flags or the scratch permission profile (ADR 0031,
// ADR 0039), with the launch guard's PATH for its commands (ADR 0044).
import { join } from 'node:path';
import * as codexHandoffHook from './codex-handoff-hook.ts';
import * as realClis from './real-clis.ts';

// Codex takes a -c value as TOML: a JSON string is a TOML basic string once DEL is escaped (ported, feature-flow
// 89e1d67 lib/toolkit.mjs:139-141).
export const tomlString = (text: string) => JSON.stringify(text).replace(/\u007f/g, '\\u007f');

// One inline table of `entries`, each id a quoted key, since Codex splits a -c key on every '.' (D11 A).
export const table = (key: string, entries: [string, boolean][]) =>
  `${key}={${entries.map(([id, enabled]) => `${tomlString(id)}={enabled=${enabled}}`).join(',')}}`;

// Every key an empty start needs, set on every call (ADR 0031 point 2, D10 A, Q18 A).
export const profileKeys = (cwd: string, hooks: boolean) => [
  'approval_policy="never"',
  'windows.sandbox="mxc"',
  // A server's OAuth login stays in the OS keyring, never in a file in gg's Codex home (ADR 0035 point 3).
  'mcp_oauth_credentials_store="keyring"',
  `projects={${tomlString(cwd)}={trust_level="untrusted"}}`,
  `features.hooks=${hooks}`,
  'features.apps=false',
  'features.tool_suggest=false',
  'check_for_update_on_startup=false',
  'project_doc_max_bytes=0',
  'skills.include_instructions=false',
  'allow_login_shell=false',
];

// The keys of an Agent with a contextBudget (#485): the hand-off hook, with a command line for each platform's
// shell (request 3.2), which keeps each thread's last ask in the Run directory, and compaction at 125% of the budget as
// the backstop behind it (ADR 0029 point 1; #479 `compaction` shows the key compacts).
export function handoffKeys(budget: number, runDirectory: string) {
  const { command, commandWindows } = codexHandoffHook.commands(budget, join(runDirectory, 'handoff-hook'));
  const lines = `command=${tomlString(command)},commandWindows=${tomlString(commandWindows)}`;
  const handler = `{type="command",${lines},timeout=30}`;
  return [
    `hooks={PostToolUse=[{matcher=".*",hooks=[${handler}]}]}`,
    `model_auto_compact_token_limit=${Math.ceil(budget * 1.25)}`,
  ];
}

// Each variable the call's commands get over Codex's own environment (`shell_environment_policy.set`, Codex's
// configuration reference), which leaves Codex and its helpers theirs: a guarded call's PATH (ADR 0044).
const commandEnvKeys = (env: Record<string, string>) =>
  Object.entries(env).map(([name, value]) => `shell_environment_policy.set.${name}=${tomlString(value)}`);

// The permission profile a read-only call with a scratch directory runs under (ADR 0039 point 6).
const SCRATCH_PROFILE = 'gg-scratch';

// The sandbox flags, and for a read-only call with a scratch directory the permission profile in their place: the
// read-only built-in, the worktree read and the scratch directory write. Codex reads a profile only when no --sandbox
// is passed (its permissions docs, read 2026-12-05); a workspace-write call adds the scratch as a writable root.
function permissionsOf(call: { cwd: string; scratch?: string | null }, access: string) {
  if (call.scratch == null) return { flags: ['-s', access], keys: [] };
  if (access === 'workspace-write') return { flags: ['-s', access, '--add-dir', call.scratch], keys: [] };
  const filesystem = `{${tomlString(call.cwd)}="read",${tomlString(call.scratch)}="write"}`;
  return {
    flags: [],
    keys: [
      `default_permissions="${SCRATCH_PROFILE}"`,
      `permissions.${SCRATCH_PROFILE}={extends=":read-only",filesystem=${filesystem}}`,
    ],
  };
}

// The sandbox, and the launch guard's keys after its own: what a call's commands may do and what they find by name.
export function sandboxOf(
  call: Parameters<typeof realClis.commandEnv>[0] & { cwd: string; scratch?: string | null },
  access: string,
) {
  const { flags, keys } = permissionsOf(call, access);
  return { flags, keys: [...keys, ...commandEnvKeys(realClis.commandEnv(call))] };
}
