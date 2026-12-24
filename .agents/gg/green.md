GREEN VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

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

## Committed tests
{{#inputs.testFiles}}
- {{.}}
{{/inputs.testFiles}}
{{#inputs.red}}

The orchestrator committed these failing tests; the test command failed as expected:

```
{{inputs.red.output}}
```
{{/inputs.red}}
{{^inputs.red}}
No failing test was committed.
{{/inputs.red}}

## The red Visit's report
Claim {{inputs.redReport.claim}}, reason {{inputs.redReport.reason}}: {{inputs.redReport.summary}}
{{inputs.redReport.notes}}

When its reason is no-test-needed, red wrote no failing test for this ticket and the reviewer judges that claim:
implement the ticket and keep the test command passing.
{{#inputs.findings.length}}

## Review findings
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Evidence: {{evidence}}
{{/inputs.findings}}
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

Write the smallest implementation that makes the committed tests pass and meets every definition-of-done item.
Committed tests must not be changed. If one is wrong, claim blocked with reason bad-test and say in "diagnosis" what
is wrong with it: red rewrites it. Finish with the test command passing.
{{#inputs.findings.length}}
Address every blocker and major finding above, and fix each minor finding whose `ownerDecides` is `false`: it is small,
in scope and needs no decision. Leave a minor finding whose `ownerDecides` is `true`: the owner is asked about it later.
Never build a blocker or major finding whose `ownerDecides` is `true` without the owner's answer to it: claim blocked
with reason needs-input and name it in "diagnosis".
{{/inputs.findings.length}}
Return the Structured Response: claim ok with reason none; every definition-of-done item with evidence, QA
instructions, and notes. If you cannot, claim blocked and say why in "diagnosis", with reason misscoped when the ticket
itself is wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
