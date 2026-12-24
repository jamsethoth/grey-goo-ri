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
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.findings}}
{{#inputs.qaFindings.length}}

## QA findings
{{/inputs.qaFindings.length}}
{{#inputs.qaFindings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Evidence: {{evidence}}
  Options:
{{#options}}
  - {{id}}: {{text}}
{{/options}}
  Recommended: {{recommendation}}
{{/inputs.qaFindings}}
{{#inputs.reply}}

## The owner's decisions on the review and QA
The owner read the minor findings of the review and QA, each by its id, and the questions and choices flagged for
them:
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

Before any edit, hold the reply to these ids. If it leaves out one that is above, change nothing and claim blocked
with reason `unclear-reply`, saying in "diagnosis" which ids it leaves out: the owner gets the batch again with your
diagnosis. An id the reply names that the batch lacks is no matter.
{{#inputs.kept.length}}
An id with an answer listed before this counts as named: those answers and the reply together are the owner's reply, and
the later wins where the two differ.
{{/inputs.kept.length}}

Apply what the reply decides. Leave a minor finding the reply does not ask to fix as it is, whatever its
`ownerDecides` says: the owner has now decided each one.
An answer covers its item's rule, not only the places the item names: apply it to every like case in the change, and
give in "notes" each place you changed for it. A like case in a test file the reply does not ask for or approve stays
as it is: name it in "notes" as not yet carried out; the next review gives it to a fix under the same answer.
Give in `settled` each finding and item above that the reply decides: as its `item`, its line above without the dash,
then, when the reply picks one of its options, that option's id and text, copied whole and word for word from its line
above, one gg added included, since later Agents build from it, or, for a minor the reply leaves as it is, those of its
`leave` option, and after either, "gg found: " and what gg found for it, when it did; and as its `answer`, the owner's
words for it. List a minor the reply leaves as it is too, with the words that decline it, or
`""` when the reply does not mention it. Leave out a choice or question the reply does not answer.
{{#inputs.settled.length}}
Before those, restate each entry already settled as it is, once:
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}

When you apply this reply, name in `testFiles` each test file you change, and give in "notes" the line of the owner's
reply that asks for or approves each; a change to a test file you do not name is rolled back.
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

The branch already holds the previous work. Address every blocker and major finding above.
If a fix changes behaviour, add or adjust a failing test first. Finish with the test command passing.
Return the Structured Response: claim ok with reason none; every definition-of-done item with evidence, QA
instructions, and notes. If you cannot, claim blocked and say why in "diagnosis", with reason misscoped when the ticket
itself is wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
