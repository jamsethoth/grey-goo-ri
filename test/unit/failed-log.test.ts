import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import * as failedLog from '../../scripts/failed-log.ts';
import * as fakeCi from '../support/fake-ci.ts';

// A failed CI run's log, cut for the CI gate (#782).
const LOCATION = 'test at test\\unit\\add.test.ts:3:1';
const NAME = '✖ add joins strings (3ms)';
const ERROR = '  AssertionError: got 12, wanted 3';
const FRAMES = Array.from({ length: 1000 }, (_, index) => `      at frame ${index} (file:///add.test.ts)`);
// Neither is under the home directory or in the other, so only the directories the gate passes hide them.
const MAIN_CHECKOUT = resolve('/code/shared/repository');
const COMMON_DIRECTORY = resolve('/code/git-directories/repository.git');
const printed = (log: string) => failedLog.failedJobs(log, [MAIN_CHECKOUT, COMMON_DIRECTORY]).join('\n');

const job = (lines: string[], name = 'suite') => fakeCi.jobLog(name, ['✖ failing tests:', ...lines]);

// Redaction no longer recognises a local path that a cut ends inside, so each cut comes after it (#829). A directory
// the gate is not given stays in the text, so there a cut must leave the whole path or none of it. Only the path puts a
// slash in these logs, so a slash in the text is a piece of it. A job name that fills its room leaves none for the
// tests' names.
const FAILURE = ['test at add.test.ts:3:1', NAME, ERROR];
for (const { local, path, hidden = true } of [
  { local: 'the home directory', path: homedir() },
  { local: 'the temp directory', path: tmpdir() },
  { local: "the script's checkout", path: resolve(import.meta.dirname, '../..') },
  { local: 'the main checkout', path: MAIN_CHECKOUT },
  { local: 'the shared .git', path: COMMON_DIRECTORY },
  { local: 'a directory the gate is not given', path: resolve('/code/tools/another-checkout'), hidden: false },
  { local: 'such a directory with a space', path: resolve('/code/my tools/another-checkout'), hidden: false },
  { local: 'such a directory with a no-break space', path: resolve('/code/my\u00a0tools/checkout'), hidden: false },
  { local: 'such a directory with a tab', path: resolve('/code/my\ttools/another-checkout'), hidden: false },
  { local: 'such a directory with a CR', path: resolve('/code/my\rtools/another-checkout'), hidden: false },
])
  for (const { cut, log, kept = '\n✖ ' } of [
    { cut: "a failure's part", log: (pad: string) => job([...FAILURE, pad, ...FRAMES.map(() => path)]) },
    { cut: 'one long line', log: (pad: string) => job([...FAILURE, `${'x'.repeat(200)}${pad} ${path}`]) },
    {
      cut: "the failing tests' names",
      log: (pad: string) => job(FRAMES.map((_, index) => `✖ ${index}${pad} ${path}`)),
    },
    {
      cut: "forty jobs' names",
      log: (pad: string) => Array.from({ length: 40 }, (_, index) => job(FAILURE, `${index} ${pad} ${path}`)).join(''),
      kept: '\nfailed job: 39 ',
    },
    { cut: "one job's name", log: (pad: string) => job(FAILURE, `${pad} ${path}`) },
    {
      cut: "a step's name",
      log: (pad: string) => job(FAILURE).replaceAll('\tSuite\t', () => `\t${pad} ${path}\t`),
    },
  ])
    test(`no part of ${local} is left where the log's cut ends ${cut}`, () => {
      const wrong = Array.from({ length: 120 }, (_, length) => '.'.repeat(length)).filter((pad) => {
        const text = hidden ? printed(log(pad)) : printed(log(pad)).replaceAll(path, '');
        return /[\\/]/.test(text) || !text.includes(kept);
      });
      assert.deepEqual(wrong, []);
    });

test('a local path is hidden before its line is cut to 300 characters, so the text after it stays', () => {
  const text = printed(job([...FAILURE, `${MAIN_CHECKOUT} ${'x'.repeat(400)}`]));
  assert.ok(text.split('\n').includes(`[local] ${'x'.repeat(292)}`), text);
});

test("a line that ends just where a failure's part is cut stays whole", () => {
  // Each added character moves the cut by one, so over one line's length it falls at a line's end once.
  const path = resolve('/code/tools/another-checkout');
  const whole = Array.from({ length: path.length + 1 }, (_, length) =>
    printed(job([...FAILURE, '.'.repeat(length), ...FRAMES.map(() => path)])),
  ).filter((text) => text.split('\nfailed job: ')[0]!.endsWith(path));
  assert.equal(whole.length, 1);
});

for (const { kind, log } of [
  { kind: 'CRLF line ends', log: (text: string) => text.replaceAll('\n', '\r\n') },
  { kind: 'colour', log: (text: string) => text.replace(/(✖|test at) .*/g, '\x1b[31m$&\x1b[39m') },
])
  test(`a log with ${kind} keeps why a test failed, before a long stack`, () => {
    const lines = printed(log(fakeCi.jobLog('suite', ['✖ failing tests:', LOCATION, NAME, ERROR, ...FRAMES]))).split(
      '\n',
    );
    assert.ok(lines.includes(ERROR), lines.slice(0, 5).join('\n'));
    assert.equal(lines.at(-1), NAME);
  });

for (const { kind, name, failing } of [
  { kind: 'one failing test each', name: 'job', failing: 1 },
  { kind: 'more failing tests than fit', name: 'job', failing: 30 },
  { kind: 'long names', name: 'a job with a long name '.repeat(3), failing: 1 },
])
  test(`the headings of forty failed jobs with ${kind} count toward the 5,000 characters`, () => {
    const tests = Array.from({ length: failing }, (_, index) => [LOCATION, `✖ case ${index} (1ms)`, ERROR]).flat();
    const logs = Array.from({ length: 40 }, (_, index) =>
      fakeCi.jobLog(`${index} ${name}`, ['✖ failing tests:', ...tests, ...FRAMES]),
    );
    const text = printed(logs.join(''));
    assert.ok(text.length <= 5000, `${text.length} characters`);
    assert.equal(text.match(/^failed job: /gm)?.length, 40);
  });

// Three rules that hold today and had no test.
const failures = (count: number) =>
  Array.from({ length: count }, (_, index) => [LOCATION, `✖ case ${index} (1ms)`, ERROR, ...FRAMES]).flat();

test('each failure is cut to its share, so the text stays within 5,000 characters', () => {
  const text = printed(fakeCi.jobLog('suite', ['✖ failing tests:', ...failures(2)]));
  assert.ok(text.length <= 5000, `${text.length} characters`);
  assert.equal(text.split(ERROR).length - 1, 2);
});

test('with more failing tests than fit, those shown keep their error', () => {
  const text = printed(fakeCi.jobLog('suite', ['✖ failing tests:', ...failures(60)]));
  const shown = text.split(LOCATION).length - 1;
  assert.ok(shown > 0 && shown < 60, `${shown} shown`);
  assert.equal(text.split(ERROR).length - 1, shown);
});

test("a todo case in node's closing list is not shown as a failure", () => {
  const todo = [LOCATION, '⚠ a todo case (1ms)', '  Error: not written yet'];
  const text = printed(fakeCi.jobLog('suite', ['✖ failing tests:', ...todo, LOCATION, NAME, ERROR]));
  assert.ok(text.includes(ERROR), text);
  assert.ok(!text.includes('not written yet'), text);
});
