import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as exampleRun from '../support/example-run.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// This repository's own Flow (.agents/gg/): where its Agents probe. Every Procedure that runs an Agent gives it a copy
// of the worktree to probe in, the scratch directory (ADR 0039); the review waits for its follow-up ticket (#672 Q1 B,
// Q3 D).
test('every Procedure that runs an Agent sets scratch, but the review until its follow-up', () => {
  const agentProcedures = Object.entries(repositoryFlow.source().procedures).filter(([, procedure]) =>
    procedure.actions.some((action) => action.do === 'agent'),
  );
  assert.ok(agentProcedures.length > 1, 'the Flow runs Agents');
  assert.deepEqual(
    agentProcedures.map(([name, procedure]) => ({ name, scratch: procedure.scratch === true })),
    agentProcedures.map(([name]) => ({ name, scratch: name !== 'review' })),
  );
});

// How an Agent is told to probe: a test file in its scratch directory, run there with `test-file`; never a probe file
// in the worktree (#672 Q3 D). No text says an Agent cannot delete one, since one that may write can (#724). Each text
// is read as one line, since lines wrap. Each rule matches its own clause, not a neighbouring one; QA's persona says
// both as "write only in your scratch directory".
const PROBE_RULES = {
  scratchDirectory: /\b(?:test file in|write only in) your scratch directory\b/i,
  testFile: /`test-file`/,
  noProbeInWorktree:
    /\bnever create a probe file (?:in the worktree|there)\b|\bwrite only in your scratch directory\b/i,
  forbidsEveryWrite: /\b(?:never|do not) modify files\b/i,
  saysNoneCanDelete: /\b(?:cannot|no agent can) delete\b/i,
};
const probeRules = (text: string) =>
  Object.fromEntries(Object.entries(PROBE_RULES).map(([rule, pattern]) => [rule, pattern.test(text)]));
const TOLD = {
  scratchDirectory: true,
  testFile: true,
  noProbeInWorktree: true,
  forbidsEveryWrite: false,
  saysNoneCanDelete: false,
};

test('every Agent but the reviewer is told to probe in its scratch directory with test-file, not the worktree', () => {
  const { agents, flows, procedures } = repositoryFlow.source();
  const fallbacks = (name: string) =>
    ((agents[name] as { fallback?: { use: string }[] } | undefined)?.fallback ?? []).map(({ use }) => use);
  const probing = Object.values(flows)
    .flatMap(({ ticket }) => Object.values(ticket.vertices))
    .filter(({ procedure }) => procedure !== undefined && procedure !== 'review')
    .filter(({ procedure }) => procedures[procedure ?? '']?.actions.some((action) => action.do === 'agent'))
    .flatMap(({ use }) => (use === undefined ? [] : [use, ...fallbacks(use)]));
  const names = [...new Set(probing)];
  assert.ok(names.includes('clarifier') && names.includes('implementer'), `the Agents found: ${names.join(', ')}`);
  const told = names.map((name) => {
    const { persona } = agents[name] ?? {};
    return { name, ...probeRules(persona ? repositoryFlow.text(persona).replace(/\s+/g, ' ') : '') };
  });
  assert.deepEqual(
    told,
    names.map((name) => ({ name, ...TOLD })),
  );
});

test("Clarify's Brief tells it to probe in its scratch directory with test-file, never in the worktree", () => {
  assert.deepEqual(probeRules(repositoryFlow.text('clarify.md').replace(/\s+/g, ' ')), TOLD);
});

// How Clarify proves its options before it recommends one (#735): on #724 a 22-line rule lost to a hook that grew to
// 1,524 lines, because the one run that proved the rule came after the hook. The parts of a rule missing from the list
// item that states it, which is the first in Clarify's Persona that matches `anchor`.
const missingParts = (anchor: RegExp, ...parts: RegExp[]) => {
  const { agents, flows } = repositoryFlow.source();
  const { persona } = agents[flows.default!.ticket.vertices.clarify!.use!]!;
  const item = repositoryFlow.paragraphs(persona).find((paragraph) => anchor.test(paragraph)) ?? '';
  return [anchor, ...parts].filter((part) => !part.test(item)).map(String);
};

test('the Clarify Persona asks the owner for the run that settles a fact before the design question it decides', () => {
  const missing = missingParts(
    /\boptions differ on a fact that one cheap run settles\b/i,
    /\byou cannot make that run\b/i,
    /\bask the owner for the run\b/i,
    /\bexact command\b/i,
    /\bwhat each result would decide\b/i,
    /\bthe design question waits for the next round\b/i,
  );
  assert.deepEqual(missing, []);
});

test('the Clarify Persona holds every option to the same proof, and of equals recommends the least code', () => {
  const missing = missingParts(
    /\bevery option to the same proof, the recommended one included\b/i,
    /\bnot run on the real thing says so in its `probe`/i,
    /\bequally unproven, recommend the one that adds the least code\b/i,
    /\bsay so in `evidence`/i,
  );
  assert.deepEqual(missing, []);
});

test('the Clarify Persona fixes no choice against a later test, and asks again if one favours a cheaper option', () => {
  const missing = missingParts(
    /\bnever write that an option stays whatever a later test shows\b/i,
    /\bnew evidence confirms the premise of a cheaper option than the one settled\b/i,
    /\bask again\b/i,
    /\bname the answer it would change\b/i,
  );
  assert.deepEqual(missing, []);
});

// A later Visit reads a settled round only as `settled`, which holds the option chosen and no other.
test('the Clarify Persona has a settled question name a cheaper option left unproven, for a later Visit', () => {
  const missing = missingParts(/\bsettled `question` also names any cheaper option whose premise is unproven\b/i);
  assert.deepEqual(missing, []);
});

test("Clarify's next Visit reads what each option it offered costs and what its probe showed", async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, {
    ...repositoryFlow.clarifyAsks(1),
    [exampleRun.call('clarify', 2, 'clarify')]: { files: {}, response: repositoryFlow.clarifyResponse([]) },
    ...repositoryFlow.buildPass(repositoryFlow.reviewResponse('ok')),
  });
  await repositoryFlow.runAnswering(fixture, [repositoryFlow.answer('owner-questions', 'answered', 'Q1: A')]);
  const brief = exampleRun.briefOf(fixture, 'clarify', 2);
  assert.ok(brief.includes('topic 1 option B'), `the option not chosen in:\n${brief}`);
  const missing = ['topic 1 cost A', 'topic 1 probe A', 'topic 1 cost B', 'topic 1 probe B'].filter(
    (shown) => !brief.includes(shown),
  );
  assert.deepEqual(missing, []);
});

// Each file under `root` with its content, outside git's own directory.
const worktreeFiles = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter((path) => !path.split(/[\\/]/).includes('.git'))
    .map((path) => `${path}\n${readFileSync(join(root, path), 'utf8')}`)
    .sort();

test('a Clarify Visit that writes a probe in its scratch directory leaves the worktree unchanged', async (t) => {
  const fixture = await repositoryFlow.repositoryFixture(t, repositoryFlow.cleanPass());
  const { run } = fixture.harness;
  const clarify = { scratch: '', before: [] as string[], after: [] as string[] };
  fixture.harness.run = async (sentCall, hooks) => {
    if (sentCall.vertex !== 'clarify') return run(sentCall, hooks);
    clarify.before = worktreeFiles(fixture.worktree);
    if (typeof sentCall.scratch === 'string') {
      clarify.scratch = sentCall.scratch;
      writeFileSync(join(sentCall.scratch, 'probe.test.mjs'), "import 'node:test';\n");
    }
    const done = await run(sentCall, hooks);
    clarify.after = worktreeFiles(fixture.worktree);
    return done;
  };
  const { result } = await repositoryFlow.runAnswering(fixture, []);
  assert.notEqual(clarify.scratch, '', 'Clarify is sent a scratch directory to write its probe in');
  assert.deepEqual(clarify.after, clarify.before, 'the worktree after the Clarify Visit');
  assert.equal(result.outcome, 'ready-for-qa', JSON.stringify(result));
});
