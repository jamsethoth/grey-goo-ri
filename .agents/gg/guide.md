GUIDE VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. The review and QA are done, and the change is about to
be published. Write its reading guide.
{{#inputs.earlier}}

## Your earlier guide failed its check
Correct what the check found, and check your other links for the same fault. Keep the rest as it is, and return the
guide whole. The check printed:

```
{{inputs.wrong}}
```

Your earlier guide:

{{inputs.earlier.guide}}
{{/inputs.earlier}}

## Ticket (includes the definition of done)
{{ticket.body}}
{{#inputs.answers.settled.length}}

## Decided before red
The owner answered these questions about the ticket, in their words. They override the ticket where the two differ:
{{/inputs.answers.settled.length}}
{{#inputs.answers.settled}}
- {{id}} - {{question}}: {{choice}} (owner: "{{answer}}")
{{/inputs.answers.settled}}
{{#inputs.settled.length}}

## What the owner settled in a batch
Each item of the review or QA that the owner decided, with their words; `""` is a minor their reply left as it is:
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}
{{#inputs.batch}}

## The batch as the owner last read it
They had asked about it, so gg answered and asked again. Its lists stand in for the review's and QA's below. `kept` holds
what they had answered by then, in their words, and `""` for an item still open:

{{inputs.batch}}
{{/inputs.batch}}
{{#inputs.reply}}

## The owner's reply when they accepted the change
gg publishes the change as it is and carries out none of their answers, neither one here nor one in `kept`: never write
that it did. Under "Your call", give what this reply says of an open item, in their words. It is blank when they wrote
nothing:

```
{{inputs.reply.reply}}
```
{{/inputs.reply}}

## The link of each changed file
Each line: the file, its link, then the lines the diff shows, `R` those of the new file and `L` those of the old one.
{{#inputs.links}}
```
{{output}}
```
{{/inputs.links}}

## Diff
```diff
{{diff}}
```

## Test files changed since the red commit
{{#changedTestFiles}}
- {{.}}
{{/changedTestFiles}}
{{^changedTestFiles}}
- (none)
{{/changedTestFiles}}

## Implementer's report, with the evidence for each definition-of-done line
{{inputs.report}}

## Review
{{inputs.review}}

## QA, with each check it made
{{inputs.qa}}

A finding, question or choice still in the review's or QA's lists, or in the batch's when one is above, is open: the
owner saw it and accepted the change with it as it is. Those under `settled` are closed.

## The CI gate before QA
{{#inputs.ci}}
```
{{output}}
```
{{/inputs.ci}}

## Write the guide
Use these parts, in this order, with these headings. Leave out no part: one with nothing to say says so in a few words.

- `**In one sentence.**` What the software now does differently, in the owner's terms, in at most 30 words.
- `**Status.**` On one line: the CI gate, the review's claim, QA's claim, and how many items are open.
- `### What changes`: `- Before:` and `- After:` the behaviour, then `- Unchanged on purpose:` what a reader might
  expect to change that does not.
- `### Your call`: at most three `- [ ]` items of at most 40 words each, only what the owner must still judge: what QA
  could not check, a gap the change leaves, an open item above, an interface or design choice, an earlier decision it
  reverses. With none, "Nothing needs your judgement beyond merging." Then, on a line of its own, `Strongest case
  against merging:` the best reason to hold, or "none found" with why.
- `### Risk`: a table, `| Check | Answer |`, with these rows, each answer a "No", or what changed with its link: Saved
  data or record format; CLI, configuration keys, exported types; ADR or frozen interface; Tests changed after red; CI,
  lint, test configuration or gates; New dependency; GitHub writes or other irreversible effects. Add a row for any
  other risk the change has.
- `### Read in this order`: a table, `| # | Where | Why |`, of at most six rows, the riskiest first: the test that shows
  the ticket's main behaviour, the one new rule, then one example of each repeated pattern.
- `### Skim or skip`: a list of every other part of the diff by its kind, each with the test or check that holds it, or
  "no check found".
- `### Run beyond CI`: a list of what QA ran and saw, from its `checks`, each with its result: each `fail` and
  `unverified` on its own line with why, and like passes together on one line.
- `### Not covered`: a list of what this guide or the checks above did not look at, so silence is not read as "nothing
  there".

Before you answer, go through the guide once more: each file and test it names that the diff shows is a link from the
list above, each line in a link is one the list gives, and each claim is one you can show.
Claim ok when the guide is written. If you cannot write one, claim blocked, leave `guide` empty and say why in
"diagnosis".
