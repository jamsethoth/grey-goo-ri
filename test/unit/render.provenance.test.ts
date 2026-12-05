// Provenance: one row for each Vertex and Agent that ran there, counted from each call's saved evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as marker from '../../lib/marker.ts';
import type * as record from '../../lib/record.ts';
import * as render from '../../lib/render.ts';

// The Agent each call of the case below ran as, saved before record version 7 named it or the fallback entry that
// picked it (#611 Q2 A).
const UNNAMED_OPUS = { agent: null, fallback: null, harness: 'claude', model: 'opus', effort: 'high' };

test('provenance counts one call per Attempt and a resumed Session once', () => {
  const markerAt = (vertex: string, action: string, recovery: number, attempt: number) =>
    marker.formatMarker({ execution: 'e1', vertex, visit: 1, action, recovery, run: 'r1', attempt });
  const usage = (input: number, cached: number, output: number) => ({
    inputTokens: input,
    cacheReadTokens: cached,
    outputTokens: output,
  });
  // Each Attempt's completion saves its own usage.delta; the Session keeps only the last cumulative usage.
  const call = (actionMarker: string, delta: ReturnType<typeof usage>) => [
    { step: 'intent', actionMarker, effect: 'call', payload: {}, evidence: null },
    { step: 'evidence', actionMarker, effect: 'call', payload: null, evidence: { usageDelta: delta } },
    { step: 'complete', actionMarker, effect: 'call', payload: null, evidence: null },
  ];
  const session = (vertex: string, cumulative: ReturnType<typeof usage>) => ({
    vertex,
    harness: 'claude',
    model: 'opus',
    effort: 'high',
    personaName: 'tdd.md',
    personaHash: 'abcdef0123456789',
    cumulativeUsage: cumulative,
  });
  const executionRecord = {
    sessions: {
      // The recovery pass resumed red's Session, so its cumulative usage holds red's tokens too.
      'red/1/red': session('red', usage(130, 10, 13)),
      'green/1/green': session('green', usage(60, 0, 6)),
    },
    writeAheadLog: [
      ...call(markerAt('red', 'red', 0, 1), usage(100, 10, 10)),
      ...call(markerAt('red', 'red', 1, 1), usage(30, 0, 3)),
      // A commit's evidence is not a call's, so it counts nothing.
      {
        step: 'evidence',
        actionMarker: markerAt('red', 'commit', 1, 1),
        effect: 'commit',
        payload: null,
        evidence: { sha: 'abc' },
      },
      // A parse retry: two Attempts of one Action, each one call.
      ...call(markerAt('green', 'green', 0, 1), usage(50, 0, 5)),
      ...call(markerAt('green', 'green', 0, 2), usage(60, 0, 6)),
    ],
  };
  const row = (vertex: string, calls: number, tokens: ReturnType<typeof usage>) => ({
    vertex,
    ...UNNAMED_OPUS,
    persona: 'tdd.md',
    personaHash: 'abcdef012345',
    calls,
    ...tokens,
  });
  assert.deepEqual(render.provenance(executionRecord as unknown as record.ExecutionRecord), [
    row('red', 2, usage(130, 10, 13)),
    row('green', 2, usage(110, 0, 11)),
  ]);
});

// ADR 0037 point 8, #611 Q2 A: one row for each Vertex and each Agent that ran there, read from each call's saved
// evidence: the Agent's name and the fallback entry that picked it, null when the Vertex's own Agent ran.
const TAKEN_ON_QUOTA = { from: 'implementer', entry: 0, matched: { 'failure.class': 'quota' } };
const agentAs = (name: string, model: string, persona: string) => ({
  name,
  harness: 'fake',
  model,
  effort: 'high',
  persona,
  personaHash: `${persona}-hash-0123456789`,
});
// Attempt n of a Vertex's agent Action, by `agent`, picked by `fallback`: n calls' worth of tokens.
const agentCall = (
  vertex: string,
  attempt: number,
  agent: ReturnType<typeof agentAs>,
  fallback: typeof TAKEN_ON_QUOTA | null,
) => ({
  step: 'evidence',
  actionMarker: marker.formatMarker({
    execution: 'e1',
    vertex,
    visit: 1,
    action: vertex,
    recovery: 0,
    run: 'r1',
    attempt,
  }),
  effect: 'call',
  payload: null,
  evidence: { usageDelta: { inputTokens: 10 * attempt, cacheReadTokens: 0, outputTokens: attempt }, agent, fallback },
});

test('provenance gives one row for each Vertex and Agent, with the Agent and the entry that picked it', () => {
  const implementer = agentAs('implementer', 'model-x', 'implementer.md');
  const backup = agentAs('backup', 'model-y', 'backup.md');
  const reviewer = agentAs('reviewer', 'model-r', 'reviewer.md');
  const executionRecord = {
    sessions: {},
    writeAheadLog: [
      agentCall('green', 1, implementer, null),
      agentCall('green', 2, backup, TAKEN_ON_QUOTA),
      agentCall('green', 3, backup, TAKEN_ON_QUOTA),
      agentCall('reviewer', 1, reviewer, null),
    ],
  };
  const row = (
    vertex: string,
    agent: ReturnType<typeof agentAs>,
    fallback: typeof TAKEN_ON_QUOTA | null,
    [calls, inputTokens, outputTokens]: [number, number, number],
  ) => ({
    vertex,
    agent: agent.name,
    fallback,
    harness: 'fake',
    model: agent.model,
    effort: 'high',
    persona: agent.persona,
    personaHash: agent.personaHash.slice(0, 12),
    calls,
    inputTokens,
    cacheReadTokens: 0,
    outputTokens,
  });
  assert.deepEqual(render.provenance(executionRecord as unknown as record.ExecutionRecord), [
    row('green', implementer, null, [1, 10, 1]),
    row('green', backup, TAKEN_ON_QUOTA, [2, 50, 5]),
    row('reviewer', reviewer, null, [1, 10, 1]),
  ]);
});

// A Visit a version 6 gg entered and this one resumed saves calls that name no Agent beside calls of the same Agent
// that do: they are one Agent's calls, so one row (#611 review F8).
test("provenance counts a call that names no Agent in its Vertex's row of the same Agent", () => {
  const implementer = agentAs('implementer', 'model-x', 'implementer.md');
  const named = agentCall('green', 1, implementer, null);
  const unnamed = { ...named, evidence: { usageDelta: named.evidence.usageDelta } };
  const executionRecord = {
    sessions: {
      'green/1/green': {
        vertex: 'green',
        harness: 'fake',
        model: 'model-x',
        effort: 'high',
        personaName: 'implementer.md',
        personaHash: implementer.personaHash,
      },
    },
    writeAheadLog: [unnamed, agentCall('green', 2, implementer, null)],
  };
  assert.deepEqual(
    render
      .provenance(executionRecord as unknown as record.ExecutionRecord)
      .map((row) => [row.agent, row.calls, row.inputTokens]),
    [['implementer', 2, 30]],
  );
});

// #611 review F10: each call counts under the name its evidence holds. A call naming no Agent (saved by a version 6
// gg) ran as its Vertex's own Agent, so it joins the one own-Agent row of its Vertex and profile, else keeps its own
// row; an inline Agent's call names null on purpose and never joins. Every evidence shape, beside each named row of
// the same profile, in either order.
const PROFILE = agentAs('implementer', 'model-x', 'p.md');
const UNNAMED_PROFILE = Object.fromEntries(Object.entries(PROFILE).filter(([key]) => key !== 'name'));
type Identity = { agent: string | null; fallback: string | null; legacy: boolean };
const EVIDENCE_SHAPES: Record<string, { evidence: Record<string, unknown>; identity: Identity }> = {
  'a named own': {
    evidence: { agent: PROFILE, fallback: null },
    identity: { agent: 'implementer', fallback: null, legacy: false },
  },
  'a named fallback': {
    evidence: { agent: { ...PROFILE, name: 'backup' }, fallback: TAKEN_ON_QUOTA },
    identity: { agent: 'backup', fallback: 'implementer', legacy: false },
  },
  'an inline': {
    evidence: { agent: { ...PROFILE, name: null }, fallback: null },
    identity: { agent: null, fallback: null, legacy: false },
  },
  'a version 6 cut-off': {
    evidence: { agent: UNNAMED_PROFILE },
    identity: { agent: null, fallback: null, legacy: true },
  },
  'a version 6': { evidence: {}, identity: { agent: null, fallback: null, legacy: true } },
};
const NEIGHBOURS = ['a named own', 'a named fallback'] as const;

// The rows the rule above gives, as [agent, fallback's from, calls], sorted.
function expectedRows(shape: Identity, neighbour: Identity) {
  const joins =
    (shape.legacy && neighbour.fallback === null) ||
    (!shape.legacy && shape.agent === neighbour.agent && shape.fallback === neighbour.fallback && shape.agent !== null);
  const rows = joins
    ? [[neighbour.agent, neighbour.fallback, 2]]
    : [
        [shape.agent, shape.fallback, 1],
        [neighbour.agent, neighbour.fallback, 1],
      ];
  return rows.map((row) => JSON.stringify(row)).sort();
}

for (const [shapeName, shape] of Object.entries(EVIDENCE_SHAPES)) {
  for (const neighbourName of NEIGHBOURS) {
    for (const shapeFirst of [true, false]) {
      const order = shapeFirst ? 'before' : 'after';
      test(`provenance counts ${shapeName} call ${order} ${neighbourName} call of its profile by its evidence`, () => {
        const callOf = (attempt: number, evidence: Record<string, unknown>) => ({
          step: 'evidence',
          actionMarker: marker.formatMarker({
            execution: 'e1',
            vertex: 'green',
            visit: 1,
            action: 'green',
            recovery: 0,
            run: 'r1',
            attempt,
          }),
          effect: 'call',
          payload: null,
          evidence: { usageDelta: { inputTokens: 10, cacheReadTokens: 0, outputTokens: 1 }, ...evidence },
        });
        const calls = [callOf(1, shape.evidence), callOf(2, EVIDENCE_SHAPES[neighbourName]!.evidence)];
        const executionRecord = {
          sessions: {
            'green/1/green': {
              vertex: 'green',
              harness: PROFILE.harness,
              model: PROFILE.model,
              effort: PROFILE.effort,
              personaName: PROFILE.persona,
              personaHash: PROFILE.personaHash,
            },
          },
          writeAheadLog: shapeFirst ? calls : calls.reverse(),
        };
        const rows = render
          .provenance(executionRecord as unknown as record.ExecutionRecord)
          .map((row) => JSON.stringify([row.agent, row.fallback?.from ?? null, row.calls]))
          .sort();
        assert.deepEqual(rows, expectedRows(shape.identity, EVIDENCE_SHAPES[neighbourName]!.identity));
      });
    }
  }
}
