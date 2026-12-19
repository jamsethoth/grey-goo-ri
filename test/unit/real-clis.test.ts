import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delimiter, join, sep } from 'node:path';
import * as realClis from '../../lib/harnesses/real-clis.ts';
import * as caseEnv from '../support/case-env.ts';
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
// changes, so on Windows a guarded PATH keeps only absolute entries (#743 review F1).
test(
  "a guarded call's PATH on Windows keeps no relative entry",
  { skip: process.platform !== 'win32' && 'outside Windows the guard puts its stand-ins first and keeps PATH' },
  (t) => {
    const absolute = join(tempDirectory.tempDirectory(t, 'gg guarded path-'), 'tools');
    caseEnv.caseEnv(t, { PATH: ['tools', `.${sep}tools`, absolute].join(delimiter) });
    const env = realClis.commandEnv({ agent: AGENT, access: 'read-only', runDirectory: absolute });
    const guarded = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    assert.deepEqual(guarded?.split(delimiter), [absolute]);
  },
);
