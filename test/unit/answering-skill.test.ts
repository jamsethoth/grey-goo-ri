import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as codexSkills from '../../lib/harnesses/codex-skills.ts';
import * as labels from '../../lib/labels.ts';
import * as marker from '../../lib/marker.ts';
import * as render from '../../lib/render.ts';
import * as run from '../../lib/run.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import * as exampleRun from '../support/example-run.ts';
import * as repositoryFlow from '../support/repository-flow-run.ts';

// The gg-answer skill (#614): its steps where Codex looks, and a pointer to them where Claude Code looks. These cases
// hold what its text names; that a session follows it, and asks when an answer is unclear, is review's and the live
// round's to see.
const root = fileURLToPath(new URL('../..', import.meta.url));
const STEPS = '.agents/skills/gg-answer/SKILL.md';
const POINTER = '.claude/skills/gg-answer/SKILL.md';
// A command continued over lines is read as one line.
const read = (path: string) => readFileSync(root + path, 'utf8').replace(/\\\r?\n\s*/g, ' ');

// Every gh command, and the git and gg commands that change a branch or a Ticket, in the order the text names them,
// each without its options: `git push`, `gg work resume`. `gh api` and an option before gh's verb stay as written, so
// the closed list below refuses them.
const COMMAND =
  /\bgh\s+[^\s`]+\s+[^\s`]+|\bgit(?:\s+-\w\s+\S+)*\s+(?:merge|push)\b|\bgg(?:\.ts)?\s+(?:run|init|work\s+\w+)\b/g;
const commandsIn = (text: string) =>
  [...text.matchAll(COMMAND)].map(([command]) =>
    command
      .replace(/^git\s.*?(merge|push)$/s, 'git $1')
      .replace(/^gg\.ts/, 'gg')
      .replace(/\s+/g, ' '),
  );
const isRead = (command: string) => /^gh \w+ (?:view|list|status|diff|checks)$/.test(command);
// The commands of the fenced blocks that are not reads, which a session runs in order, a repeated one once.
const sequenceIn = (text: string) =>
  [...text.matchAll(/^[ \t]*```\w*\r?\n([\s\S]*?)^[ \t]*```/gm)]
    .flatMap(([, block]) => commandsIn(block!))
    .filter((command) => !isRead(command))
    .filter((command, index, all) => command !== all[index - 1])
    .join(' > ');
const unique = (names: string[]) => [...new Set(names)].sort();

// The Decide Labels the repository's Flows can take: each decision of each Vertex that asks for an approval.
function decideLabels() {
  const { flows, procedures, labelPrefix } = repositoryFlow.source() as repositoryFlow.RepositorySource & {
    labelPrefix: string;
  };
  return Object.values(flows)
    .flatMap((flow) => Object.entries(flow.ticket.vertices))
    .flatMap(([vertex, { procedure }]) =>
      (procedures[procedure ?? '']?.actions ?? [])
        .filter((action) => action.do === 'await-approval')
        .flatMap((action) => action.decisions as string[])
        .map((decision) => labels.labelsFor(labelPrefix).decide(vertex, decision)),
    );
}

test('Codex and Claude Code each find the skill under the name gg-answer', () => {
  const found = [STEPS, POINTER].map((path) => codexSkills.skillAt(root + path.replace('/SKILL.md', '')));
  assert.deepEqual(
    found.map((skill) => skill?.name),
    ['gg-answer', 'gg-answer'],
  );
});

test('the Claude Code file points to the one copy of the steps and holds none itself', () => {
  const pointer = read(POINTER);
  assert.deepEqual(pointer.match(/[\w./-]+\/SKILL\.md/g), [STEPS]);
  assert.deepEqual(commandsIn(pointer), []);
});

test('Claude Code starts the skill only when the owner asks for it', () => {
  const frontMatter = read(POINTER).split(/^---$/m)[1];
  assert.match(frontMatter ?? '', /^disable-model-invocation: true$/m);
});

test('Codex starts the skill only when the owner asks for it', () => {
  const policy = read('.agents/skills/gg-answer/agents/openai.yaml');
  assert.match(policy, /^policy:\n {2}allow_implicit_invocation: false$/m);
});

test("the steps name each Decide Label the repository's Flow takes, and no other", () => {
  const taken = decideLabels();
  assert.ok(taken.includes('gg:decide:owner-review:apply'), `the Flow's gates are found: ${taken.join(', ')}`);
  assert.deepEqual(unique(read(STEPS).match(/[\w-]+:decide:[\w-]+:[\w-]+/g) ?? []), unique(taken));
});

// The Definition of done: the skill writes nothing to GitHub that the owner's answer does not name. Each kind of write
// the owner approved is here (Q1 C, Q2 A), and any other command that writes fails the case.
test('the only writes the steps name are the answer, its label, a follow-up issue, a merge of main and gg', () => {
  assert.deepEqual(unique(commandsIn(read(STEPS)).filter((command) => !isRead(command))), [
    'gg run',
    'gg work resume',
    'gh issue comment',
    'gh issue create',
    'gh issue edit',
    'git merge',
    'git push',
  ]);
});

// An edit of the Ticket's body would make the Approval Request stale, since the Approval Digest covers it.
test('the steps edit an issue only to add a Decide Label', () => {
  const edits = (read(STEPS).match(/gh issue edit[^\n`]*--?\w[^\n`]*/g) ?? []).map((edit) =>
    edit.replace(/ --repo \S+/, ''),
  );
  assert.notDeepEqual(edits, [], 'the steps add the Decide Label');
  assert.deepEqual(
    edits.filter((edit) => !/^gh issue edit \S+ --add-label ["']?(?:gg:decide:|<)[^\s"',]+["']?$/.test(edit.trim())),
    [],
  );
});

test("the steps push only the Ticket's branch, never main and never by force", () => {
  const pushes = read(STEPS).match(/\bgit(?:\s+-\w\s+\S+)*\s+push\b[^\n`]*/g) ?? [];
  assert.notDeepEqual(pushes, [], 'the steps push the merge of main');
  assert.deepEqual(
    pushes.filter((push) => /\s(?:--force\S*|-f|--all|--mirror|\+\S+)|\bmain\b/.test(push)),
    [],
  );
});

// gg reads the comments when it takes the Decision, so a comment after the label could miss it.
test('the steps post the answer, add its label, file the follow-ups and then run gg, in that order', () => {
  const sequence = sequenceIn(read(STEPS));
  assert.ok(sequence.includes('gh issue comment > gh issue edit > gh issue create > gg run'), `in: ${sequence}`);
});

// gg refuses to resume a Ticket that waits at owner-review, so gg run first stops it on its changed branch (Q2 A).
test('the steps merge main, push it and run gg before they resume a Ticket that waits at owner-review', () => {
  const sequence = sequenceIn(read(STEPS));
  assert.ok(sequence.includes('git merge > git push > gg run > gg work resume'), `in: ${sequence}`);
});

// A Ticket can carry more than one of these, and the first row that fits is taken: gg cannot resume a ready-for-qa one,
// a label set by hand is left to the person who set it, and a stop outranks the request it interrupts.
test('the steps read ready-for-qa, then a label set by hand, then a stop gg made, then a request', () => {
  const rows = [...read(STEPS).matchAll(/^\| (`gg:(?:state|await):[^|]*) \|/gm)].map(([, cell]) => cell);
  assert.deepEqual(rows, [
    '`gg:state:ready-for-qa`',
    '`gg:state:needs-human` or `gg:state:needs-replan`, set by hand',
    '`gg:state:needs-human` or `gg:state:needs-replan`, set by gg',
    '`gg:await:owner-questions`',
    '`gg:await:owner-review`',
  ]);
});

// The comment gg ends a Ticket with, for each end of the repository's Flows: gg's own, as an end, a hold and a fault,
// and each comment a stop token names in its place. Each is named by its end and where its text comes from.
async function endComments() {
  const { flows, procedures } = repositoryFlow.source();
  const ends = unique([...JSON.stringify(flows).matchAll(/"end":"([\w-]+)"/g)].map(([, end]) => end!));
  const tokens = Object.values(procedures).flatMap((procedure) => Object.values(procedure.claimTokens ?? {}));
  const templates = unique(tokens.flatMap((token) => ('comment' in token ? [String(token.comment)] : [])));
  const reports = { end: null, hold: { held: true }, fault: { error: 'boom' } };
  const markerOf = (end: string, stop: (typeof reports)[keyof typeof reports]) =>
    marker.formatMarker({
      ...terminalReport.terminalActionIdentity(end, stop)('comment'),
      execution: '15.a1b2c3',
      run: 'r1',
      attempt: 1,
    });
  const reason = { text: 'why it ended' };
  const comments = ends.flatMap((end) => [
    ...Object.entries(reports).map(async ([report, stop]) => ({
      end,
      from: report,
      body: await render.terminalComment({ end, reason, marker: markerOf(end, stop) }),
    })),
    ...templates.map(async (from) => ({
      end,
      from,
      body: await render.publicBody(read(`.agents/gg/${from}`), { outcome: 'blocked' }, markerOf(end, null)),
    })),
  ]);
  return { templates, comments: await Promise.all(comments) };
}
// Whether the steps take `body` as the comment of a stop gg made: they name how its first and last lines start.
const readsAsStop = (body: string) =>
  body.startsWith('### gg:') &&
  (read(STEPS).match(/<!-- gg-action gg:<execution>:[\w-]+:/g) ?? []).some((start) =>
    new RegExp(`^${start.replace('<execution>', '[^:]+')}`).test(body.trimEnd().split('\n').at(-1)!),
  );

// A stop token's comment has its own heading, so only the Action Marker names the end at every stop.
test("the steps know the comment of every stop the repository's Flow can make, and not ready-for-qa's", async () => {
  const { templates, comments } = await endComments();
  assert.ok(templates.includes('blocked.md'), `the Flow's stop comments are found: ${templates.join(', ')}`);
  const named = (list: typeof comments) => list.map(({ end, from }) => `${end} from ${from}`);
  assert.deepEqual(
    named(comments.filter(({ body }) => readsAsStop(body))),
    named(comments.filter(({ end }) => end !== 'ready-for-qa')),
  );
});

for (const reason of ['environment', 'misscoped'])
  test(`the steps know the stop gg makes when an Agent is blocked: ${reason}`, async (t) => {
    const response = { ...repositoryFlow.clarifyResponse([]), claim: 'blocked', reason, diagnosis: 'It cannot go on.' };
    const fixture = await repositoryFlow.repositoryFixture(t, {
      [exampleRun.call('clarify', 1, 'clarify')]: { files: {}, response },
    });
    await repositoryFlow.runAnswering(fixture, []);
    const [body, ...rest] = repositoryFlow.ticketComments(fixture, '### gg:');
    assert.deepEqual(rest, [], 'gg posts one comment');
    assert.ok(readsAsStop(body ?? ''), body);
  });

// A gg run before the merge can publish the branch without main, where the owner chose a merge and a review (Q2 A).
test('the steps run no gg before they merge main', () => {
  const sequence = sequenceIn(read(STEPS));
  assert.ok(sequence.startsWith('git merge > git push > '), `in: ${sequence}`);
});

test('the steps name the exit code of a gg run that leaves a Ticket needing a human', () => {
  const code = run.runExitCode([{ ticket: 15, outcome: 'abandoned', state: labels.NEEDS_HUMAN }]);
  assert.match(read(STEPS), new RegExp(`exit code ${code}\\b`, 'i'));
});

test("the steps resume a Ticket only at reviewer, a Vertex of the repository's Flow", () => {
  const entered = unique([...read(STEPS).matchAll(/--at[ =]([\w-]+)/g)].map(([, vertex]) => vertex!));
  assert.deepEqual(entered, ['reviewer']);
  assert.ok('reviewer' in repositoryFlow.source().flows.default!.ticket.vertices, 'the Flow has the Vertex');
});
