// A Visit whose answer a Check sent back: what gg holds of the answer the next pass replaces, and where the Run goes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as interpreter from '../../lib/interpreter.ts';
import type * as record from '../../lib/record.ts';
import { laterRun } from '../support/approval-flow.ts';
import * as caseDatabase from '../support/case-database.ts';
import { visited } from '../support/example-run.ts';
import { loadTicket } from '../support/execution-reads.ts';
import { gatedFixture, type Answer } from '../support/gated-visit.ts';
import * as golden from '../support/golden.ts';

// The ids the saved record holds, by Check, as each pass's call starts, so a Run restarted from there has them (#813).
async function savedMarks(t: TestContext, ...given: [Answer[], Record<string, object>, object?]) {
  const fixture = await gatedFixture(t, ...given);
  const saved: unknown[] = [];
  const run = fixture.harness.run;
  fixture.harness.run = (call) => {
    const { markedIds } = loadTicket(fixture).visitState!;
    saved.push(markedIds ? Object.fromEntries(markedIds) : 'none');
    return run(call);
  };
  await interpreter.runExecution(fixture.options);
  return saved;
}
const ASKED = { none: 'items', where: { kind: 'wrong' }, unnamedIn: { list: 'questions', field: 'about' } };
const BEST_ASKED = { ...ASKED, where: { kind: 'best' } };
const NONE_RIGHT = { none: 'items', where: { kind: 'right' } };

test('a send-back saves the ids each Check marked in the response it replaces, whichever Check failed', async (t) => {
  const wrong = [
    { id: 'I1', kind: 'wrong' as const },
    { id: 'I2', kind: 'wrong' as const },
  ];
  const right = { id: 'I3', kind: 'right' as const };
  const best = { id: 'I4', kind: 'best' as const };
  const twice = (answer: Answer) => [answer, answer];
  const saved = {
    'one of two left unasked': await savedMarks(t, twice({ items: wrong, questions: [{ about: ['I1'] }] }), {
      asked: ASKED,
    }),
    'all asked, another Check failed': await savedMarks(
      t,
      twice({ items: [...wrong, right], questions: [{ about: ['I1', 'I2'] }] }),
      { asked: ASKED, right: NONE_RIGHT },
    ),
    'two Checks that mark': await savedMarks(t, twice({ items: [...wrong, best], questions: [] }), {
      asked: ASKED,
      bestAsked: BEST_ASKED,
    }),
    'nothing marked': await savedMarks(t, twice({ items: [right], questions: [] }), {
      asked: ASKED,
      right: NONE_RIGHT,
    }),
  };
  assert.deepEqual(saved, {
    'one of two left unasked': ['none', { asked: ['I1', 'I2'] }],
    'all asked, another Check failed': ['none', { asked: ['I1', 'I2'] }],
    'two Checks that mark': ['none', { asked: ['I1', 'I2'], bestAsked: ['I4'] }],
    'nothing marked': ['none', 'none'],
  });
});

test('a second send-back keeps the ids the first one saved, each once', async (t) => {
  const answers: Answer[] = [
    { items: [{ id: 'I1', kind: 'wrong' }], questions: [] },
    {
      items: [
        { id: 'I1', kind: 'right' },
        { id: 'I2', kind: 'wrong' },
      ],
      questions: [],
    },
    {
      items: [
        { id: 'I1', kind: 'wrong' },
        { id: 'I2', kind: 'wrong' },
      ],
      questions: [],
    },
    { items: [], questions: [] },
  ];
  const saved = await savedMarks(t, answers, { asked: ASKED }, { recover: { max: 3, brief: 'again.md' } });
  assert.deepEqual(saved, ['none', { asked: ['I1'] }, { asked: ['I1', 'I2'] }, { asked: ['I1', 'I2'] }]);
});

// gatedFixture's Visit routed as a review is: an answer that marks an item goes to `owner`, any other to `fix`, and one
// whose last pass still fails `asked` to needs-human.
async function routedFixture(t: TestContext, answers: Answer[], gates: Record<string, object> = {}) {
  const fixture = await gatedFixture(
    t,
    answers,
    { asked: ASKED, marked: { none: 'items', where: ASKED.where }, ...gates },
    {
      claimTokens: { ok: { requires: ['asked', ...Object.keys(gates)] }, blocked: { stop: true } },
      recover: { max: answers.length - 1, brief: 'again.md' },
      passed: [{ when: { 'check.marked': 'failed' }, outcome: 'ask' }],
      failed: [{ when: { 'check.asked': 'failed' }, outcome: 'not-asked' }],
      otherwise: 'fix',
    },
  );
  golden.configure(fixture, (configured) => {
    configured.procedures.note = { actions: [{ id: 'say', do: 'comment', target: 'ticket', body: 'plain.md' }] };
    const { vertices } = configured.flows.golden!.ticket;
    vertices.list!.route = { ask: 'owner', fix: 'fix' };
    vertices.owner = { procedure: 'note' };
    vertices.fix = { procedure: 'note' };
  });
  return fixture;
}
// How many answers the Visit took, then where the Run went.
async function routeOf(t: TestContext, ...given: [Answer[], Record<string, object>?]) {
  const fixture = await routedFixture(t, ...given);
  await interpreter.runExecution(fixture.options);
  return [fixture.harness.calls.length, ...visited(fixture)].join(' > ');
}
type Kind = Answer['items'][number]['kind'];
const answering = (items: Record<string, Kind>, ...about: string[]): Answer => ({
  items: Object.entries(items).map(([id, kind]) => ({ id, kind })),
  questions: [{ about }],
});

test('a sent-back answer that drops a mark stops the Visit, however it drops it, whatever sent it back', async (t) => {
  const unasked = answering({ I1: 'wrong' });
  const twoMarked = answering({ I1: 'wrong', I2: 'wrong' });
  const faulty = answering({ I1: 'wrong', I3: 'right' }, 'I1');
  const routes = {
    unmarked: await routeOf(t, [unasked, answering({ I1: 'right' })]),
    'unmarked, its question kept': await routeOf(t, [unasked, answering({ I1: 'right' }, 'I1')]),
    'left out': await routeOf(t, [unasked, answering({})]),
    'one of two unmarked': await routeOf(t, [twoMarked, answering({ I1: 'wrong', I2: 'right' }, 'I1')]),
    'one of two left out': await routeOf(t, [twoMarked, answering({ I2: 'wrong' }, 'I2')]),
    'unmarked after another fault': await routeOf(t, [faulty, answering({ I1: 'best' })], { right: NONE_RIGHT }),
    'left out after another fault': await routeOf(t, [faulty, answering({})], { right: NONE_RIGHT }),
    'unmarked two passes before': await routeOf(t, [
      unasked,
      answering({ I1: 'right', I2: 'wrong' }),
      answering({ I2: 'wrong' }, 'I2'),
    ]),
  };
  assert.deepEqual(routes, {
    unmarked: '2 > list > needs-human',
    'unmarked, its question kept': '2 > list > needs-human',
    'left out': '2 > list > needs-human',
    'one of two unmarked': '2 > list > needs-human',
    'one of two left out': '2 > list > needs-human',
    'unmarked after another fault': '2 > list > needs-human',
    'left out after another fault': '2 > list > needs-human',
    'unmarked two passes before': '3 > list > needs-human',
  });
});

test('a sent-back answer that dropped no mark, or marks the item again, goes on', async (t) => {
  const unasked = answering({ I1: 'wrong' });
  const asked = answering({ I1: 'wrong' }, 'I1');
  const faulty = answering({ I3: 'right' });
  const routes = {
    'kept and asked': await routeOf(t, [unasked, asked]),
    'kept beside a new one, both asked': await routeOf(t, [
      unasked,
      answering({ I1: 'wrong', I2: 'wrong' }, 'I1', 'I2'),
    ]),
    'marked by two Checks, each its own': await routeOf(
      t,
      [answering({ I1: 'wrong', I4: 'best' }), answering({ I1: 'wrong', I4: 'best' }, 'I1', 'I4')],
      { bestAsked: BEST_ASKED },
    ),
    'none marked, another fault corrected': await routeOf(t, [faulty, answering({ I3: 'best' })], {
      right: NONE_RIGHT,
    }),
    'unmarked, then marked again and asked': await routeOf(t, [unasked, answering({ I1: 'right' }), asked]),
  };
  assert.deepEqual(routes, {
    'kept and asked': '2 > list > owner > needs-human',
    'kept beside a new one, both asked': '2 > list > owner > needs-human',
    'marked by two Checks, each its own': '2 > list > owner > needs-human',
    'none marked, another fault corrected': '2 > list > fix > needs-human',
    'unmarked, then marked again and asked': '3 > list > owner > needs-human',
  });
});

// The Run of a Visit whose sent-back answer drops the mark, gg dying in place of save number `save` of those holding an
// answer, and a later Run going on: the pass it died in, or null when the first Run ended before that save, and where
// the Runs went.
async function diedAt(t: TestContext, save: number) {
  const fixture = await routedFixture(t, [answering({ I1: 'wrong' }), answering({ I1: 'right' })]);
  let saves = 0;
  let pass: number | null = null;
  const alive = caseDatabase.onSave(t, (next) => {
    const { visitState } = next as record.ExecutionRecord;
    if (pass === null && (!visitState?.response || ++saves < save)) return;
    pass ??= visitState!.recovery;
    throw new interpreter.CrashError(`gg died in place of save ${save}`);
  });
  await interpreter.runExecution(fixture.options).catch(() => null);
  alive();
  if (pass !== null) await laterRun(fixture);
  return { save, pass, route: visited(fixture).join(' > ') };
}

test('a mark dropped by a sent-back answer stops the Visit wherever gg died and restarted', async (t) => {
  const deaths = [];
  for (let died = await diedAt(t, 1); died.pass !== null; died = await diedAt(t, died.save + 1)) deaths.push(died);
  assert.deepEqual([...new Set(deaths.map(({ pass }) => pass))], [0, 1], 'gg died in both passes');
  assert.deepEqual(
    deaths.filter(({ route }) => route !== 'list > needs-human'),
    [],
  );
});
