import { test } from 'node:test';
import { readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as fallback from '../../lib/fallback.ts';
import * as outcome from '../../lib/outcome.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// Who reviews in this repository's own Flow (.agents/gg/): Codex, and reviewer-opus, of the model family that wrote the
// change, when Codex cannot run or has had its two reviews (#612).

// The Agents as gg.json writes them, with the keys these cases read.
const agents = () =>
  repositoryFlow.source().agents as Record<
    string,
    repositoryFlow.RepositoryAgent & { model?: string; effort?: string; fallback?: fallback.Entry[] }
  >;

// The Agent that runs the review, by gg.json's own fallback lists, which the golden Run's Agents leave out. `failure`
// is what the Visit's last Attempt, the reviewer's, failed with.
function reviewing({
  visit,
  failure,
  quota = [],
  unavailable = [],
}: {
  visit?: number;
  failure?: { failureClass: string } | { outcome: string };
  quota?: string[];
  unavailable?: string[];
}) {
  const start = repositoryFlow.source().flows.default!.ticket.vertices.reviewer!.use!;
  const last = failure && ({ agent: start, resolution: failure } as unknown as NonNullable<fallback.Walk['last']>);
  const run = { quota: new Set(quota), unavailable: new Set(unavailable) };
  return fallback.choose({ start, agents: new Map(Object.entries(agents())), vertex: 'reviewer', visit, last, run })
    .agent;
}

// Q2 A: the model and effort gg-ticket reviews with, so #617 compares like with like.
test('the reviewer is gpt-6.1-sol on codex and reviewer-opus is opus on claude, both at high effort, read-only', () => {
  const settings = ['reviewer', 'reviewer-opus'].map((name) => {
    const { harness, model, effort, access } = agents()[name] ?? {};
    return { name, harness, model, effort, access };
  });
  assert.deepEqual(settings, [
    { name: 'reviewer', harness: 'codex', model: 'gpt-6.1-sol', effort: 'high', access: 'read-only' },
    { name: 'reviewer-opus', harness: 'claude', model: 'opus', effort: 'high', access: 'read-only' },
  ]);
});

test('reviewer-opus takes the review from the third Visit on', () => {
  assert.deepEqual(
    [1, 2, 3, 4].map((visit) => reviewing({ visit })),
    ['reviewer', 'reviewer', 'reviewer-opus', 'reviewer-opus'],
  );
});

test("reviewer-opus takes a first review once Codex's quota is spent in the Run, and not once Claude's is", () => {
  assert.equal(reviewing({ visit: 1, quota: ['codex'] }), 'reviewer-opus');
  assert.equal(reviewing({ visit: 1, quota: ['claude'] }), 'reviewer');
});

// Q3 A: preflight walks with no Visit number, and passes the reviewer only when this walk ends on another Harness.
test('reviewer-opus takes the reviews of a Codex that failed preflight, so gg run still starts', () => {
  assert.equal(reviewing({ unavailable: ['codex'] }), 'reviewer-opus', 'at preflight');
  assert.equal(reviewing({ visit: 1, unavailable: ['codex'] }), 'reviewer-opus', 'at the first review');
});

// Any other failure keeps its fixed row: a login that fails mid-Run stops the Run (Q3 A), and an unknown failure is a
// person's.
test('of every Failure Class and harness Outcome, only a quota failure hands the Visit to reviewer-opus', () => {
  const failures = [
    ...Object.keys(outcome.FAILURE_CLASSES).map((failureClass) => ({ failureClass })),
    ...outcome.HARNESS_OUTCOMES.map((name) => ({ outcome: name })),
  ];
  assert.deepEqual(
    failures.filter((failure) => reviewing({ visit: 1, failure }) !== 'reviewer'),
    [{ failureClass: 'quota' }],
  );
});

// The fields of one `when` are joined by and, so an entry with several would need every state at once (ADR 0037 point
// 1).
test("each entry of the reviewer's fallback names reviewer-opus, on one state of its own", () => {
  const entries = agents().reviewer!.fallback ?? [];
  assert.deepEqual([...new Set(entries.map(({ use }) => use))], ['reviewer-opus']);
  assert.deepEqual(
    entries.filter(({ when }) => Object.keys(when).length !== 1),
    [],
  );
});

const personaOf = (name: string) => {
  const { persona } = agents()[name] ?? {};
  return persona ? repositoryFlow.text(persona) : `(no ${name} Agent)`;
};

// Persona lines wrap, so each is read as one line. Give `rule` from its capital to its closing mark, so a "Do not"
// before it or an "unless" after it fails.
const says = (name: string, rule: string) => personaOf(name).replace(/\s+/g, ' ').includes(rule);

// gg has no Persona include, so the two files share their checks, severities, claims and report by copy.
test("reviewer-opus's Persona holds every section of the reviewer's, word for word", () => {
  const sections = (persona: string) =>
    persona
      .split(/^(?=## )/m)
      .slice(1)
      .map((section) => section.trim());
  const copied = sections(personaOf('reviewer-opus'));
  const own = sections(personaOf('reviewer'));
  assert.ok(own.length >= 4, `the reviewer's checks, severity, claim and report: ${own.length} sections`);
  assert.deepEqual(
    own.filter((section) => !copied.includes(section)).map((section) => section.split('\n')[0]),
    [],
  );
});

// gg-ticket's rules for a reviewer of the implementer's own model family, which rates that family's code more kindly
// unless it reasons first. Q1 A: this Persona states the risk, since no warning does yet (#511).
test("reviewer-opus's Persona says its own model family wrote the change and what it does about that", () => {
  for (const rule of [
    'Your own model family wrote this change,',
    'You are read-only: never modify files.',
    'For each changed behaviour, write what it does and how the tests show it before any finding or claim.',
    'Give a finding only with a failure scenario you ran or traced through named lines:',
    'For a simplicity, style or naming finding, the scenario is the named lines ' +
      'and what they cost the next reader or change.',
  ])
    assert.ok(says('reviewer-opus', rule), rule);
  assert.doesNotMatch(personaOf('reviewer-opus'), /\banother\s+model\s+wrote\b/i);
});

// Q4 A, and gg's own list in place of gg-ticket's red-lock output.
test("reviewer-opus's Persona points it to QA's checks and the changed test files by the Brief's headings", () => {
  const persona = personaOf('reviewer-opus').replace(/\s+/g, ' ');
  const brief = repositoryFlow.text('review.md');
  for (const heading of ['The last QA round', 'Test files changed since the red commit']) {
    assert.ok(brief.includes(`\n## ${heading}\n`), `${heading} is a heading of the review Brief`);
    assert.ok(persona.includes(`Read "${heading}"`), `Read "${heading}" in:\n${persona}`);
  }
  assert.match(persona, /`git diff`/);
  // Over origin's base, which gg starts a branch from: a local base left behind lists main's own `test:` commits first.
  assert.match(persona, /`git log --reverse --oneline origin\/<base>\.\.HEAD`/);
});

// Every Agent that runs `procedure`, in any of gg.json's Flows: each Vertex's own, then each its fallback lists reach,
// which no Vertex names.
function agentsRunning(procedure: string) {
  const names = new Set(
    Object.values(repositoryFlow.source().flows)
      .flatMap((flow) => Object.values(flow.ticket.vertices))
      .filter((vertex) => vertex.procedure === procedure)
      .map(({ use }) => use!),
  );
  for (const name of names) for (const { use } of agents()[name]?.fallback ?? []) names.add(use);
  return [...names];
}

// gg keeps the repository's instruction files out of every call (ADR 0031), so an Agent knows AGENTS.md only by reading
// it (#650).
test('every reviewer and QA is told to read AGENTS.md before it judges, and to hold the change to it', () => {
  const rule = "Read the repository's `AGENTS.md` whole before you judge the change, and hold the change to its rules:";
  const told = [...agentsRunning('review'), ...agentsRunning('qa')].map((name) => ({ name, told: says(name, rule) }));
  assert.deepEqual(told, [
    { name: 'reviewer', told: true },
    { name: 'reviewer-opus', told: true },
    { name: 'qa', told: true },
  ]);
});

// AGENTS.md's rule on the real CLIs is about tests, not a reviewer's own probes, and a probe's emptied PATH once kept
// the suite from git (#644).
test('every reviewer is told to probe no real CLI or network, and to run Declared Commands as they are', () => {
  const told = agentsRunning('review').map((name) => ({
    name,
    noRealProbe: says(
      name,
      'Never run a probe that could start a real `claude`, `codex` or `gh`, or reach the network.',
    ),
    commandAsItIs: says(name, 'When you run a Declared Command, run it as it is, with PATH unchanged:'),
  }));
  assert.deepEqual(told, [
    { name: 'reviewer', noRealProbe: true, commandAsItIs: true },
    { name: 'reviewer-opus', noRealProbe: true, commandAsItIs: true },
  ]);
});

// This Persona and QA's limit what a finding may be, so a broken AGENTS.md rule, such as a missing version bump (#634),
// needs its own place in each.
test("reviewer-opus's Persona takes the rule and the lines that break it as a broken AGENTS.md rule's scenario", () => {
  assert.ok(
    says('reviewer-opus', 'For a broken `AGENTS.md` rule, it is the rule and the lines that break it.'),
    personaOf('reviewer-opus'),
  );
});

test("QA's Persona makes a broken AGENTS.md rule a failed check and a finding", () => {
  // The case on AGENTS.md holds this sentence's start.
  const rule = 'hold the change to its rules: a rule it breaks is a check with the result `fail`, and a finding.';
  assert.ok(says('qa', rule), personaOf('qa'));
});

// The fix Visit may change only the test file a finding names, and a rename or split writes a path no finding names,
// so Test Immutability stops the Ticket (#674). The owner's batch may change any test file it names (#676, Q1 B).
test('every Persona and Brief that fills a finding testFile sends a test file rename or split to forOwner', () => {
  const rule =
    'Never ask in a finding to rename or split a test file: add it to `forOwner`, with each path, ' +
    'for the owner to approve.';
  const sites = readdirSync(new URL('../../.agents/gg/', import.meta.url))
    .filter((name) => name.endsWith('.md') && repositoryFlow.text(name).includes('`testFile`'))
    .map((name) => ({ name, told: repositoryFlow.text(name).replace(/\s+/g, ' ').includes(rule) }));
  assert.deepEqual(sites, [
    { name: 'qa-persona.md', told: true },
    { name: 'qa.md', told: true },
    { name: 'review.md', told: true },
    { name: 'reviewer-opus.md', told: true },
    { name: 'reviewer.md', told: true },
  ]);
});

// QA's forOwner held only the Definition of done lines it could not check, which left a rename nowhere to go (#676).
test("QA's Persona and Brief let forOwner hold a test file's rename or split", () => {
  assert.doesNotMatch(personaOf('qa'), /\band\s+nothing\s+else\b/);
  assert.doesNotMatch(repositoryFlow.text('qa.md'), /\blist\s+only\s+each\s+definition-of-done\s+line\b/);
});

// A heading that names one kind of item in QA's forOwner went stale once forOwner could hold a rename (#676, F1).
test("every comment that prints QA's forOwner titles it for all it holds", () => {
  const sites = readdirSync(new URL('../../.agents/gg/', import.meta.url))
    .filter((name) => name.endsWith('.md'))
    .filter((name) => /\{\{#(qa\.response\.forOwner|inputs\.qaItems)\.length\}\}/.test(repositoryFlow.text(name)))
    .map((name) => ({ name, onlyUnchecked: /could not check\*\*/.test(repositoryFlow.text(name)) }));
  assert.deepEqual(sites, [
    { name: 'batch-comment.md', onlyUnchecked: false },
    { name: 'owner-fix-comment.md', onlyUnchecked: false },
    { name: 'qa-comment.md', onlyUnchecked: false },
  ]);
});

// A Persona's list items and paragraphs, each as one line, since Persona lines wrap.
const paragraphs = (persona: string) =>
  repositoryFlow
    .text(persona)
    .split(/\n(?=- |\d+\. |\n)/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim());

// #700 Q1 A: a Definition of done line no diff can meet is put to the owner before red; the review counts the answer,
// "met" as met and any other answer as out of scope, where it judges the Definition of done and in definitionOfDoneMet.
test('every reviewer Persona counts a Definition of done line the owner answered before red as the answer says', () => {
  const { agents } = repositoryFlow.source();
  const reviewers = repositoryFlow
    .agentReports()
    .filter(({ asked }) => asked.includes('definitionOfDoneMet'))
    .map(({ name }) => name);
  assert.deepEqual(reviewers, ['reviewer', 'reviewer-opus']);
  const missing = reviewers.flatMap((name) =>
    ['**Definition of done**', '- `definitionOfDoneMet`'].flatMap((site) => {
      const item = paragraphs(agents[name]!.persona).find((paragraph) => paragraph.includes(site)) ?? '';
      return [/\banswered before red\b/, /\bcounts as met\b/, /\bany other answer\b/, /\bout of scope\b/]
        .filter((rule) => !rule.test(item))
        .map((rule) => `${name} ${site}: ${String(rule)}`);
    }),
  );
  assert.deepEqual(missing, []);
});

// #700 Q1 A, the question the review counts: Clarify asks it of every such line before red.
test("the Clarify Persona asks if each Definition of done line no diff can meet is met or out of gg's scope", () => {
  const { agents } = repositoryFlow.source();
  const clarifiers = repositoryFlow
    .agentReports()
    .filter(({ vertices }) => vertices.includes('clarify'))
    .map(({ name }) => name);
  assert.deepEqual(clarifiers, ['clarifier']);
  for (const name of clarifiers) {
    const rule = paragraphs(agents[name]!.persona).find((paragraph) => paragraph.includes('no diff can meet')) ?? '';
    for (const part of [
      /\bevery Definition of done line no diff can meet\b/,
      /\banother issue\b/,
      /\ba comment\b/,
      /\ba filed ticket\b/,
      /\bmet\b.*\bout of gg's scope\b/,
    ])
      assert.match(rule, part, `${name}'s rule`);
  }
});
