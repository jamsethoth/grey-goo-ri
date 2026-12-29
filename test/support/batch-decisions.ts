// The items of the owner's batch as this repository's review and QA schemas hold them: each finding, question and
// choice with its id, and the options, recommendation and evidence the owner decides it from (#699, #717).

import * as exampleRun from './example-run.ts';
import type * as fakeHarness from './fake-harness.ts';

// An option as the review and QA schemas hold it: its name, its how, why, benefit, cost and probe in short, and the
// same five in full, the how as `text` (#725, #765).
export const option = (id: string, topic: string) => ({
  id,
  name: `${topic} name ${id}`,
  how: `${topic} how ${id}`,
  why: `${topic} why ${id}`,
  benefit: `${topic} benefit ${id}`,
  cost: `${topic} cost ${id}`,
  probe: `${topic} probe ${id}`,
  text: `${topic} option ${id}`,
  fullWhy: `${topic} full why ${id}`,
  fullBenefit: `${topic} full benefit ${id}`,
  fullCost: `${topic} full cost ${id}`,
  fullProbe: `${topic} full probe ${id}`,
});

// The lines above an item's options, which say why it matters to the owner, and the case against the one recommended
// (#765).
export const context = (topic: string) => ({
  whatGoesWrong: `what goes wrong with ${topic}`,
  whenItHappens: `when ${topic} happens`,
  whyItMatters: `why ${topic} matters`,
  howWeKnow: `how we know of ${topic}`,
  caseAgainst: `the case against the ${topic} recommendation`,
});

// The options each list of a review's or QA's response offers the owner, in the words of the batch's reply line (#717).
const OFFERED = { findings: ['fix', 'leave'], forOwner: ['A', 'B'], choices: ['keep', 'reverse'] };
export type BatchList = keyof typeof OFFERED;
// What the owner decides item `id` of `list` from: its context, its options, the recommended one and
// the evidence for it.
export const decision = (id: string, list: BatchList) => ({
  ...context(id),
  options: OFFERED[list].map((offered) => option(offered, id)),
  recommendation: `${OFFERED[list][0]}, for ${id}`,
  evidence: `the ${id} evidence`,
});

// The lists of a review's or QA's batch items, each item given what the case leaves out: the id its Agent numbers it
// by, `R1`, `R2` for the review's, `A1` for QA's, over its findings, then its questions, then its choices (#699 Q3 A),
// and its decision fields. An item a later response brings back names its own id (#722).
export interface BatchLists {
  findings?: object[];
  items?: object[];
  choices?: { id?: string; text: string; evidence: string }[];
  // The earlier items that no longer stand (#722).
  settled?: { id: string; text: string; state: 'answered' | 'settled'; why: string }[];
}
export function numbered(prefix: string, { findings = [], items = [], choices = [], settled = [] }: BatchLists) {
  let count = 0;
  const number = (list: BatchList, listed: object[]): object[] =>
    listed.map((item) => {
      const { id = `${prefix}${(count += 1)}` } = item as { id?: string };
      return { id, ...decision(id, list), ...item };
    });
  return {
    findings: number(
      'findings',
      findings.map((finding) => ({ ownerDecides: false, ...finding })),
    ),
    forOwner: number(
      'forOwner',
      items.map((item) => ({ findings: [], ...item })),
    ),
    choices: number('choices', choices),
    settled,
  };
}

// answer-owner's Visit `visit` after a reply that decides nothing: `findings` stay open and nothing is kept (#805).
export const leavesOpen = (visit: number, findings: object[]) => ({
  [exampleRun.call('answer-owner', visit, 'answer')]: {
    files: {},
    response: {
      claim: 'ok',
      reason: 'none',
      summary: 'The reply decides nothing.',
      replies: [],
      kept: [],
      findings,
      items: [],
      choices: [],
      qaFindings: [],
      qaItems: [],
      qaChoices: [],
      diagnosis: '',
    },
  },
});

type Listed = { id: string; issue?: string; text?: string };
// `scripted` with each later review's and QA's response also settling the earlier items it leaves out, as the Agent is
// asked to (#722): a case whose subject is not the items' history scripts only the new ones.
export function settling(scripted: fakeHarness.ScriptedResponses): fakeHarness.ScriptedResponses {
  const completed = { ...scripted };
  const agentActions = [
    ['reviewer', 'review'],
    ['qa', 'qa'],
  ] as const;
  for (const [vertex, action] of agentActions) {
    const earlier = new Map<string, string>();
    for (const visit of Object.keys(scripted).keys()) {
      const key = exampleRun.call(vertex, visit + 1, action);
      const response = scripted[key]?.response as Record<string, Listed[]> | undefined;
      if (!response) continue;
      const { findings = [], forOwner = [], choices = [], settled = [] } = response;
      const listed = [...findings, ...forOwner, ...choices, ...settled];
      const leftOut = [...earlier]
        .filter(([id]) => !listed.some((item) => item.id === id))
        .map(([id, text]) => ({ id, text, state: 'settled', why: 'The code it names changed.' }));
      for (const { id, issue, text } of listed) earlier.set(id, (issue ?? text)!);
      completed[key] = { ...scripted[key], response: { ...response, settled: [...settled, ...leftOut] } };
    }
  }
  return completed;
}
