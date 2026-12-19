// The launch guard (#743, Q1 A and Q3 A): a call whose Agent's realClis, as its Vertex resolved it, is false, or is
// unset on a read-only call, starts its Agent with the real CLIs (claude, codex, gh) out of reach by name of every
// command the Agent runs, typed or from a test file the test-file Declared Command runs; any other call leaves them in
// reach. On each shipped Harness over the fake CLI, with stand-ins of the real CLIs first on PATH
// (test/support/real-cli-stand-ins.ts), so no case can start a real one. gg doctor run by a guarded command finds no
// CLI (#720's route); gg ask-session run by one still starts Claude from the full PATH.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as askSession from '../../../lib/harnesses/ask-session.ts';
import * as claude from '../../../lib/harnesses/claude.ts';
import * as codex from '../../../lib/harnesses/codex.ts';
import * as realClis from '../../../lib/harnesses/real-clis.ts';
import * as shipped from '../../../lib/harnesses/shipped.ts';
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

// How a start by name ended: by itself and failing, by itself having started, or waiting until the timeout ended it, as
// a dialog would keep it.
const endOf = (ran: ReturnType<typeof spawnSync>) => {
  if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return 'waited';
  return ran.status === 0 ? 'started' : 'failed';
};

// The empty .exe stand-ins of an earlier build failed a spawn quietly but made cmd and PowerShell show a dialog and
// wait on it (#743), so each route an Agent's command takes is tried here: the platform's shell, PowerShell, and a
// spawn with no shell, as a test file's.
test("a guarded call's start of each real CLI by name fails at once in the shell, PowerShell or no shell", (t) => {
  const pwsh = realClis.located('pwsh', { cwd: process.cwd(), handedDown: false });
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
