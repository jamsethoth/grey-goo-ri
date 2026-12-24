FIX VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. Work only here.

## Ticket
{{ticket.body}}
{{#inputs.answers.settled.length}}

## Decided before red
The owner answered these questions about the ticket, in their words. Build on them; they override the ticket where
the two differ.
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

## Rules
- Do not run git add, git commit, git push or gh: the orchestrator runs the tests, commits and handles GitHub.
- Run Declared Commands plainly, without command substitution or heredocs: they are permission-checked.
- Stay inside the ticket's scope.
{{#history}}
{{#first}}

## Previous attempts on this branch (newest last)
{{/first}}
{{^first}}

{{/first}}
### Attempt {{attemptNumber}}: {{kind}}
{{text}}
{{/history}}
{{#inputs.findings.length}}

## Review findings
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Test file: {{testFile}}
  Evidence: {{evidence}}
{{/inputs.findings}}
{{#inputs.qaFindings.length}}

## QA findings
{{/inputs.qaFindings.length}}
{{#inputs.qaFindings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Test file: {{testFile}}
  Evidence: {{evidence}}
{{/inputs.qaFindings}}
{{#inputs.reply}}

## The owner's decisions
A finding above whose `ownerDecides` is `true` has a fix that is the owner's to choose, so gg stopped before building
anything. The owner read each such blocker or major finding, and the questions and choices then open, each by its id:
{{#inputs.items}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.items}}
{{#inputs.choices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.choices}}
{{#inputs.qaItems}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.qaItems}}
{{#inputs.qaChoices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.qaChoices}}

and replied:

```
{{inputs.reply.reply}}
```
{{#inputs.kept.length}}

They asked gg about some of these first. For each item that touched, what they had answered by then (`""` for one still
open), what gg found and the options gg added to it:
{{/inputs.kept.length}}
{{#inputs.kept}}
- {{id}} (owner: "{{answer}}")
  gg found: {{found}}
  Options added:
{{#added}}
  - {{id}}: {{text}}
{{/added}}
{{/inputs.kept}}

Before any edit, hold the reply to the ids of these questions and choices. If it leaves out one, change nothing and
claim blocked with reason
`{{#inputs.qaFindings.length}}unclear-qa-reply{{/inputs.qaFindings.length}}{{^inputs.qaFindings.length}}unclear-reply{{/inputs.qaFindings.length}}`,
saying in "diagnosis" which ids it leaves out: the owner is asked again with your diagnosis. An id the reply names that
is not above is no matter.
{{#inputs.kept.length}}
An id with an answer listed before this counts as named: those answers and the reply together are the owner's reply, and
the later wins where the two differ.
{{/inputs.kept.length}}
Then find, for each blocker or major finding whose `ownerDecides` is `true`, the question that asks for its fix: the
question's evidence names the finding's id. If one has no such question and the reply does not decide it either, change
nothing and claim blocked with reason needs-input, naming it in "diagnosis": never choose its fix yourself.

Do all of this in this one Visit, since no other step does:
- build what the reply decides: for a question, the option it picks, whole;
- fix every other blocker and major finding;
- fix each minor finding whose `ownerDecides` is `false`: it is small, in scope and needs no decision.

Leave a minor finding whose `ownerDecides` is `true`, unless the reply decides it: the owner is asked about it later.
An answer covers its item's rule, not only the places the item names: apply it to every like case in the change, and
give in "notes" each place you changed for it. A like case in a test file that neither the reply nor a finding you fix
names stays as it is: name it in "notes" as not yet carried out; the next review gives it to a fix under the same
answer.
Give in `settled` each question and choice above that the reply decides, and a finding it decides by its own id: as its
`item`, its line above without the dash, then, when the reply picks one of its options, that option's id and text,
copied whole and word for word from its line above, one gg added included, since later Agents build from it, and after
it, "gg found: " and what gg found for it, when it did; and as its `answer`, the owner's words for it. Leave out a
finding the reply does not decide, a minor one included: the owner has not been asked about it. When you claim blocked,
leave out all of these, since nothing was built.
{{#inputs.settled.length}}
Before those, whatever you claim, restate each entry already settled as it is, once:
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}

Change a test file only when the owner's reply calls for it or it is the test file of a finding you fix. Name each one
you change in `testFiles`, and give in "notes" the line of the reply or the finding's id; a change to a test file you do
not name is rolled back.
{{/inputs.reply}}
{{#inputs.report.change}}

## The change so far
The previous report described the whole change as:

```
{{inputs.report.change}}
```

Restate it in `change` for the branch as a whole once this Visit is done, not only what this Visit did.
{{/inputs.report.change}}
{{#inputs.report.qa}}

## The QA instructions so far
The previous report's `qa` part:

```
{{inputs.report.qa}}
```

Return it in `qa`, whatever you claim: keep what still holds, and change only what a finding, an owner's answer or this
Visit's change makes wrong.
{{/inputs.report.qa}}
{{#inputs.previous}}

## Work rescued from an earlier Visit
An earlier Visit's work did not pass its Checks and was kept at {{inputs.previous.ref}}:

```
{{inputs.previous.diffStat}}
```

Read it with `git diff HEAD {{inputs.previous.ref}}` and keep what is right. The output it failed with:

```
{{inputs.previous.output}}
```
{{/inputs.previous}}

The branch already holds the previous work.
If a fix changes behaviour, add or adjust a failing test first, one the review asked red for included. Finish with the
test command passing.
Return the Structured Response: claim ok with reason none; every definition-of-done item with evidence, QA
instructions, and notes. If you cannot, claim blocked and say why in "diagnosis", with reason misscoped when the ticket
itself is wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
