CI FIX VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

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

Return it in `qa`, whatever you claim: keep what still holds, and change only what an owner's answer or this Visit's
change makes wrong.
{{/inputs.report.qa}}

## What the CI gate printed
The review passed, then the CI gate failed. Its last line is the condition that failed. When that is the CI run, the
lines before it hold, for each failed job, the start of each failing test's failure, or the end of the job's log when it
names none or too many to fit one, then each failed job with its failing tests. All of it is cut to fit, so a test can be
named without its failure:

```
{{inputs.gate}}
```

The branch already holds the previous work.
Before you change anything, find the cause and say in "notes" which of these three it is, and what shows it:

1. The change: this branch broke the code, or made a test wrong, or left one missing that CI asks for.
2. A defect elsewhere: the code or test at fault is not this change's, and fails without it too.
3. The environment: the runner, the network, GitHub or a tool failed, a conflict or a moved PR head stops the gate, or
   the fix needs something you cannot run here.

Read the failing test and the code it reaches, and run its file with `test-file` where it can fail on this machine. The
gate's text is a diagnosis, never proof: a cause you only guess at is not found.

When the change is the cause, fix it, and every like case of it in the change. You may change or add the tests this
failure calls for: name each such test file in `testFiles`, since a change to one you do not name is rolled back, and
give in "notes" why each test was wrong or missing. Never weaken, skip or delete a test to pass CI: the review judges
each one you name. If a fix changes behaviour, add or adjust a failing test first. Finish with the test command passing.
When the change is not the cause, change nothing: claim blocked with reason environment, and give in "diagnosis" which of
the other two it is, the failing test or job, and what shows it. The owner reads it.
Return the Structured Response: claim ok with reason none; every definition-of-done item with evidence, QA
instructions, and notes. If you cannot, claim blocked and say why in "diagnosis", with reason misscoped when the ticket
itself is wrong or contradictory, or needs-input when the fix needs the owner's decision.
