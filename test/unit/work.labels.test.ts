import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as labels from '../../lib/labels.ts';
import * as run from '../../lib/run.ts';
import * as work from '../../lib/work.ts';
import * as abandonableTicket from '../support/abandonable-ticket.ts';
import type * as fakeGh from '../support/fake-gh.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';

// One label of each family gg writes, one from each builder of GgLabels, so a family added there is held here too. A
// person's own label is no gg label and stays.
type Builder = (subject: string, detail: string) => string;
const gg = labels.labelsFor('gg');
const EVERY_FAMILY = Object.entries(gg)
  .filter(([name]) => name !== 'parse')
  .map(([, build]) => (build as Builder)('approve', 'approved'));
const OWN_LABEL = 'bug';

// The labels each issue edit after call `from` removes, one list per edit.
const removals = (fake: fakeGh.FakeGh, from: number) =>
  fake.calls
    .slice(from)
    .filter(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--remove-label'))
    .map(({ args }) => args.filter((_, index) => args[index - 1] === '--remove-label'));

test('the label corpus has one label of each family labels.parse reads', () => {
  assert.deepEqual(
    EVERY_FAMILY.map((label) => gg.parse(label)?.family),
    ['state', 'await', 'decide'],
  );
});

// Both verbs drop the Approval Request a Decide Label answers, so one left after them says a Decision stands where
// none does (#698, Q1 A).
test('gg work abandon removes every State, Await and Decide Label in one update and names them', async (t) => {
  const { fake, options } = abandonableTicket.seed(t);
  for (const label of [...EVERY_FAMILY, OWN_LABEL]) fake.labels.add(label);
  const text = await work.abandon(options);
  assert.deepEqual([...fake.labels], [OWN_LABEL], "every gg label goes and the person's own stays");
  assert.deepEqual(removals(fake, 0), [[abandonableTicket.IN_PROGRESS, ...EVERY_FAMILY]], 'in one update');
  for (const label of EVERY_FAMILY) assert.ok(text.includes(` ${label}`), `abandon names ${label}`);
});

test('gg work resume removes every State, Await and Decide Label in one update', async (t) => {
  const fixture = await stoppedTicket.faulted(t);
  for (const label of [...EVERY_FAMILY, OWN_LABEL]) fixture.gh.labels.add(label);
  const before = fixture.gh.calls.length;
  await run.runTarget({ ...fixture.options, resume: { vertex: 'green' } });
  // The resume's own update is the first label removal after it starts; the Run it hands on to edits labels later.
  const [removed] = removals(fixture.gh, before);
  for (const label of EVERY_FAMILY) assert.ok(removed?.includes(label), `resume removes ${label}`);
  assert.ok(!removed?.includes(OWN_LABEL), "the person's own label stays");
});
