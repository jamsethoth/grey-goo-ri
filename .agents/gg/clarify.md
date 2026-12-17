CLARIFY VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. Read-only: never change a file in the worktree. To
probe an option, write a small test file in your scratch directory and run it there with `test-file`; never create a
probe file in the worktree.

## Ticket
{{ticket.body}}

## Declared Commands
{{#commands}}
- {{name}}: `{{command}}`
{{/commands}}
{{^commands}}
- (none declared)
{{/commands}}
{{#inputs.earlier}}

## Your earlier round
Settled before it:
{{#inputs.earlier.settled}}
- {{id}} - {{question}}: {{choice}} (owner: "{{answer}}")
{{/inputs.earlier.settled}}
{{^inputs.earlier.settled}}
- (none)
{{/inputs.earlier.settled}}

The questions you asked:
{{#inputs.earlier.questions}}
- {{id}}: {{text}}
{{#options}}
  - {{id}}: {{text}} (cost: {{cost}}; probe: {{probe}})
{{/options}}
{{/inputs.earlier.questions}}
{{/inputs.earlier}}
{{#inputs.reply}}

## The owner's reply
{{inputs.reply.reply}}
{{/inputs.reply}}

Ask only what changes what gets built, at most 5 questions, each with its options (each with its why, how, benefit,
cost and probe), your recommendation, its evidence and the alternatives you searched; claim none when nothing is left
to ask. Write each option field on one line with no `|`: the owner compares them in a table. In "settled", restate
every answer settled so far, earlier rounds' included: its question, the option it chose, and the owner's words. If
you cannot go on, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself is wrong or
contradictory, or needs-input or environment when something outside the ticket is missing.
