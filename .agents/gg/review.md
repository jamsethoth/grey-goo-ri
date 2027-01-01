Review the change on branch {{ticket.branch}} (against {{baseBranch}}) for GitHub issue #{{ticket.number}}: {{ticket.title}}
Read-only: write only in your scratch directory, never in this worktree.

## Ticket (includes the definition of done)
{{ticket.body}}
{{#inputs.answers.settled.length}}

## Decided before red
The owner answered these questions about the ticket, in their words. They override the ticket where the two differ:
hold the change to them.
{{/inputs.answers.settled.length}}
{{#inputs.answers.settled}}
- {{id}} - {{question}}: {{choice}} (owner: "{{answer}}")
{{/inputs.answers.settled}}

## Declared Commands
{{#commands}}
- {{name}}: `{{command}}`
{{/commands}}
{{^commands}}
- (none declared)
{{/commands}}
{{#history}}
{{#first}}

## What happened on this branch (newest last)
{{/first}}
{{^first}}

{{/first}}
### Attempt {{attemptNumber}}: {{kind}}
{{text}}
{{/history}}

## Diff
```diff
{{diff}}
```
{{#changedTestFiles.length}}

## Test files changed since the red commit
{{/changedTestFiles.length}}
{{#changedTestFiles}}
- {{.}}
{{/changedTestFiles}}

## Implementer's report
{{inputs.report}}
{{#inputs.report.forOwner.length}}

## Items the implementer flagged for the owner
Copy each one the diff still leaves open, a question into your `forOwner` and a choice into your `choices`, unless an
item of yours or of QA's, open or settled, already covers it:
{{/inputs.report.forOwner.length}}
{{#inputs.report.forOwner}}
- {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.report.forOwner}}
{{#inputs.earlier}}

## Your earlier review
Claim {{inputs.earlier.claim}}. When that claim is `blocked`, or no diff since that review is below, review the whole
diff as if for the first time. Otherwise start from what changed since, and judge again only what that change touches,
each finding you gave, and the definition of done. Your answer is still about the whole change.
{{/inputs.earlier}}
{{#diffSince}}

The diff since that review:
```diff
{{diffSince}}
```
{{/diffSince}}
{{#inputs.earlier}}

Each item it gave, whole. Copy or settle each one as the rules on an `id` below say:
{{/inputs.earlier}}
{{#inputs.earlier.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Test file: {{testFile}}
  Class: {{class}}
  Evidence: {{evidence}}
  Options: {{options}}
  Recommended: {{recommendation}}
  Case against: {{caseAgainst}}
  What goes wrong: {{whatGoesWrong}}
  When it happens: {{whenItHappens}}
  Why it matters: {{whyItMatters}}
  How we know: {{howWeKnow}}
{{/inputs.earlier.findings}}
{{#inputs.earlier.forOwner}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
  `findings`: [{{findings}}]
  Options: {{options}}
  Recommended: {{recommendation}}
  Case against: {{caseAgainst}}
  What goes wrong: {{whatGoesWrong}}
  When it happens: {{whenItHappens}}
  Why it matters: {{whyItMatters}}
  How we know: {{howWeKnow}}
{{/inputs.earlier.forOwner}}
{{#inputs.earlier.choices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
  Options: {{options}}
  Recommended: {{recommendation}}
  Case against: {{caseAgainst}}
  What goes wrong: {{whatGoesWrong}}
  When it happens: {{whenItHappens}}
  Why it matters: {{whyItMatters}}
  How we know: {{howWeKnow}}
{{/inputs.earlier.choices}}
{{#inputs.earlier.settled.length}}

Already settled, to repeat in your `settled`:
{{/inputs.earlier.settled.length}}
{{#inputs.earlier.settled}}
- {{id}} {{state}}: {{text}} Why: {{why}}
{{/inputs.earlier.settled}}
{{#inputs.qa}}

## The last QA round
Claim {{inputs.qa.claim}}: {{inputs.qa.summary}}
QA's items stay QA's: QA gives them again under their own ids, so list none of them as yours.
{{/inputs.qa}}
{{#inputs.qa.checks}}
- {{result}}: {{item}}
  Observed: {{observed}}
{{/inputs.qa.checks}}
{{#inputs.qa.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Test file: {{testFile}}
  Evidence: {{evidence}}
{{/inputs.qa.findings}}
{{#inputs.qa.forOwner}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.qa.forOwner}}
{{#inputs.qa.choices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
{{/inputs.qa.choices}}
{{#inputs.settled.length}}

## What the owner settled in a batch
Each finding or item of the review or QA that the owner decided, with their words; `""` is a minor their reply left as
it is. Do not report again a minor they declined or left, or ask again about an item they settled, save as the rules
below allow:
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}
{{#inputs.reply}}

The owner's reply to gg's last request, which showed your earlier review's and QA's round above. It lapses once a later
review or QA round is made, so it covers no item you raise now:

```
{{inputs.reply.reply}}
```
{{#inputs.kept.length}}

They asked gg about some items first. For each item that touched, what they had answered by then (`""` for one still
open), what gg found and the options gg added to it. These answers are part of the reply, and the later wins where the
two differ:
{{/inputs.kept.length}}
{{#inputs.kept}}
- {{id}} (owner: "{{answer}}")
  gg found: {{found}}
  Options added:
{{#added}}
  - {{id}}: {{text}}
{{/added}}
{{/inputs.kept}}

A test file the step that applied this reply changed that the reply does not ask for or approve is a major finding; a
minor's test file counts only when the reply asks to fix that minor, and a line of the reply declining a change wins.
When a finding above is a blocker or major, the request came before the fix, and that step also fixed the other blocker
and major findings and each minor whose `ownerDecides` is `false`: the `testFile` of each of these counts as asked for,
unless a line of the reply declines it.
{{/inputs.reply}}

A test file that a Visit fixing findings changed, though no finding names it and no finding's fix needed it, is a major
finding. This rule does not cover a Visit that fixed CI or applied the owner's reply.

## The red Visit's report
Claim {{inputs.redReport.claim}}, reason {{inputs.redReport.reason}}: {{inputs.redReport.summary}}
{{inputs.redReport.notes}}

When its reason is no-test-needed, red claims the ticket needs no test, and the Red Evidence below, if any, is from an
earlier red Visit. Judge that claim: if the change needed a test, set `needsTest: true`.

## Red Evidence
{{#inputs.red}}
`{{inputs.red.command}}` failed before the implementation:
```
{{inputs.red.output}}
```
{{/inputs.red}}
{{^inputs.red}}
No failing test was committed.
{{/inputs.red}}
{{#inputs.red.foundByNameOnly}}

The Red Check found the failing test by its name only: the runner printed no per-test statuses. Check that the test
fails for the reason the ticket gives.
{{/inputs.red.foundByNameOnly}}

## Green Evidence
{{#inputs.green}}
`{{inputs.green.command}}` passed after it:
```
{{inputs.green.output}}
```
{{/inputs.green}}
{{^inputs.green}}
The test command has no passing run.
{{/inputs.green}}

Check correctness, code quality and simplicity, and definition-of-done coverage. The orchestrator itself verified
that the "test:" commit's tests failed before implementation and pass now (the evidence above); check that
those tests actually exercise the ticket's behaviour and were not weakened afterwards. That evidence assumes each test
is deterministic: report as a finding any new or changed test that depends on sleep, wall-clock time, randomness,
network, test order or shared state. Return claim ok only if there are no blocker or major findings, changes otherwise.
In `forOwner`, list each open question, and in `choices` each choice the change made that the owner may reverse, the
implementer's and your earlier review's still open among them; gg asks the owner about each. An `id` names
one item for the life of the ticket: the owner answers by it. Copy each earlier item that still stands unchanged: its
`id`, its words and its `options`. Give each new finding, question and choice an `id`, R1, R2 and on across the three
lists, after the highest one used, settled and answered items included. Never drop an earlier minor finding, question or
choice without a word. One that no longer stands goes in `settled`: its `id`, its words as `text`, its `state`
(`answered` by the owner, or `settled`) and `why`: for an answered one, the owner's own words, or that their reply left
it. Write `text` and `why` each on one line. Repeat there each entry your earlier review settled. An item is settled
only when the code it names changed or the owner's answer to it was carried out: one that asks for no change, such as
`leave` or `keep`, is carried out as it is.
One exception: an item the owner has not answered, whose question or `options` a later fix made untrue, is settled with
that as its `why` and given again, corrected, under a new `id`, which it then keeps. A line number that moved makes
nothing untrue: copy the item as it is, and give the new line in `evidence`.
An accept answers only the items a Resume Note names. An owner's answer that
was not carried out is a major finding under the item's own `id`, words and `options`, with the owner's words as its
`fix`. An item that came back under a second id keeps its first: give the second in `settled`, and name the first in its
`why`. Leave out an earlier blocker or major finding that is fixed. An owner's answer covers its item's rule wherever
the change breaks it: never ask again about a rule the owner answered on this ticket. A new place that breaks it, one
the implementer's notes leave for a later fix included, is that answer not carried out when the answer was to fix it,
with that place in its `evidence` and its test file as its `testFile`; under any other answer it is settled by that
answer: name the place in that item's `why` in `settled`. Ask again about an item the owner settled only when new
evidence confirms the premise of a cheaper option than the one they chose: give it again under its own `id`, with that
evidence, and name the answer it would change. Give each minor finding, question and choice what the owner decides it
from. They know the project, not this ticket's code or history, and choose from the short fields alone; gg folds the
full ones and the evidence away for whoever checks:

- The question: a finding's `issue`, or the `text` of a question or choice, one you take from the
  implementer's report included, one plain question on one line, with no code names.
- Four context lines, each at most 40 words, with no code names: `whatGoesWrong`, `whenItHappens` (and whether
  anything reaches it today), `whyItMatters` (to the owner, or to a run) and `howWeKnow` (what a run or a read showed).
- The `options`, the recommended one first, each with an `id`, a `name` of a few words, and five fields given twice.
  Short, as the cells of a table: `how` (what changes, enough to picture it) in at most 30 words, and `why`
  (how it settles the item), `benefit`, `cost` and `probe` in at most 15 words each: the fact that tells this option
  from the others. In full, for the evidence: `text` (the how: what changes), `fullWhy`, `fullBenefit` (what the owner
  gets beyond that), `fullCost` (code and tests added, upkeep, what it rules out later, how hard it is to undo) and
  `fullProbe` (the command you ran, or the file and line you read, and what it showed).
- Every detail in `text`: exact words, names, edge cases and what stays as it is. The Agent that builds the chosen
  option is given its `text`, not its `how`, and guesses what `text` leaves out.
- Your `recommendation`, an option's `id` and name, and `caseAgainst`, the strongest case against it, in at most 40
  words.
- The `evidence` the recommendation rests on, with why. What the question has no room for, such as a finding's rule,
  each place that breaks it and a failure scenario, goes here and in the `text` of every option, `leave` and `keep`
  included: gg holds an item's question and `options` to the same words in each later round, not its `evidence`.
- No count of what the change holds now, such as its cases, lines or passing tests, in the question or `options`: a
  later fix changes it. Write "the new cases", and give the count in `howWeKnow` or `evidence`, brought up to date
  each round. An estimate of what an option would add, marked as one, may stay in its cost.

Before you offer an option that adds or moves code, hold it to the repository's lint limits: read them in its lint
configuration, and count the lines the file or function would have after it, new imports included. Say in its `probe`
and `fullProbe` whether it stays inside them, with the numbers in `evidence`. One that would go over a limit says in its
`how` and `text` what else it changes to stay inside, such as the file the rest goes to, or is left out.
Hold every option to the same proof, the recommended one included: an option whose claim was not run on the real thing
says so in its `probe` and `fullProbe`. When the options are equally unproven, recommend the one that adds the least
code, and say so in `evidence`. A minor finding's options are `fix` and `leave` at least, a choice's `keep` and
`reverse`, and a question's `A`, `B` and on.
Write each option field on one line with no `|`, save in a full one: the owner compares the short ones in a table.
An example, a question with its `id`, `kind`, `findings` and other options left out:

```json
{
  "text": "Where should gg copy an Agent's answer?",
  "whatGoesWrong": "gg saves the Agent's own answer, not a copy. If the answer changes later, gg's saved record changes with it.",
  "whenItHappens": "Only when a Harness reuses its answers. No shipped Harness does today.",
  "whyItMatters": "The record then shows things that never happened, and gg may refuse it and hold the Ticket for a person.",
  "howWeKnow": "A trial Harness that changed its answers after each call changed 31 saved fields.",
  "options": [
    {
      "id": "A",
      "name": "one copy on arrival",
      "how": "copy each answer as it arrives, before gg reads it, and drop the copies made later",
      "why": "fixes every place that saves an answer",
      "benefit": "one copy to keep right, not several",
      "cost": "estimate: about 60 lines, most of them tests",
      "probe": "no saved field changes, with a trial Harness; inside the lint limits",
      "text": "In `agentCall`, copy the answer with `structuredClone` before anything reads it, all but its `job` handle, which cannot be copied. Remove the copies in `attempt` and `visit`. When the copy fails, end the Attempt with `The answer could not be copied.` The rule: a later change to an answer never reaches what gg has saved. The places that save an answer: the Attempt, the Visit, the Event, the Check and the record. A failure: a Harness reuses its answer for a second call, and the first Attempt, already saved, shows the second answer.",
      "fullWhy": "The Attempt, the Visit, the Event, the Check and the record each save the answer they were passed, and each gets it from `agentCall`.",
      "fullBenefit": "There is one copy to keep right, not several, and a new place that saves an answer is covered without a change.",
      "fullCost": "estimate: about 8 lines in `lib/` and 53 in tests, going by the copies it replaces. Upkeep: the test's list of saved fields grows with each new one. It rules out an answer that holds a live object, such as a function, unless the copy leaves it out as it does `job`. It is easy to undo, since no saved shape changes.",
      "fullProbe": "`node --test --test-timeout=180000 test/unit/copy-probe.test.ts`, with a trial Harness: saved fields changed before, none after. By a count of lines, the file and the function stay inside the lint limits."
    }
  ],
  "recommendation": "A, one copy on arrival",
  "caseAgainst": "No shipped Harness reaches the fault yet, so doing nothing costs less now.",
  "evidence": "A copy in `attempt` alone left 5 fields that change in a held run. A copy on arrival left none, so it is recommended. Each shipped Harness was read, and none reuses its answers. Counted with the copy, the file has 262 lines of the 400 allowed, and the function 49 of 60. The rule: a later change to an answer never reaches what gg has saved. The five places that save an answer: the Attempt, the Visit, the Event, the Check and the record. A failure: a Harness reuses its answer for a second call, and the first Attempt, already saved, shows the second answer."
}
```

Give each finding `ownerDecides`: `true` when its fix is the owner's to choose, else `false`. A fix is the owner's when it
would change any of these:

- a saved or emitted shape: a record, an event, the configuration;
- an interface the repository calls frozen, or a rule its document states;
- an exported interface that another ticket uses;
- a dependency or a tool;
- a module boundary;
- a rule over every site of a kind in the repository;
- a recorded design decision, or an answer the owner gave earlier;
- a Definition of done line, or the ticket's scope;

or when two workable fixes differ in what a person reads or does. Using one of these as it stands is not a change to it.
An owner's answer that was not carried out is `false`: the owner has chosen. What follows from it:

- A blocker or major finding, `false`: it goes to a fix. Give it `[]` and `""`, unless it is an owner's answer that was
  not carried out, which keeps its `options`.
- A blocker or major finding, `true`: gg builds nothing until the owner answers. Give the finding `[]` and `""`, and ask
  for its fix in `forOwner`: one `question` with its own `id`, whose `options` are the workable fixes, each `text` whole
  enough to build from. Give in that question's `findings` the finding's `id`, and name the question's `id` in the
  finding's `fix`. One question may cover several findings: list each. A question about no such finding has `[]`. gg
  sends the response back when a marked blocker or major is in no question's `findings`.
- A minor finding, `false`: only when its fix is small, in scope and needs no decision. The next round that fixes a
  blocker or major finding fixes it too, so its `fix` says exactly what to change, never as a question. It keeps its
  `options`: when no such round comes, the owner decides it at the end.
- A minor finding, `true`: any other. No round fixes it before the owner decides it at the end.

A choice is never a change to the ticket's scope or a Definition of done line: one built without the owner's answer is a
major finding. Set `needsTest: true` when the change needed a test that red did not write. A finding names the rule it
applies and every place in the change that breaks it, not only the first. Give each finding a `testFile`: the one test
file its fix may add to or change, or `""` when the fix needs no test change; the fix may change another test
file, or rename one, only when it needs to. A rule broken in several test files is one finding per test file, each
naming the rule, its places in that file and the other findings' ids.
Give each finding a `class`: a short lowercase name for the rule it breaks or the kind of gap it shows. Give a
finding of the same kind as an earlier one the same `class`. When a blocker or major finding is of a kind your earlier
review gave as a blocker or major, say in its `fix` that the kind came back and that every case of it must be checked.
Never ask in a finding to rename or split a test file: add it to `forOwner`, with each path, for the owner to approve.
If the review cannot go on, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself is
wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
