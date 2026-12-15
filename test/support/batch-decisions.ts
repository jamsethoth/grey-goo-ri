// The items of the owner's batch as this repository's review and QA schemas hold them: each finding, question and
// choice with its id, and the options, recommendation and evidence the owner decides it from (#699, #717).
import { readFileSync } from 'node:fs';

// An option as the review and QA schemas hold it: its how (`text`), why, benefit and cost.
export const option = (id: string, topic: string) => ({
  id,
  text: `${topic} option ${id}`,
  why: `${topic} why ${id}`,
  benefit: `${topic} benefit ${id}`,
  cost: `${topic} cost ${id}`,
});

// The options each list of a review's or QA's response offers the owner, in the words of the batch's reply line (#717).
const OFFERED = { findings: ['fix', 'leave'], forOwner: ['A', 'B'], choices: ['keep', 'reverse'] };
export type BatchList = keyof typeof OFFERED;
// What the owner decides item `id` of `list` from: its options, the recommended one and the evidence for it.
export const decision = (id: string, list: BatchList) => ({
  options: OFFERED[list].map((offered) => option(offered, id)),
  recommendation: `${OFFERED[list][0]}, for ${id}`,
  evidence: `the ${id} evidence`,
});
// The `fields` the schemas declare for an item of `list`, so a Flow whose schemas lack the options still runs. Green
// removes this with the schema change: the schemas are strict, so a missing field then fails the Visit (#717).
const ITEM_LISTS = (
  JSON.parse(readFileSync(new URL('../../.agents/gg/review.schema.json', import.meta.url), 'utf8')) as {
    properties: Record<BatchList, { items: { properties: object } }>;
  }
).properties;
const declared = (list: BatchList, fields: object) =>
  Object.fromEntries(Object.entries(fields).filter(([field]) => field in ITEM_LISTS[list].items.properties));

// The lists of a review's or QA's batch items, each item given what the case leaves out: the id its Agent numbers it
// by, `R1`, `R2` for the review's, `A1` for QA's, over its findings, then its questions, then its choices (#699 Q3 A),
// and its decision fields.
export interface BatchLists {
  findings?: object[];
  items?: object[];
  choices?: object[];
}
export function numbered(prefix: string, { findings = [], items = [], choices = [] }: BatchLists) {
  let count = 0;
  const number = (list: BatchList, listed: object[]): object[] =>
    listed.map((item) => {
      const id = `${prefix}${(count += 1)}`;
      return { id, ...declared(list, decision(id, list)), ...item };
    });
  return {
    findings: number('findings', findings),
    forOwner: number('forOwner', items),
    choices: number('choices', choices),
  };
}
