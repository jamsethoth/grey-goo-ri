import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as realClis from '../../lib/harnesses/real-clis.ts';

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
