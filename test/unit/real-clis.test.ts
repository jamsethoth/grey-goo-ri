import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, sep } from 'node:path';
import * as realClis from '../../lib/harnesses/real-clis.ts';
import * as caseEnv from '../support/case-env.ts';
import * as realCliStandIns from '../support/real-cli-stand-ins.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// Whether a call's commands may start the real claude, codex and gh: the Agent's realClis wins, and unset it follows
// the call's access (#743, Q1 A and Q3 A).

const AGENT = { harness: 'claude', persona: 'reviewer.md', model: null, effort: null };

test('an Agent that sets no realClis hides them from a read-only call and leaves them to a workspace-write one', () => {
  assert.deepEqual(
    [
      realClis.available({ agent: AGENT, access: 'read-only' }),
      realClis.available({ agent: AGENT, access: 'workspace-write' }),
    ],
    [false, true],
  );
});

test("an Agent's realClis wins over the call's access, either way", () => {
  assert.deepEqual(
    [
      realClis.available({ agent: { ...AGENT, realClis: true }, access: 'read-only' }),
      realClis.available({ agent: { ...AGENT, realClis: false }, access: 'workspace-write' }),
    ],
    [true, false],
  );
});

// A relative PATH entry has no fixed meaning to check: the commands search it from their own directory, which a cd
// changes, so on Windows a guarded PATH keeps only fully qualified entries, each as its final path (#743 review F1).
test(
  "a guarded call's PATH on Windows keeps no relative entry",
  { skip: process.platform !== 'win32' && 'outside Windows the guard puts its stand-ins first and keeps PATH' },
  (t) => {
    const absolute = join(realpathSync.native(tempDirectory.tempDirectory(t, 'gg guarded path-')), 'tools');
    mkdirSync(absolute);
    caseEnv.caseEnv(t, { PATH: ['tools', `.${sep}tools`, absolute].join(delimiter) });
    const env = realClis.commandEnv({ agent: AGENT, access: 'read-only', runDirectory: absolute });
    const guarded = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    assert.deepEqual(guarded?.split(delimiter), [absolute]);
  },
);

// gg and the commands read an entry's text by different rules (directory, drive, trailing dots and spaces), so on
// Windows a guarded PATH keeps only fully qualified entries and hands each down as Windows' final path for it, the
// folder gg checked; an entry with no such path is dropped (#743 review D3 A).
test(
  "a guarded call's PATH on Windows hands each entry down as the folder gg checked and drops every other form",
  { skip: process.platform !== 'win32' && 'outside Windows the guard puts its stand-ins first and keeps PATH' },
  (t) => {
    const given = tempDirectory.tempDirectory(t, 'gg guarded forms-');
    const root = realpathSync.native(given);
    const [tools, cli] = [join(root, 'tools'), join(root, 'cli')];
    for (const directory of [tools, cli, join(root, 'a;b')]) mkdirSync(directory);
    writeFileSync(join(cli, 'claude.exe'), '');
    symlinkSync(tools, join(root, 'junction'), 'junction');
    symlinkSync(cli, join(root, 'cli-junction'), 'junction');
    const rooted = tools.slice(2);
    const unc = `\\\\localhost\\${tools.charAt(0)}$${rooted}`;
    const forms: Record<string, [entry: string, handed: string]> = {
      relative: ['tools', ''],
      dot: ['.', ''],
      'dot-dot': [`..${sep}tools`, ''],
      rooted: [rooted, ''],
      'rooted, forward slashes': [rooted.replace(/\\/g, '/'), ''],
      'drive-relative': [`${tools.slice(0, 2)}tools`, ''],
      'unexpanded variable': [`%TEMP%${sep}tools`, ''],
      empty: ['', ''],
      'trailing dot': [`${tools}.`, ''],
      'trailing space': [`${tools} `, ''],
      'quoted, holding a semicolon': [`"${join(root, 'a;b')}"`, ''],
      'missing folder': [join(root, 'missing'), ''],
      'fully qualified': [tools, tools],
      'forward slashes': [tools.replace(/\\/g, '/'), tools],
      'trailing separator': [`${tools}${sep}`, tools],
      quoted: [`"${tools}"`, tools],
      'lower case': [tools.toLowerCase(), tools],
      'extended prefix': [`\\\\?\\${tools}`, tools],
      'device prefix': [`\\\\.\\${tools}`, tools],
      // TEMP's own spelling, 8.3 on a CI runner (C:\Users\RUNNER~1).
      'as TEMP spells it': [join(given, 'tools'), tools],
      junction: [join(root, 'junction'), tools],
      'holding a CLI': [cli, ''],
      'holding a CLI, trailing dot': [`${cli}.`, ''],
      'holding a CLI, trailing space': [`${cli} `, ''],
      'holding a CLI, lower case': [cli.toLowerCase(), ''],
      'holding a CLI, through a junction': [join(root, 'cli-junction'), ''],
      ...(existsSync(unc) && { UNC: [unc, unc] }),
    };
    const guarded = (entry: string) => {
      caseEnv.caseEnv(t, { PATH: entry });
      const env = realClis.commandEnv({ agent: AGENT, access: 'read-only', runDirectory: root });
      return Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    };
    assert.deepEqual(
      Object.fromEntries(Object.entries(forms).map(([form, [entry]]) => [form, guarded(entry)])),
      Object.fromEntries(Object.entries(forms).map(([form, [, handed]]) => [form, handed])),
    );
  },
);

// Windows' rule decides over fully qualified folders alone, so it runs on any platform: elsewhere a POSIX path behind a
// second slash reads as the UNC form, and Windows' final path for it is the folder itself.
test("a guarded call's PATH under Windows' rule keeps each qualified folder and drops one holding a CLI", (t) => {
  const root = realpathSync.native(tempDirectory.tempDirectory(t, 'gg guarded rule-'));
  const [tools, cli, script] = [join(root, 'tools'), join(root, 'cli'), join(root, 'script')];
  for (const directory of [tools, cli, script]) mkdirSync(directory);
  writeFileSync(join(cli, 'claude.exe'), '');
  writeFileSync(join(script, 'gh'), '');
  const qualified = (directory: string) => (process.platform === 'win32' ? directory : `/${directory}`);
  const entries = ['tools', qualified(join(root, 'missing')), qualified(cli), qualified(script), qualified(tools)];
  caseEnv.caseEnv(t, { PATH: entries.join(delimiter) });
  const env = realClis.commandEnv({ agent: AGENT, access: 'read-only', runDirectory: root }, { platform: 'win32' });
  const guarded = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
  assert.equal(guarded, tools);
});

// A guarded Windows PATH hands the stand-ins' folder down as Windows' final path for it, so the matcher the contract
// cases judge by must know the folder in that spelling, on an 8.3 TEMP as on CI's Windows runner (#743 review r3 M2).
test('the stand-in matcher finds a stand-in on a PATH that spells its folder as Windows does', (t) => {
  const { directory } = realCliStandIns.standIns(t);
  assert.equal(
    realCliStandIns.startedStandIn(directory, { command: 'claude', env: { PATH: realpathSync.native(directory) } }),
    'claude',
  );
});
