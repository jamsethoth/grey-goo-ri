import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as codexSkills from '../../lib/harnesses/codex-skills.ts';
import * as labels from '../../lib/labels.ts';
import * as run from '../../lib/run.ts';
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
// gg work approve posts the answer and adds its label, so no gh comment or label edit is left (#708).
test('the only writes the steps name are the answer through gg, a follow-up issue, a merge of main and gg', () => {
  assert.deepEqual(unique(commandsIn(read(STEPS)).filter((command) => !isRead(command))), [
    'gg run',
    'gg work approve',
    'gg work resume',
    'gh issue create',
    'git merge',
    'git push',
  ]);
});

// The answer goes through gg work approve: with the owner's words in a file, or with none when their comment on the
// Ticket is already the whole answer (#708 Q2 A).
test('the steps answer with gg work approve, with the answer file or without one', () => {
  const approves = (read(STEPS).match(/gg(?:\.ts)? work approve [^\n`]*/g) ?? []).map((approve) => approve.trim());
  assert.deepEqual(unique(approves), [
    'gg.ts work approve <ticket> <outcome>',
    'gg.ts work approve <ticket> <outcome> --reply-file <answer-file>',
  ]);
});

test("the steps push only the Ticket's branch, never main and never by force", () => {
  const pushes = read(STEPS).match(/\bgit(?:\s+-\w\s+\S+)*\s+push\b[^\n`]*/g) ?? [];
  assert.notDeepEqual(pushes, [], 'the steps push the merge of main');
  assert.deepEqual(
    pushes.filter((push) => /\s(?:--force\S*|-f|--all|--mirror|\+\S+)|\bmain\b/.test(push)),
    [],
  );
});

// gg reads the Decision when it runs, so the answer is given before the run.
test('the steps give the answer through gg, file the follow-ups and then run gg, in that order', () => {
  const sequence = sequenceIn(read(STEPS));
  assert.ok(sequence.includes('gg work approve > gh issue create > gg run'), `in: ${sequence}`);
});

// gg refuses to resume a Ticket that waits at owner-review, so gg run first stops it on its changed branch (Q2 A).
test('the steps merge main, push it and run gg before they resume a Ticket that waits at owner-review', () => {
  const sequence = sequenceIn(read(STEPS));
  assert.ok(sequence.includes('git merge > git push > gg run > gg work resume'), `in: ${sequence}`);
});

// Step 1's table: gg's record and the Ticket's labels in each row, in the order a session reads them.
const rowsOfStep1 = () =>
  (read(STEPS).split(/^\| gg's record .*\r?\n.*\r?\n/m)[1] ?? '')
    .split(/\r?\n\r?\n/)[0]!
    .split('\n')
    .map((row) => row.split('|').map((cell) => cell.trim()))
    .map(([, state = '', label = '', next = '']) => ({ state, label, next }));

// gg goes by its record, and a stop after a resume can leave the labels as they were. The first row that fits is taken:
// a ready-for-qa Ticket with no other State Label is gg's to review again (#640), and a label set by hand is left
// to the person who set it.
test("the steps read ready-for-qa, then a stop in gg's record, then a label set by hand, then a request", () => {
  assert.deepEqual(
    rowsOfStep1().map(({ state, label }) => `${state}: ${label}`),
    [
      '`ready-for-qa`: `gg:state:ready-for-qa`, with no other `gg:state:` label and no Await Label',
      '`needs-human`, `held` or `fault`: `gg:state:needs-human`, with no other `gg:state:` label and no Await Label; ' +
        'or no `gg:state:` label but `gg:state:in-progress`',
      '`needs-replan`: `gg:state:needs-replan`, with no other `gg:state:` label and no Await Label; ' +
        'or no `gg:state:` label but `gg:state:in-progress`',
      'any: a `gg:state:` label other than `gg:state:in-progress`',
      '`active`, with no reason: `gg:await:owner-questions`',
      '`active`, with no reason: `gg:await:owner-review`',
      'any: any',
    ],
  );
});

// gg can resume a ready-for-qa Ticket (#640), so the skill asks the owner and, on their word, merges main, pushes and
// resumes at reviewer: step 7's merge row alone, since a Resume Note to it stays a by-hand gg work resume (Q1 A).
test('the ready-for-qa row hands the Ticket to step 7, which offers it only a merge of main and a review', () => {
  const [readyForQa] = rowsOfStep1();
  assert.match(readyForQa!.next, /\bstep 7\b/, 'the row goes to step 7');
  assert.doesNotMatch(readyForQa!.next, /#640|cannot resume/, 'the row no longer leaves the Ticket alone');
  const step7 = read(STEPS).split(/^## 7\. /m)[1] ?? '';
  const line = step7.split(/\r?\n\r?\n/).find((paragraph) => paragraph.includes('ready-for-qa')) ?? '';
  assert.match(line, /Merge main and review again/, `step 7 gives a ready-for-qa Ticket the merge row: ${line}`);
});

test("the steps have a row for each end of the repository's Flow, a hold and a fault", () => {
  const ends = [...JSON.stringify(repositoryFlow.source().flows).matchAll(/"end":"([\w-]+)"/g)].map(([, end]) => end!);
  const named = rowsOfStep1().flatMap(({ state }) => state.match(/[\w-]+(?=`)/g) ?? []);
  assert.ok(ends.includes('needs-human'), `the Flow's ends are found: ${ends.join(', ')}`);
  assert.deepEqual(unique(named), unique([...ends, 'active', 'held', 'fault']));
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

// #646: Codex on Windows runs each command through `pwsh -Command`, which gives 1 for any nonzero exit, so a session
// can see 1 where gg gave the exit code of a Ticket needing a human. At each place the steps run gg run or gg work
// resume, the rule that governs it, the last paragraph before it that speaks of an exit, takes any nonzero exit to gg's
// record and the owner, and runs no gg before checking what landed.
test("after a nonzero exit of each gg run and gg work resume, the steps read gg's record before gg runs again", () => {
  const text = read(STEPS);
  const needsHuman = run.runExitCode([{ ticket: 15, outcome: 'abandoned', state: labels.NEEDS_HUMAN }]);
  const shellExitCode = 1;
  const sites = [...text.matchAll(/^node bin\/gg\.ts (run|work resume)\b.*$/gm)];
  assert.deepEqual(unique(sites.map(([, command]) => command!)), ['run', 'work resume'], 'both commands are found');
  const problems = sites.flatMap(({ 0: site, 1: command, index }) => {
    // A fenced block's text, a closed one or the site's own, governs nothing.
    const prose = text.slice(0, index).replace(/^[ \t]*```\w*\r?\n(?:[\s\S]*?^[ \t]*```|[\s\S]*(?![\s\S]))/gm, '');
    const rule = oneLine(prose.split(/\r?\n\r?\n/).findLast((paragraph) => /\bexit\b/i.test(paragraph)) ?? '');
    // The nonzero-exit sentence alone, so another sentence's words cannot stand in for its steps or their order.
    const nonzero = rule.split(/(?<=\.) /).find((sentence) => /\bnon-?zero exit\b/i.test(sentence)) ?? '';
    const checks: [string, string, RegExp][] = [
      ['takes any nonzero exit of the command', nonzero, new RegExp(`\\bgg ${command}\\b`)],
      [
        `says a shell can turn ${needsHuman} into ${shellExitCode}`,
        rule,
        new RegExp(`\\b${needsHuman}\\b[^.]*\\b${shellExitCode}\\b`),
      ],
      [
        "first reads gg's record with step 1's command",
        nonzero,
        /\bexit\b[^,]*, read gg's record with step 1's command\b/,
      ],
      ['then tells the owner', nonzero, /\bstep 1's command\b[^.]*\btell the owner\b/i],
      ['runs no gg before checking what landed', nonzero, /\bno gg before\b[^.]*\bwhat landed\b/],
    ];
    const line = text.slice(0, index).split('\n').length;
    return checks
      .filter(([, scope, check]) => !check.test(scope))
      .map(([what]) => `${site} (line ${line}): its rule ${what}, in "${rule.slice(0, 60)}..."`);
  });
  assert.deepEqual(problems, []);
});

// A stop has its own step, so no check of another step's job ends the skill before the owner's choice, and that step
// looks at the worktree, main and the PR before any resume (PR #691's review).
test('a stopped Ticket goes to step 7, which checks the worktree, main and the PR before it resumes', () => {
  const stops = rowsOfStep1().filter(({ state }) => state.includes('`needs-'));
  assert.deepEqual(
    stops.map(({ next }) => next),
    ['gg stopped it, even when an Await Label is there: step 7.', 'The same.'],
  );
  const [beforeStep7 = '', step7 = ''] = read(STEPS).split(/^## 7\. /m);
  const firstResume = step7.indexOf('work resume');
  for (const check of ['status --porcelain', 'rev-list --count', 'gh pr list'])
    assert.ok(step7.includes(check) && step7.indexOf(check) < firstResume, `${check} comes before the first resume`);
  assert.doesNotMatch(beforeStep7, /work resume[^\n`]*--reply-file/);
});

// After a merge of main the Ticket goes back to review; at any other Vertex only with the owner's Resume Note (#675).
test("the steps resume a Ticket at reviewer, or at the owner's Vertex with their Resume Note", () => {
  const resumes = (read(STEPS).match(/gg(?:\.ts)? work resume [^\n`]*/g) ?? []).map((resume) => resume.trim());
  assert.deepEqual(unique(resumes), [
    'gg.ts work resume <ticket> --at <vertex> --reply-file <answer-file>',
    'gg.ts work resume <ticket> --at reviewer',
  ]);
  assert.ok('reviewer' in repositoryFlow.source().flows.default!.ticket.vertices, 'the Flow has the Vertex');
});

// The text of step `step`, up to the next step.
const stepText = (step: number) => read(STEPS).split(/^## \d+\. /m)[step] ?? '';
// Each gh command the text names, with its options, as one line.
const ghCommandsIn = (text: string) => (text.match(/\bgh\s+[^\n`]*/g) ?? []).map((command) => command.trim());

// #709 Done when (4), Q2 A: the request's text comes only from what gg run printed, so no step reads the Ticket's
// comments: no gh command asks for them, and nothing looks for gg's comment by its heading or its author.
test("no step reads the Ticket's comments or looks for gg's comment among them", () => {
  const text = read(STEPS);
  const problems = [
    ...ghCommandsIn(text)
      .filter((command) => /\bcomments\b/.test(command))
      .map((command) => `reads comments: ${command}`),
    ...(text.match(/### gg:[^`\n]*/g) ?? []).map((heading) => `looks for a gg comment by heading: ${heading}`),
    ...(text.includes('viewerDidAuthor') ? ["looks for a gg comment by its author's login"] : []),
  ];
  assert.deepEqual(problems, []);
});

// #709 Q2 A: gg's record and the Ticket's labels still pick the route, so a stopped Ticket is never run.
test("step 1 reads gg's record and the Ticket's labels, and no comments, to pick its route", () => {
  const step1 = stepText(1);
  assert.match(step1, /load\('\.git', 'ticket', <ticket>\)/, "step 1 reads gg's record");
  assert.match(step1, /r\?\.terminalStop\?\.advice/, "step 1 prints a stop's advice, which gg's stop comment held");
  assert.match(stepText(7), /reason and advice step 1's command printed/, 'step 7 shows the reason and advice');
  assert.match(
    stepText(7),
    /Go on only when\s+the owner says those comments are the note they mean/,
    'step 7 asks whether the comments are the Resume Note',
  );
  const fields = ghCommandsIn(step1)
    .filter((command) => command.startsWith('gh issue view'))
    .map((command) => (/--json\s+(\S+)/.exec(command)?.[1] ?? '').split(','));
  assert.notDeepEqual(fields, [], 'step 1 reads the Ticket');
  for (const asked of fields) {
    assert.ok(asked.includes('labels'), `step 1 reads the labels: ${asked.join(',')}`);
    assert.ok(!asked.includes('comments'), `step 1 reads no comments: ${asked.join(',')}`);
  }
});

// #709 Q2 A: the session shows what gg run printed at the request, and with no printout in hand runs gg run, which
// prints a waiting request again and writes nothing.
test('step 3 shows the request gg run printed, running gg run when there is none', () => {
  const step3 = stepText(3);
  assert.match(step3, /\bprinted\b/, 'step 3 shows what gg run printed');
  assert.match(sequenceIn(step3), /^gg run\b/, `step 3 runs gg run: ${sequenceIn(step3)}`);
});

// Each place a text has the session read the Ticket's labels or gg's record, in order: a command that shows a Ticket or
// asks for labels, and step 1's command, written out or named.
const READS =
  /\bgh (?:issue view|api)[^\n`]*|\bgh [^\n`]*(?:--label|\blabels\b)[^\n`]*|\brecord\.ts\b|\brun step 1's command/gi;
const readsIn = (text: string) => (text.match(READS) ?? []).map((found) => found.trim());
const MAIN_NOT_MOVED = '**The count is 0:**';

// #718 Done when (1): gg work approve checks the record and the labels itself, so the session shows a request gg run
// printed and answers it with neither read. The way there goes through the skill's opening, step 1's first and last
// paragraphs, step 2, as far as main has not moved, and steps 3 to 5.
test("a request gg run printed is answered with no read of the Ticket's labels or gg's record", () => {
  const [beforeCommands = ''] = read(STEPS).split(/^```/m);
  const way = beforeCommands
    .split(/\r?\n\r?\n/)
    .filter((paragraph) =>
      [/\bgg run\b/, /\bprinted\b/, /\bstep 2\b/i, /\bstep 3\b/i].every((each) => each.test(paragraph)),
    );
  assert.equal(way.length, 1, 'one paragraph above the first command sends a printed request to step 2 or 3');
  const [untilNotMoved = '', ...afterNotMoved] = stepText(2).split(MAIN_NOT_MOVED);
  assert.equal(afterNotMoved.length, 1, 'step 2 says what follows when main has not moved');
  assert.match(stepText(5), /gg\.ts work approve/, 'the way ends in step 5');
  const commentRule = stepText(1)
    .trim()
    .split(/\r?\n\r?\n/)
    .at(-1);
  const scanned = [stepText(0), way[0], commentRule, untilNotMoved, stepText(3), stepText(4), stepText(5)];
  assert.deepEqual(readsIn(scanned.join('\n')), [], 'no part a printed request passes through reads either');
});

const oneLine = (text: string) => text.replace(/\s+/g, ' ');

// #718 Q1 A: gg work approve is not reached when main has moved, so the session looks for a person's State Label
// itself, once, before the merge is pushed.
test("when main has moved, step 2 reads the labels once and merges nothing over a person's State Label", () => {
  const moved = stepText(2).split(MAIN_NOT_MOVED)[1] ?? '';
  const [beforeMerge = '', afterMerge = ''] = moved.split(/^git -C <worktree> merge --no-edit.*$/m);
  assert.deepEqual(readsIn(beforeMerge), ['gh issue view <ticket> --json labels'], 'one read, before the merge');
  assert.deepEqual(
    readsIn(afterMerge),
    ["Run step 1's command"],
    'after it, only the record of the stopped Ticket (Q2 A)',
  );
  const rules =
    "With no `gg:await:owner-review` label, merge nothing: the request no longer waits, so skip step 1's " +
    "first paragraph, make both of that step's reads and take the row of its table that fits. " +
    'Otherwise, on a `gg:state:` label other than ' +
    '`gg:state:in-progress`, merge nothing and run no gg: a person set it, so tell the owner, and end. ' +
    'On a Decide Label for `owner-review`, merge nothing: the answer was given, so tell the owner, and ' +
    'go to the gg run of step 5.';
  assert.ok(oneLine(beforeMerge).includes(rules), `each label has its rule, in this order: ${oneLine(beforeMerge)}`);
});

// #718 Q2 A: the line gg run prints at a stop leaves out a fault's error and a failed Check's output.
test("after gg run ends, step 6 still sends a stopped Ticket to step 1's read of gg's record", () => {
  assert.match(stepText(6), /\bstep 1\b/);
});

// #718: the owner may have answered on GitHub after gg run printed the request. A session that skips step 1's reads
// still learns not to post that comment again, and not to merge main over an answer already labelled.
test('a printed request still reaches the rules for an answer the owner gave on GitHub', () => {
  const paragraphs = stepText(1)
    .trim()
    .split(/\r?\n\r?\n/);
  assert.match(paragraphs[1] ?? '', /\bprinted\b[\s\S]*\bthis step's last paragraph\b/, 'the way there keeps one rule');
  assert.match(paragraphs.at(-1) ?? '', /answered in a comment[\s\S]*do not post it again/, 'the rule on a comment');
  const beforeMerge = stepText(2).split(/^git -C <worktree> merge --no-edit.*$/m)[0] ?? '';
  assert.match(beforeMerge, /On a Decide Label for `owner-review`, merge nothing\b/, 'no merge over an answer');
});
