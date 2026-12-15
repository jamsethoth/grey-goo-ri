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

## What the review gives the owner
Its minor findings, questions and choices, each by its id. The owner gets these with yours, so leave them out:
{{#inputs.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
{{/inputs.findings}}
{{#inputs.items}}
- {{id}} {{kind}}: {{text}}
{{/inputs.items}}
{{#inputs.choices}}
- {{id}} choice: {{text}}
{{/inputs.choices}}
{{#inputs.earlier}}

## Your earlier round
Claim {{inputs.earlier.claim}}: {{inputs.earlier.summary}}
The branch has changed since, so make every check again.
{{/inputs.earlier}}
{{#inputs.earlier.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
{{/inputs.earlier.findings}}
{{#inputs.earlier.forOwner}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.earlier.forOwner}}
{{#inputs.earlier.choices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
{{/inputs.earlier.choices}}
{{#inputs.settled.length}}

## What the owner settled in a batch
Each finding or item of the review or QA that the owner decided, with their words; `""` is a minor their reply left as
it is. Do not report again a minor they declined or left, or ask again about a line they settled:
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}

Check every definition-of-done line, named test, QA instruction and edge case by running it, and probe each changed
behaviour's test in your scratch directory: run it unbroken, break the behaviour, and show that it fails.
Return claim ok only if there are no blocker or major findings, changes otherwise. Give each finding a `testFile`: the
one test file its fix may add to or change, or `""` when the fix needs no test change; the fix may change no other test
file. Never ask in a finding to rename or split a test file: add it to `forOwner`, with each path, for the owner to
approve. In `forOwner`, list also each definition-of-done line you could not check, as a question. In `choices`, list
each choice the change made that the owner may reverse; a choice alone does not hold the PR back. Give each finding,
question and choice an `id`, numbered A1, A2 and on across the three lists.
Give each minor finding, question and choice what the owner decides it from: its `options`, each with an `id`, its
`text` (the how: what changes), `why` (how it settles the item), `benefit` and `cost`; your `recommendation`, an
option's id and why; and the `evidence` it rests on. A minor finding's options are `fix` and `leave` at least, a
choice's `keep` and `reverse`, and a question's `A`, `B` and on. Write each option field on one line with no `|`: the
owner compares them in a table. A blocker or major finding goes to a fix, not to the owner: give it `[]` and `""`.
If QA cannot go on, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself is wrong or
contradictory, or needs-input or environment when something outside the ticket is missing.
