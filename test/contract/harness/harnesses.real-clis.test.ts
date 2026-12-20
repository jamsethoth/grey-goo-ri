// The launch guard (#743, Q1 A and Q3 A): a call whose Agent's realClis, as its Vertex resolved it, is false, or is
// unset on a read-only call, starts its Agent with the real CLIs (claude, codex, gh) out of reach by name of every
// command the Agent runs, typed or from a test file the test-file Declared Command runs; any other call leaves them in
// reach. On each shipped Harness over the fake CLI, with stand-ins of the real CLIs first on PATH
// (test/support/real-cli-stand-ins.ts), so no case can start a real one. gg doctor run by a guarded command finds no
// CLI (#720's route); gg ask-session run by one still starts its Harness's CLI from the full PATH, and gg doctor
// --probe starts it while guarding its probe Agent's commands.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type * as exec from '../../../lib/exec.ts';
import * as askSession from '../../../lib/harnesses/ask-session.ts';
import * as claude from '../../../lib/harnesses/claude.ts';
import * as codex from '../../../lib/harnesses/codex.ts';
import * as realClis from '../../../lib/harnesses/real-clis.ts';
import * as shipped from '../../../lib/harnesses/shipped.ts';
import * as stateDatabase from '../../../lib/state-database/index.ts';
import * as caseEnv from '../../support/case-env.ts';
import * as claudeOverFakeCli from '../../support/claude-over-fake-cli.ts';
import type * as cliReplay from '../../support/cli-replay.ts';
import * as codexOverFakeCli from '../../support/codex-over-fake-cli.ts';
import * as handedOffSession from '../../support/handed-off-session.ts';
import * as realCliStandIns from '../../support/real-cli-stand-ins.ts';
import * as recordedCli from '../../support/recorded-cli.ts';
import * as recordedCodexCli from '../../support/recorded-codex-cli.ts';
import * as tempDirectory from '../../support/temp-directory.ts';

// A call: its access, which a Vertex may cap below its Agent's (`declared`), and the Agent's realClis if it sets one.
interface Row {
  access: 'read-only' | 'workspace-write';
  declared?: 'read-only' | 'workspace-write';
  realClis?: boolean;
  // Whether the Agent's commands may start the real CLIs.
  inReach: boolean;
}

const ROWS: Row[] = [
  { access: 'read-only', inReach: false },
  { access: 'workspace-write', inReach: true },
  { access: 'read-only', declared: 'workspace-write', inReach: false },
  { access: 'read-only', realClis: true, inReach: true },
  { access: 'workspace-write', realClis: false, inReach: false },
];

const rowName = ({ access, declared, realClis }: Row) =>
  [access, declared && `capped from ${declared}`, realClis !== undefined && `realClis ${realClis}`]
    .filter(Boolean)
    .join(', ');

const agentOf = (harness: string, { access, declared, realClis }: Row) => ({
  harness,
  persona: 'qa.md',
  model: null,
  effort: null,
  access: declared ?? access,
  ...(realClis !== undefined && { realClis }),
});

// What a call's Agent's commands started on each shipped Harness, its one model call run over the fake CLI.
const STARTS: Record<string, (t: TestContext, row: Row) => Promise<cliReplay.Starts | null>> = {
  claude: async (t, row) => {
    const fake = claudeOverFakeCli.claudeOverFakeCli(t, { scenario: 'success', starts: true });
    const agent = agentOf('claude', row);
    const tools = fake.harness.resolveTools(agent, { commands: {}, platform: process.platform });
    const call = claudeOverFakeCli.claudeCall(fake, { agent, access: row.access, tools });
    await fake.harness.run(call, claudeOverFakeCli.hooksOf());
    return fake.starts();
  },
  codex: async (t, row) => {
    const fake = codexOverFakeCli.codexOverFakeCli(t, { scenario: 'start', starts: true });
    const agent = agentOf('codex', row);
    const call = codexOverFakeCli.codexCall(fake, {
      agent,
      access: row.access,
      tools: fake.harness.resolveTools(agent),
    });
    await fake.harness.run(call, codexOverFakeCli.hooksOf());
    return fake.starts();
  },
};

// The doctor of each shipped Harness, over its CLI answering in-process as recorded, and the launches it asked for.
const DOCTORS: Record<string, () => Promise<{ command: string; env?: Record<string, string> }[]>> = {
  claude: async () => {
    const cli = recordedCli.recordedCli();
    await claude.createCli(cli).doctor({ probe: false, agents: {} });
    return cli.launches;
  },
  codex: async () => {
    const cli = recordedCodexCli.recordedCodexCli();
    await codex.createCli(cli).doctor({ probe: false, agents: {} });
    return cli.launches;
  },
};

test('every shipped Harness has a launch-guard case and a doctor case', () => {
  const shippedNames = Object.keys(shipped.HARNESSES).sort();
  assert.deepEqual(
    { starts: Object.keys(STARTS).sort(), doctors: Object.keys(DOCTORS).sort() },
    {
      starts: shippedNames,
      doctors: shippedNames,
    },
  );
});

// Each real CLI, typed and from a test file, started or not; a test file that did not run (node out of reach) is
// null, so a guard that hides node fails here too.
const startsOf = (inReach: boolean) => {
  const each = Object.fromEntries(realCliStandIns.REAL_CLIS.map((name) => [name, inReach ? 'started' : 'not started']));
  return { typed: each, testFile: each };
};

test("a call's commands reach the real CLIs by name exactly when realClis, or unset the access, allows", async (t) => {
  realCliStandIns.standIns(t);
  const found: Record<string, Record<string, unknown>> = {};
  const expected: Record<string, Record<string, unknown>> = {};
  for (const [harness, startsOn] of Object.entries(STARTS)) {
    found[harness] = {};
    expected[harness] = {};
    for (const row of ROWS) {
      const starts = await startsOn(t, row);
      found[harness][rowName(row)] = starts && { typed: starts.typed, testFile: starts.testFile };
      expected[harness][rowName(row)] = startsOf(row.inReach);
    }
  }
  assert.deepEqual(found, expected);
});

test("gg doctor, run by a read-only call's command on any Harness, starts no real CLI", async (t) => {
  const { directory } = realCliStandIns.standIns(t);
  const found: Record<string, Record<string, string[]>> = {};
  for (const [harness, startsOn] of Object.entries(STARTS)) {
    const starts = await startsOn(t, { access: 'read-only', inReach: false });
    const doctors: Record<string, string[]> = {};
    // Each Harness's case in a subtest of its own, so the environment it sets ends with it.
    await t.test(harness, async (subtest) => {
      // gg doctor started in the environment the guarded command got.
      caseEnv.caseEnv(subtest, starts?.env ?? {});
      for (const [doctor, launches] of Object.entries(DOCTORS))
        doctors[doctor] = (await launches()).flatMap(
          (launched) => realCliStandIns.startedStandIn(directory, launched) ?? [],
        );
    });
    found[harness] = doctors;
  }
  const none = Object.fromEntries(Object.keys(DOCTORS).map((doctor) => [doctor, []]));
  assert.deepEqual(found, Object.fromEntries(Object.keys(STARTS).map((harness) => [harness, none])));
});

test("gg ask-session, run by a read-only Claude call's command, starts claude from the full PATH", async (t) => {
  const { directory } = realCliStandIns.standIns(t);
  const starts = await STARTS.claude!(t, { access: 'read-only', inReach: false });
  const { commonDir } = handedOffSession.handedOffRecord(t);
  const cli = recordedCli.recordedCli();
  // gg ask-session started in the environment the guarded command got; whether it answers is ask-session.test.ts's.
  caseEnv.caseEnv(t, starts?.env ?? {});
  const question = 'What remains?';
  await askSession
    .askSession({ runner: cli, commonDir, sessionId: handedOffSession.HANDED_OFF, question })
    .catch(() => null);
  assert.deepEqual(
    {
      commandsStart: starts?.typed.claude,
      askSessionStarts: cli.launches.map((launched) => realCliStandIns.startedStandIn(directory, launched)),
    },
    { commandsStart: 'not started', askSessionStarts: ['claude'] },
  );
});

// The PATH a launch's environment gives, whatever its name's case.
const pathIn = (env: Record<string, string> | undefined) =>
  Object.entries(env ?? {}).find(([name]) => name.toUpperCase() === 'PATH')?.[1];

// The PATH a Codex launch gives its Agent's commands, in its shell_environment_policy key, whatever its name's case.
const codexCommandsPath = (args: readonly string[]) => {
  const key = args.find((arg) => /^shell_environment_policy\.set\.path=/i.test(arg));
  return key === undefined ? undefined : (JSON.parse(key.slice(key.indexOf('=') + 1)) as string);
};

// Each launch over `cli`, noted as it starts, while its call's run directory still holds the guard's stand-ins: the
// stand-in it starts, and the real CLIs its Agent's commands start by name on `commandsPath`, null for no Agent's.
function noting(
  directory: string,
  cli: { launch: (options: exec.LaunchOptions) => Promise<exec.LaunchResult>; childInJob: exec.Exec['childInJob'] },
  commandsPath: (launched: exec.LaunchOptions) => string | undefined,
) {
  const noted: { started: string | null; commandsStart: string[] | null }[] = [];
  const launch = (launched: exec.LaunchOptions) => {
    const path = commandsPath(launched);
    const commandsStart =
      path === undefined
        ? null
        : realCliStandIns.REAL_CLIS.flatMap(
            (name) =>
              realCliStandIns.startedStandIn(directory, { command: name, env: { PATH: path }, cwd: launched.cwd }) ??
              [],
          );
    noted.push({ started: realCliStandIns.startedStandIn(directory, launched), commandsStart });
    return cli.launch(launched);
  };
  return { runner: { launch, childInJob: cli.childInJob }, noted };
}

// Codex keeps its home under GG_HOME, a directory of the case's own.
const ggHome = (t: TestContext) => caseEnv.caseEnv(t, { GG_HOME: tempDirectory.tempDirectory(t, 'gg home-') });

// Clarify round 2 and ADR 0029 point 6 (#743 review F2): a gg ask-session a guarded command starts takes back the full
// PATH, so on Codex too its listing and its fork start codex, and the fork's commands are guarded again.
test("gg ask-session, run by a read-only Codex call's command, starts codex from the full PATH", async (t) => {
  const { directory } = realCliStandIns.standIns(t);
  ggHome(t);
  const starts = await STARTS.codex!(t, { access: 'read-only', inReach: false });
  const { commonDir } = handedOffSession.handedOffRecord(t);
  const [executionRecord] = stateDatabase.loadAll(commonDir, 'ticket');
  executionRecord!.sessions['green/1/green']!.harness = 'codex';
  stateDatabase.save(executionRecord!);
  const { runner, noted } = noting(directory, recordedCodexCli.recordedCodexCli(), ({ args }) =>
    codexCommandsPath(args),
  );
  caseEnv.caseEnv(t, starts?.env ?? {});
  const question = 'What remains?';
  await askSession
    .askSession({ runner, commonDir, sessionId: handedOffSession.HANDED_OFF, question })
    .catch(() => null);
  assert.deepEqual(
    { commandsStart: starts?.typed.codex, askSession: noted },
    {
      commandsStart: 'not started',
      askSession: [
        { started: 'codex', commandsStart: null },
        { started: 'codex', commandsStart: [] },
      ],
    },
  );
});

// A probe launch's kind, by its argv; a cheap check's is undefined.
const probeKind = (args: readonly string[] = []) => {
  if (args.includes('resume')) return 'resume';
  if (args.includes('fork') || args.includes('--fork-session')) return 'fork';
  return args.includes('-p') || args[0] === 'exec' ? 'profile' : undefined;
};

// Each probe launch `noting` noted, tagged by its kind, the cheap checks' left out.
function probeLaunches(runner: ReturnType<typeof noting>['runner']) {
  const kinds: (string | undefined)[] = [];
  const launch = (launched: exec.LaunchOptions) => {
    kinds.push(probeKind(launched.args));
    return runner.launch(launched);
  };
  const tagged = (noted: ReturnType<typeof noting>['noted']) =>
    noted.flatMap((launched, index) => (kinds[index] === undefined ? [] : [{ kind: kinds[index], ...launched }]));
  return { runner: { launch, childInJob: runner.childInJob }, tagged };
}

// gg doctor --probe on each shipped Harness, over its CLI answering in-process as recorded: what each probe launch
// noted (a Claude one by the PATH in its environment, a Codex one by its key).
const PROBES: Record<string, (t: TestContext, directory: string) => Promise<unknown[]>> = {
  claude: async (t, directory) => {
    // No token, so the --bare probe, which runs no Agent, is skipped.
    caseEnv.caseEnv(t, { CLAUDE_CODE_OAUTH_TOKEN: '' });
    const { runner, noted } = noting(directory, recordedCli.recordedCli(), ({ env }) => pathIn(env));
    const { runner: probing, tagged } = probeLaunches(runner);
    await claude.createCli(probing).doctor({ probe: true, agents: {} });
    return tagged(noted);
  },
  codex: async (t, directory) => {
    ggHome(t);
    const { runner, noted } = noting(directory, recordedCodexCli.recordedCodexCli(), ({ args }) =>
      codexCommandsPath(args),
    );
    const { runner: probing, tagged } = probeLaunches(runner);
    await codex.createCli(probing).doctor({ probe: true, agents: {} });
    return tagged(noted);
  },
};

// Each Harness's model probes, in launch order.
const PROBE_KINDS: Record<string, string[]> = { claude: ['profile', 'fork'], codex: ['profile', 'resume', 'fork'] };

// #743 review F2, F3 and r2 F5: each probe launch starts the Harness's CLI from gg's own PATH, and the probe Agent's
// commands, guarded as a read-only call's, find no real CLI by name, on every platform. Each probe is expected by its
// kind, so one that loses its guard fails the case rather than dropping out of it.
test("gg doctor --probe on each Harness starts its CLI and guards its probe Agent's commands", async (t) => {
  const { directory } = realCliStandIns.standIns(t);
  const found: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  for (const [harness, probe] of Object.entries(PROBES)) {
    found[harness] = await probe(t, directory);
    expected[harness] = PROBE_KINDS[harness]!.map((kind) => ({ kind, started: harness, commandsStart: [] }));
  }
  assert.deepEqual(found, expected);
});

// How a start by name ended: by itself and failing, by itself having started, or waiting until the timeout ended it, as
// a dialog would keep it.
const endOf = (ran: ReturnType<typeof spawnSync>) => {
  if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return 'waited';
  return ran.status === 0 ? 'started' : 'failed';
};

// The empty .exe stand-ins of an earlier build failed a spawn quietly but made cmd and PowerShell show a dialog and
// wait on it (#743), so each route an Agent's command takes is tried here: the platform's shell, PowerShell, and a
// spawn with no shell, as a test file's. The shell route is what is under test, so it is the one spawn here with
// `shell: true`, AGENTS.md's no-shell rule aside.
test("a guarded call's start of each real CLI by name fails at once in the shell, PowerShell or no shell", (t) => {
  const pwsh = realClis.located('pwsh', { cwd: process.cwd() });
  realCliStandIns.standIns(t);
  const runDirectory = tempDirectory.tempDirectory(t, 'gg guarded run-');
  const call = { agent: agentOf('claude', { access: 'read-only', inReach: false }), access: 'read-only', runDirectory };
  realClis.placeStandIns(call);
  const options = { env: { ...process.env, ...realClis.commandEnv(call) }, encoding: 'utf8' as const, timeout: 30_000 };
  const routes: Record<string, (name: string) => ReturnType<typeof spawnSync>> = {
    shell: (name) => spawnSync(`${name} --version`, { ...options, shell: true }),
    'no shell': (name) => spawnSync(name, ['--version'], options),
  };
  if (pwsh === 'pwsh') t.diagnostic('no pwsh on PATH: its route is not tried');
  else
    routes.PowerShell = (name) =>
      spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', `${name} --version`], options);
  const found = Object.fromEntries(
    Object.entries(routes).map(([route, start]) => [
      route,
      realCliStandIns.REAL_CLIS.map((name) => endOf(start(name))),
    ]),
  );
  const failed = realCliStandIns.REAL_CLIS.map(() => 'failed');
  assert.deepEqual(found, Object.fromEntries(Object.keys(routes).map((route) => [route, failed])));
});
