QA VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. The review passed, and so did the CI gate: CI ran the
full suite on this head. Write only in your scratch directory, never in this worktree.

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

## Diff
```diff
{{diff}}
```

## Tests the red Visit named
{{#inputs.redReport.tests}}
- {{.}}
{{/inputs.redReport.tests}}
{{^inputs.redReport.tests}}
- (none: claim {{inputs.redReport.claim}}, reason {{inputs.redReport.reason}})
{{/inputs.redReport.tests}}

## Implementer's report, with its QA instructions
{{inputs.report}}
{{#inputs.findings.length}}

## Minor findings the review lists
The owner gets these with yours, so leave them out:
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{severity}} in {{file}}: {{issue}}
{{/inputs.findings}}
{{#inputs.earlier}}

## Your earlier round
Claim {{inputs.earlier.claim}}: {{inputs.earlier.summary}}
The branch has changed since, so make every check again.
{{/inputs.earlier}}
{{#inputs.earlier.findings}}
- {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
{{/inputs.earlier.findings}}
{{#inputs.earlier.forOwner}}
- {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.earlier.forOwner}}
{{#inputs.reply}}

The owner's reply to the last batch, which showed the review's and QA's minor findings and items:

```
{{inputs.reply.reply}}
```

Do not report again a minor the reply declined, or ask again about a line it settles.
{{/inputs.reply}}

Check every definition-of-done line, named test, QA instruction and edge case by running it, and probe each changed
behaviour's test in your scratch directory: run it unbroken, break the behaviour, and show that it fails.
Return claim ok only if there are no blocker or major findings, changes otherwise. Give each finding a `testFile`: the
one test file its fix may add to or change, or `""` when the fix needs no test change; the fix may change no other test
file. In `forOwner`, list only each definition-of-done line you could not check.
If QA cannot go on, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself is wrong or
contradictory, or needs-input or environment when something outside the ticket is missing.
