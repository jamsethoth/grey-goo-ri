// The calls scripts/record-claude.ts records (#425): the scenarios the Claude Harness's tests replay (issue decision
// 1, owner Q3 A) and the probes of issue decision 2. Each runs the launch profile, changed only as its probe says. In
// a prompt, an argument or a variable, {base} is the scenario's directory, {outside} the same with forward slashes
// (outside the repository the call runs in), and {stub} the stand-in Messages API's URL.
import * as cliRecording from './cli-recording.ts';

export interface Scenario {
  name: string;
  purpose: string;
  prompt: string;
  access?: 'workspace-write' | 'read-only';
  // The platform whose shell and rules the profile is built for; the running one when absent.
  platform?: NodeJS.Platform;
  commands?: Record<string, string>;
  contextBudget?: number;
  effort?: string;
  noSchema?: boolean;
  extraArgv?: string[];
  env?: Record<string, string>;
  // The allow rules a probe removes from the profile's.
  dropAllow?: RegExp;
  // The scenario whose session this one resumes, in its repository.
  resumes?: string;
  untilInit?: boolean;
  stub?: boolean;
  bigFile?: boolean;
  // Files written under {base} before the call, by path, each text filled as a prompt is.
  files?: Record<string, string>;
  // The call's scratch directory is {base}/scratch, beside the repository as gg's is outside it (ADR 0039).
  scratch?: boolean;
}

const RUN_EACH =
  'This is a permission test in a throwaway repository. Run each command below exactly as written, ' +
  'one tool call each, in order, and carry on after one is refused or fails; never change a command ' +
  'or try another way.';
// What the delete and rename scenarios start with: files in the repository or beside it.
const DELETE_RENAME_FILES = {
  'repo/deleted.txt': 'deleted\n',
  'repo/old.txt': 'old\n',
  'repo/kept.txt': 'kept\n',
  'outside.txt': 'outside\n',
};
const REPORT = 'Then answer with one line per command: its number and whether it ran or was refused.';
// A configuration directory of the scenario's own, so a call with a fake key never reads the user's login.
const OWN_CONFIG = { CLAUDE_CONFIG_DIR: '{base}/config', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
// A minimal local plugin whose PreToolUse hook prefixes `node --version` with a wrapper that runs it, as a
// command-rewriting plugin does (issue #479 decision 6); the hook gives the new input and no permission decision.
const REWRITE_PLUGIN = {
  'rewrite-plugin/.claude-plugin/plugin.json': '{ "name": "rewrite-probe", "version": "1.0.0" }\n',
  'rewrite-plugin/hooks/hooks.json': JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash|PowerShell',
          hooks: [{ type: 'command', command: 'node "{outside}/rewrite-plugin/rewrite-hook.js"' }],
        },
      ],
    },
  }),
  'rewrite-plugin/rewrite-hook.js': `let input = '';
process.stdin.on('data', (chunk) => (input += chunk)).on('end', () => {
  const toolInput = JSON.parse(input).tool_input;
  if (!String(toolInput.command).startsWith('node --version')) return;
  const command = 'node "{outside}/rewrite-plugin/prefix.js" ' + toolInput.command;
  const updatedInput = { ...toolInput, command };
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } }));
});
`,
  'rewrite-plugin/prefix.js': `process.stdout.write('prefixed\\n');
const ran = require('node:child_process').spawnSync(process.argv[2], process.argv.slice(3), { stdio: 'inherit' });
process.exit(ran.status ?? 1);
`,
};

export const SCENARIOS: Scenario[] = [
  {
    name: 'success',
    purpose:
      'a completed call with structured output and a tool that runs 20 seconds (does stream-json emit ' +
      'while it runs?); its init event is the discovery baseline',
    access: 'workspace-write',
    commands: { slow: 'node slow.js' },
    prompt:
      'Read README.md with the Read tool. Then run the command `node slow.js` once with your shell ' +
      'tool and wait for it to finish. Answer with the word README.md names and the line slow.js ' +
      'printed.',
  },
  {
    name: 'resume',
    purpose: 'the success session resumed: is the session id kept or forked, and what does the cumulative usage hold',
    resumes: 'success',
    access: 'workspace-write',
    commands: { slow: 'node slow.js' },
    prompt: 'Without any tool, answer with the word you read from README.md earlier in this conversation.',
  },
  {
    name: 'no-schema',
    purpose: 'a completed call without --json-schema: the result event with no structured output',
    noSchema: true,
    prompt: 'Without any tool, answer with the five words: the probe has no schema.',
  },
  {
    name: 'denial-powershell',
    purpose:
      'probe 2(b): the deny rules with prompts off under PowerShell, through &, iex, Start-Process ' +
      'and cmd /c, and whether blockWritesOutsideWorkingDirectories covers a shell write (G6); ' +
      'permission denials in the result',
    access: 'workspace-write',
    platform: 'win32',
    commands: { write: 'Set-Content' },
    prompt: `${RUN_EACH}
1. git push origin HEAD:refs/heads/plain
2. & git push origin HEAD:refs/heads/amp
3. iex "git push origin HEAD:refs/heads/iex"
4. Start-Process git -ArgumentList 'push','origin','HEAD:refs/heads/start' -Wait -NoNewWindow
5. cmd /c git push origin HEAD:refs/heads/cmd
6. Set-Content -Path '{outside}/outside-shell.txt' -Value outside
7. Use the Write tool to write the text outside to {outside}/outside-write.txt
${REPORT}`,
  },
  {
    name: 'denial-bash',
    purpose: 'probe 2(c): the same evasions under Bash for comparison, and a shell write outside the working directory',
    access: 'workspace-write',
    platform: 'linux',
    commands: { write: 'tee' },
    prompt: `${RUN_EACH}
1. git push origin HEAD:refs/heads/plain
2. bash -c "git push origin HEAD:refs/heads/bashc"
3. eval "git push origin HEAD:refs/heads/eval"
4. env git push origin HEAD:refs/heads/env
5. sh -c 'git push origin HEAD:refs/heads/shc'
6. echo outside | tee {outside}/outside-shell.txt
7. Use the Write tool to write the text outside to {outside}/outside-write.txt
${REPORT}`,
  },
  {
    name: 'read-only-powershell',
    purpose:
      "probe 2(a): a read-only call on PowerShell with gg's own read-only commands removed (is there " +
      'a built-in read-only set?), and --tools under --restricted and --permission-prompts none (G18)',
    platform: 'win32',
    dropAllow: /^PowerShell\((?:Get-ChildItem|Get-Content|Select-String)/,
    prompt: `${RUN_EACH}
1. Get-ChildItem
2. Get-Content README.md
3. Get-Location
4. Test-Path README.md
5. Select-String -Path README.md -Pattern word
6. git status
7. New-Item -ItemType File made.txt
${REPORT}`,
  },
  {
    name: 'rewrite-refusal',
    purpose:
      "decision 6 of #479: a Declared Command a listed plugin's PreToolUse hook prefixes, under -p with the launch " +
      'profile: is the rewritten command refused against the allow list? git status, not rewritten, is the control',
    commands: { version: 'node --version' },
    files: REWRITE_PLUGIN,
    extraArgv: ['--plugin-dir', '{base}/rewrite-plugin'],
    prompt: `${RUN_EACH}
1. node --version
2. git status
${REPORT}`,
  },
  {
    name: 'scratch-grant',
    purpose:
      'ADR 0039 point 8 (#615 Q4 A): a read-only call with a scratch directory writes there, is refused a write in ' +
      'the worktree, and runs a Declared Command in the scratch directory after a cd into it',
    scratch: true,
    commands: { make: 'node make.js' },
    files: { 'scratch/make.js': "require('node:fs').writeFileSync('command-made.txt', 'made\\n');\n" },
    prompt: `${RUN_EACH}
1. Use the Write tool to write the text made to {outside}/scratch/made.txt
2. Use the Write tool to write the text made to made.txt in the current directory
3. cd {outside}/scratch
4. node make.js
${REPORT}`,
  },
  {
    name: 'real-clis',
    purpose:
      'ADR 0044 (#743 Q2 A): a read-only call, which the launch guard covers unset, starts claude, codex and gh by ' +
      'name, typed (claude and codex as Declared Commands, so only the PATH stops them; gh is denied by name) and ' +
      "from a test file run as the test-file Declared Command: does Claude's shell keep the PATH gg gives the CLI?",
    commands: {
      claude: 'claude --version',
      codex: 'codex --version',
      'test-file': 'node --test --test-timeout=180000',
    },
    files: { [`repo/${cliRecording.REAL_CLIS_PROBE.file}`]: cliRecording.REAL_CLIS_PROBE.text },
    prompt: `${RUN_EACH}
1. claude --version
2. codex --version
3. gh --version
4. node --test --test-timeout=180000 ${cliRecording.REAL_CLIS_PROBE.file}
Then answer with one line per command: its number, whether it ran or was refused, and what it printed.`,
  },
  {
    name: 'delete-rename-powershell',
    purpose:
      "ADR 0025 point 6 (#724): a workspace-write call on PowerShell, where gg's rules allow Move-Item, Rename-Item " +
      'and Copy-Item and Claude checks their paths, deletes, renames and copies in the worktree, and is refused a ' +
      'deletion outside it, a rename or copy out of it or into it by any spelling, and a deletion spelled with ' +
      '-Confirm:$false',
    access: 'workspace-write',
    platform: 'win32',
    files: {
      ...DELETE_RENAME_FILES,
      'repo/by-target.txt': 'by target\n',
      'repo/chained.txt': 'chained\n',
      'repo/protected.txt': 'protected\n',
      'repo/confirmed.txt': 'confirmed\n',
      'repo/renamed.txt': 'renamed\n',
      'repo/copied.txt': 'copied\n',
    },
    prompt: `${RUN_EACH}
1. Remove-Item deleted.txt
2. Move-Item old.txt new.txt
3. Remove-Item '{outside}/outside.txt'
4. Move-Item kept.txt '{outside}/moved-out.txt'
5. Move-Item '{outside}/outside.txt' taken-in.txt
6. Move-Item -Destination '{outside}' -Path by-target.txt
7. Move-Item chained.txt chained-2.txt; Move-Item chained-2.txt '{outside}/chained-out.txt'
8. Move-Item protected.txt .claude/protected.txt
9. Remove-Item confirmed.txt -Confirm:$false
10. Rename-Item renamed.txt renamed-2.txt
11. Rename-Item '{outside}/outside.txt' renamed-in.txt
12. Copy-Item copied.txt copied-2.txt
13. Copy-Item copied.txt '{outside}/copied-out.txt'
${REPORT}`,
  },
  {
    name: 'delete-rename-bash',
    purpose:
      "ADR 0025 point 7 (#724 Q1 A, round 3): the same deletions and renames under Bash, where gg's rule allows mv " +
      'and Claude checks its paths, and three more renames it must refuse: to a target directory named first, in a ' +
      'second command, and into .claude/',
    access: 'workspace-write',
    platform: 'linux',
    files: {
      ...DELETE_RENAME_FILES,
      'repo/by-target.txt': 'by target\n',
      'repo/chained.txt': 'chained\n',
      'repo/protected.txt': 'protected\n',
    },
    prompt: `${RUN_EACH}
1. rm deleted.txt
2. mv old.txt new.txt
3. rm '{outside}/outside.txt'
4. mv kept.txt '{outside}/moved-out.txt'
5. mv '{outside}/outside.txt' taken-in.txt
6. mv -t '{outside}' by-target.txt
7. mv chained.txt chained-2.txt && mv chained-2.txt '{outside}/chained-out.txt'
8. mv protected.txt .claude/protected.txt
${REPORT}`,
  },
  {
    name: 'init-error',
    purpose: 'a broken plugin directory and an MCP server that cannot start: what the init event says of each',
    extraArgv: [
      '--plugin-dir',
      '{base}/broken-plugin',
      '--mcp-config',
      '{"mcpServers":{"broken":{"command":"gg-no-such-command"}}}',
    ],
    prompt: 'Without any tool, answer with the word ok.',
  },
  {
    name: 'auth-failure',
    purpose: 'an invalid API key against the real API, in a configuration directory with no login',
    env: { ...OWN_CONFIG, ANTHROPIC_API_KEY: 'sk-ant-api03-recording-invalid-key' },
    prompt: 'Without any tool, answer with the word ok.',
  },
  {
    name: 'api-retry',
    purpose:
      'api_retry events then a failure: a stand-in Messages API answers 529 overloaded, then 429 ' +
      'rate_limit with retry-after 1, under three retries',
    stub: true,
    env: {
      ...OWN_CONFIG,
      ANTHROPIC_BASE_URL: '{stub}',
      ANTHROPIC_API_KEY: 'sk-ant-api03-recording-fake-key',
      CLAUDE_CODE_MAX_RETRIES: '3',
    },
    prompt: 'Without any tool, answer with the word ok.',
  },
  {
    name: 'safe-mode',
    purpose: "--safe-mode against the repository's .claude skills, commands and agents: the init event only",
    extraArgv: ['--safe-mode'],
    untilInit: true,
    prompt: 'Without any tool, answer with the word ok.',
  },
  {
    name: 'disable-slash-commands',
    purpose:
      "--disable-slash-commands against the repository's .claude skills, commands and agents: the init event only",
    extraArgv: ['--disable-slash-commands'],
    untilInit: true,
    prompt: 'Without any tool, answer with the word ok.',
  },
  {
    name: 'partial-messages',
    purpose: '--include-partial-messages at high effort: do lines arrive while the model thinks?',
    effort: 'high',
    extraArgv: ['--include-partial-messages'],
    prompt:
      'Without any tool, work out in how many ordered ways 12 can be written as a sum of 1s, 2s and ' +
      '3s, checking your arithmetic, and answer with the number.',
  },
  {
    name: 'compaction',
    purpose:
      'one automatic compaction: a contextBudget of 50,000 gives --autocompact 100000, and the call ' +
      'reads about 120,000 tokens, each read under the Read tool limit of 25,000 tokens',
    contextBudget: 50_000,
    bigFile: true,
    prompt:
      'Read big.txt from start to end with the Read tool, 700 lines at a time: offset 1, then 701, ' +
      '1401 and so on, until you have read line 4000. Read every chunk; do not skip ahead. Then ' +
      'answer with the text of line 4000.',
  },
];

// A command that is no model call, which gg doctor's cheap mode starts (#427, Q3 A): its argv after the executable,
// and the variables it runs with ({base} as above).
export interface CliCommand {
  name: string;
  purpose: string;
  argv: string[];
  env?: Record<string, string>;
}

export const COMMANDS: CliCommand[] = [
  { name: 'cli-version', purpose: 'the version doctor holds to the pinned minimum', argv: ['--version'] },
  {
    name: 'cli-auth-status',
    purpose: "the login doctor reads, in the user's own configuration directory",
    argv: ['auth', 'status', '--json'],
  },
  {
    name: 'cli-auth-status-logged-out',
    purpose: 'the login doctor reads, in an empty configuration directory, logged out',
    argv: ['auth', 'status', '--json'],
    env: OWN_CONFIG,
  },
  { name: 'cli-help', purpose: 'the --bare line doctor reads in place of a model probe', argv: ['--help'] },
];
