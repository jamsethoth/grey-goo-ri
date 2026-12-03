import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import * as redaction from '../../scripts/record-codex-redaction.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// A value saved by the Codex recorder's own saves, as a call's line, its meta and a session line: each file committed.
function committedOf(t: TestContext, value: unknown, redact: (text: string) => string): string[] {
  const output = tempDirectory.tempDirectory(t, 'gg codex-save-');
  redaction.save(output, 'call', { redact, lines: [JSON.stringify(value)], meta: value });
  redaction.writeLines(join(output, 'call.rollout.jsonl'), redact, [JSON.stringify(value)]);
  return ['call.jsonl', 'call.json', 'call.rollout.jsonl'].map((file) => readFileSync(join(output, file), 'utf8'));
}

// The scan's redactor. It reads the name only standing whole: Ubuntu CI runs as `runner`, a word inside Codex's own
// executable names in cli-doctor.json (CI run 45056354195), which the recorder itself would redact. Under CI it reads
// no name at all (owner D1 A): the fixtures were recorded on another machine, and the example's own text says
// "runner"; the machine that records them still checks its name.
const scanRedactor = (env: NodeJS.ProcessEnv, username = userInfo().username) =>
  redaction.redactorOf('Z:/no-such-recording-base', { username: env.CI ? null : username, wholeName: true });

// DoD 4 (#479): the recorder's own redaction finds nothing left in a committed Codex fixture: no checkout path, home,
// user name, token or email.
test('no Codex recording holds what the recorder redacts', () => {
  const recordings = new URL('../fixtures/codex/', import.meta.url);
  const redact = scanRedactor(process.env);
  const leaking = readdirSync(recordings).filter((file) => {
    const text = readFileSync(new URL(file, recordings), 'utf8');
    return redact(text) !== text;
  });
  assert.deepEqual(leaking, []);
});

test('the scan checks the user name where recordings are made, and under CI checks only the rest', () => {
  const text = 'as the test runner prints them; D:/runner/x; mail a@example.com';
  assert.equal(scanRedactor({}, 'runner')(text), 'as the test <user> prints them; D:/<user>/x; mail <email>');
  assert.equal(
    scanRedactor({ CI: 'true' }, 'runner')(text),
    'as the test runner prints them; D:/runner/x; mail <email>',
  );
});

// The recorder redacts the name wherever it appears, as scripts/record-claude.ts does (owner Q4 A, D6 A).
test('the recorder redacts the user name inside a longer name too', () => {
  const redact = redaction.redactorOf('Z:/no-such-recording-base', { username: 'runner' });
  assert.equal(
    redact('codex-command-runner.exe; runner_x; Runner said; D:/runner/x'),
    'codex-command-<user>.exe; <user>_x; <user> said; D:/<user>/x',
  );
});

test("the privacy test's check redacts the user name only standing whole", () => {
  const redact = redaction.redactorOf('Z:/no-such-recording-base', { username: 'runner', wholeName: true });
  assert.equal(
    redact('codex-command-runner.exe; runner_x; Runner said; D:/runner/x'),
    'codex-command-runner.exe; runner_x; <user> said; D:/<user>/x',
  );
});

// The recorder redacts the account's ids and the repository URL by key (owner Q4 A), at any depth of any line.
test('no Codex recording holds an account id or repository URL by key', () => {
  const recordings = new URL('../fixtures/codex/', import.meta.url);
  const leaks: string[] = [];
  const walk = (file: string, value: unknown) => {
    if (Array.isArray(value)) {
      for (const child of value) walk(file, child);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, child] of Object.entries(value)) {
      if (redaction.ACCOUNT_KEYS.test(key) && typeof child === 'string' && child !== '<redacted>')
        leaks.push(`${file} ${key}`);
      else walk(file, child);
    }
  };
  for (const file of readdirSync(recordings)) {
    const text = readFileSync(new URL(file, recordings), 'utf8');
    for (const line of file.endsWith('.jsonl') ? text.split('\n').filter((each) => each.trim()) : [text])
      walk(file, JSON.parse(line));
  }
  assert.deepEqual(leaks, []);
});

// The case above reads the committed fixtures, so it holds under a weakened ACCOUNT_KEYS: this one runs the rule.
test('the recorder redacts the account ids and repository URL by key, at any depth', () => {
  const keys = ['creator_user_id', 'creator_account_id', 'repository_url', 'installation_id', 'email'];
  const line = { items: [Object.fromEntries(keys.map((key) => [key, 'x']))] };
  assert.deepEqual(redaction.trimmed(line), { items: [Object.fromEntries(keys.map((key) => [key, '<redacted>']))] });
});

// The cases above check the rules against themselves or today's fixtures, so a narrowed rule passes them (owner D22
// D): this one plants each value a recording must never commit, by key and in text, sends it through the recorder's
// own commit step, and finds none of them left, whatever the rules say.
test('no planted account id, token, email, path or user name survives the commit step', (t) => {
  const checkout = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '');
  const planted = {
    type: 'session_meta',
    payload: {
      creator_user_id: 'cnry-u1',
      creator_account_id: 'cnry-a1',
      creator_name: 'cnry-n1',
      account_id: 'cnry-a2',
      user_id: 'cnry-u2',
      chatgpt_account_id: 'cnry-a3',
      installation_id: 'cnry-i1',
      email: 'cnry-e1',
      git: { repository_url: 'https://github.com/cnry-r1/private' },
      text: [
        'key sk-cnry0123456789abcdef; jwt eyJcnry.eyJcnry.cnrysig; mail cnry-m1@example.com;',
        `${homedir()}/x; ${checkout}/lib by host canaryuser-PC`,
      ].join(' '),
    },
  };
  const committed = committedOf(
    t,
    planted,
    redaction.redactorOf('Z:/no-such-recording-base', { username: 'canaryuser' }),
  ).join('');
  // A path as written and as JSON escapes it inside the line.
  const paths = [homedir(), checkout].flatMap((path) => [path, JSON.stringify(path).slice(1, -1)]);
  const left = ['cnry', 'canaryuser', ...paths].filter((value) =>
    committed.toLowerCase().includes(value.toLowerCase()),
  );
  assert.deepEqual(left, [], committed);
});

// A value that takes each of the trim's replacements: a trimmed key, an account key and a developer message's text,
// whose quoted first line holds the label's own words.
const PLANTED_TRIM = {
  base_instructions: 'b',
  encrypted_content: 'e',
  creator_user_id: 'u',
  item: { type: 'message', role: 'developer', content: [{ text: 'These characters: allowed\nsecond' }] },
};
const DEVELOPER_PREFIX = '<trimmed developer text, 32 characters: ';

// Owner Q1 A of #534: the guard keeps whole every placeholder the trim writes, which it can only when the trim's
// exported labels name each, so a placeholder the trim writes outside them fails here.
test('every placeholder the Codex trim writes is built from the labels it exports', () => {
  assert.deepEqual(redaction.trimmed(PLANTED_TRIM), {
    base_instructions: '<trimmed>',
    encrypted_content: '<trimmed>',
    creator_user_id: '<redacted>',
    item: {
      type: 'message',
      role: 'developer',
      content: [{ text: `${DEVELOPER_PREFIX}These characters: allowed>` }],
    },
  });
  const unlabelled = ['<trimmed>', '<redacted>', DEVELOPER_PREFIX].filter(
    (placeholder) =>
      !redaction.TRIM_LABELS.some((label) =>
        typeof label === 'string' ? label === placeholder : new RegExp(`^(?:${label.source})$`).test(placeholder),
      ),
  );
  assert.deepEqual(unlabelled, []);
});

// Each word of the labels, and parts of them, as a username: the placeholders stay whole, and the name is still
// redacted in the quoted first line, the label's own words there included (owner Q1 A of #534).
test('every placeholder the Codex trim writes is kept whole when the username is a part of it', (t) => {
  const usernames = [
    'trim',
    'trimmed',
    'developer',
    'dev',
    'text',
    'characters',
    'char',
    'redacted',
    'These',
    'allowed',
  ];
  const broken = usernames.flatMap((username) => {
    const files = committedOf(t, PLANTED_TRIM, redaction.redactorOf('Z:/no-such-recording-base', { username }));
    const quoted = 'These characters: allowed'.replace(new RegExp(username, 'gi'), '<user>');
    return files.flatMap((committed) =>
      ['"<trimmed>"', '"<redacted>"', `${DEVELOPER_PREFIX}${quoted}>`]
        .filter((wanted) => !committed.includes(wanted))
        .map((wanted) => `${username}: ${wanted} missing from ${committed}`),
    );
  });
  assert.deepEqual(broken, []);
});

// The shared redaction replaces an address before the name, which the Codex recorder's own did after it (#534).
test("the recorder redacts an email address holding the user's name whole", () => {
  const redact = redaction.redactorOf('Z:/no-such-recording-base', { username: 'jo.smith' });
  assert.equal(redact('mail jo.smith@example.com'), 'mail <email>');
});

// The recorders whose files the source rules below read: each Agent CLI's (#534, #601).
const RECORDERS = ['record-codex', 'record-claude'];
const isRecorderFile = (file: string) => RECORDERS.some((recorder) => file.startsWith(recorder));

// A redaction fix lands once (#534): no Codex or Claude recorder file replaces text by a table of its own, and each
// that builds its redactor builds it on scripts/cli-recording.ts's.
test('every Codex or Claude recorder file that builds a redactor builds it on the shared one', () => {
  const scripts = new URL('../../scripts/', import.meta.url);
  const own = readdirSync(scripts)
    .filter(isRecorderFile)
    .filter((file) => {
      const source = readFileSync(new URL(file, scripts), 'utf8');
      const declares = /function redactorOf\b|\bredactorOf\s*=/.test(source);
      const replacesByTable = /\.reduce\(\s*\([^)]*\)\s*=>\s*\w+\.replace\(/.test(source);
      return replacesByTable || (declares && !source.includes('cliRecording.redactorOf('));
    });
  assert.deepEqual(own, []);
});

// A save fix lands once (#534, #601): no Codex or Claude recorder file writes a fixture into its output by hand.
test('every Codex or Claude recorder file saves a fixture through the shared save', () => {
  const scripts = new URL('../../scripts/', import.meta.url);
  const own = readdirSync(scripts)
    .filter(isRecorderFile)
    .filter((file) => /writeFileSync\([^)]*\bOUTPUT\b/.test(readFileSync(new URL(file, scripts), 'utf8')));
  assert.deepEqual(own, []);
});

// Which variables a nested CLI must not inherit is written once per recorder, each CLI's own list, and applied by
// scripts/cli-recording.ts (#534, #601).
test("every Codex or Claude recorder file strips the session's variables through the shared builder", () => {
  const scripts = new URL('../../scripts/', import.meta.url);
  const sources = readdirSync(scripts)
    .filter(isRecorderFile)
    .map((file) => ({ file, source: readFileSync(new URL(file, scripts), 'utf8') }));
  const filtering = sources.filter(({ source }) => /\b(?:INHERITED|inherited)\.test\(/.test(source));
  assert.deepEqual(
    filtering.map(({ file }) => file),
    [],
  );
  for (const recorder of RECORDERS) {
    const declaring = sources.filter(
      ({ file, source }) => file.startsWith(recorder) && /\bconst INHERITED\b/.test(source),
    );
    assert.equal(declaring.length, 1, recorder);
  }
});

// The recorder's own calls keep the substring rule: only this test reads the name standing whole (owner D6 A).
test('the recorder never asks for the whole-name rule', () => {
  const scripts = new URL('../../scripts/', import.meta.url);
  const asking = readdirSync(scripts)
    .filter((file) => file.startsWith('record-codex') && file !== 'record-codex-redaction.ts')
    .filter((file) => readFileSync(new URL(file, scripts), 'utf8').includes('wholeName'));
  assert.deepEqual(asking, []);
});

// A debug prompt-input output is saved with its items trimmed, as a call's session lines are (#534).
test('a prompt-input output keeps its items trimmed', () => {
  assert.deepEqual(redaction.promptInputFacts(JSON.stringify([PLANTED_TRIM])).items, [redaction.trimmed(PLANTED_TRIM)]);
  assert.notDeepEqual(redaction.trimmed(PLANTED_TRIM), PLANTED_TRIM);
});

// A call's files reach the fixtures through the Codex trimmed saves (#534): only the command fixture, which nothing
// trims, takes the shared line writer.
test("the Codex recorder saves a call's files through its own trimmed saves", () => {
  const source = readFileSync(new URL('../../scripts/record-codex.ts', import.meta.url), 'utf8');
  assert.equal(source.match(/\bcliRecording\.save\(/g), null);
  assert.equal(source.match(/\bcliRecording\.writeLines\(/g)?.length, 1);
  for (const call of [/\bredaction\.save\(OUTPUT\b/, /\bredaction\.writeLines\(/, /\bredaction\.promptInputFacts\(/])
    assert.match(source, call);
});
