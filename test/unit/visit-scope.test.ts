import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as record from '../../lib/record.ts';
import type * as visit from '../../lib/visit.ts';
import * as visitScope from '../../lib/visit-scope.ts';
import * as startedCall from '../support/started-call.ts';

const signal: visit.CheckSignal = { id: 'test', kind: 'command', state: 'passed', tree: 't1' };
const run: visit.CheckRun = { output: 'ok', reason: null, failure: null, recoverable: false };
const state = { checks: new Map([['test', signal]]), runs: new Map([['test', run]]) };

// The validator admits only Check ids the Procedure declares, and every Check runs before an effect reads it, so a
// result that is missing is a broken record, and the error names the Action rather than a property of undefined.
test('a saved Check result is read by its Action id, and a missing one is named', () => {
  assert.equal(visitScope.checkSignal(state, 'test'), signal);
  assert.equal(visitScope.checkRun(state, 'test'), run);
  assert.throws(() => visitScope.checkSignal(state, 'constructor'), /Check "constructor" has no saved result/);
  assert.throws(() => visitScope.checkRun(state, '__proto__'), /Check "__proto__" has no saved run/);
});

// The validator types an Agent's startCommit in its own Visit too, so a name it admits there has its value (#785).
test("a Visit's own Actions read the commit its Agent's call started from", () => {
  const review = { vertex: 'reviewer', visit: 1, action: 'review' };
  const executionRecord = {
    outputs: [{ ...review, value: { response: { claim: 'ok' } } }],
    writeAheadLog: [startedCall.startedCall(review, 'c1')],
    configurationSnapshot: { inputs: {} },
  } as unknown as record.ExecutionRecord;

  const scope = visitScope.visitScope(executionRecord, review);

  assert.deepEqual(scope.review, { response: { claim: 'ok' }, startCommit: 'c1' });
});

// Two Vertices may share a Procedure, so an Action id and a Visit number do not name one call (#785).
test("an Agent's start commit is its own call's, not another Vertex's of the same Action id", () => {
  const red = { vertex: 'red', visit: 1, action: 'red' };
  const executionRecord = {
    outputs: [{ ...red, value: { response: { claim: 'ok' } } }],
    writeAheadLog: [
      startedCall.startedCall(red, 'c1'),
      startedCall.startedCall({ ...red, vertex: 'senior-red' }, 'c2'),
    ],
    configurationSnapshot: { inputs: {} },
  } as unknown as record.ExecutionRecord;

  const scope = visitScope.visitScope(executionRecord, red);

  assert.deepEqual(scope.red, { response: { claim: 'ok' }, startCommit: 'c1' });
});
