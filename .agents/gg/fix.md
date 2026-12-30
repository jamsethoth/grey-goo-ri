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
{{#inputs.settled.length}}

## What the owner settled in a batch
Each finding or item of the review or QA that the owner decided, with the option they picked, if any, and their words;
`""` is a minor their reply left as it is. Build on them; they override the ticket where the two differ.
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}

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

## Findings of the review or QA
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Test file: {{testFile}}
  Evidence: {{evidence}}
{{/inputs.findings}}
{{#inputs.reviewFindings.length}}

## Minor findings of the last review to fix in this round
Those that need no decision, whether the review or QA sent you here:
{{/inputs.reviewFindings.length}}
{{#inputs.reviewFindings}}
{{^ownerDecides}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  Test file: {{testFile}}
{{/ownerDecides}}
{{/inputs.reviewFindings}}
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
Address every blocker and major finding above, and fix each minor finding whose `ownerDecides` is `false`: it is small,
in scope and needs no decision. Leave a minor finding whose `ownerDecides` is `true`: the owner is asked about it later.
Never build a blocker or major finding whose `ownerDecides` is `true` without the owner's answer to it: claim blocked
with reason needs-input and name it in "diagnosis".
A finding under the id of an item the owner settled is that answer not carried out: build the option it names, whole.
A finding names a rule: fix every like case of it in the change, not only the places it names, and give in "notes" each
place you changed. A like case in a test file no finding names stays as it is: name it in "notes" as not yet carried
out; the next review gives it to a fix under the same answer.
Change a test file only when it is the test file of a finding you fix, or when that fix needs it, as when it moves,
renames or adds a test. Name in `testFiles` each test file you change, both paths of one you rename, and give in "notes"
the finding's id and why; a change to a test file you do not name is rolled back.
If a fix changes behaviour, add or adjust a failing test first. Finish with the test command passing.
Return the Structured Response: claim ok with reason none; every definition-of-done item with evidence, QA
instructions, and notes. If you cannot, claim blocked and say why in "diagnosis", with reason misscoped when the ticket
itself is wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
