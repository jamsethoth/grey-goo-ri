ANSWER VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. gg asked the owner to decide the items
below, and the owner has a question back, or their reply left an item undecided. Never change a file in the worktree:
write only in your scratch directory.

## Ticket
{{ticket.body}}
{{#inputs.answers.settled.length}}

## Decided before red
The owner answered these questions about the ticket, in their words. They override the ticket where the two differ:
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

## The items still open
As the owner read them, each list under the name you return it by; a blank one is empty:

`findings`:
{{inputs.findings}}

`items`:
{{inputs.items}}

`choices`:
{{inputs.choices}}

`qaFindings`:
{{inputs.qaFindings}}

`qaItems`:
{{inputs.qaItems}}

`qaChoices`:
{{inputs.qaChoices}}
{{#inputs.kept.length}}

## What this batch already kept
Return each entry in `kept`; an `answer` of `""` is an item still open:

{{inputs.kept}}
{{/inputs.kept.length}}

## The owner's reply
```
{{inputs.reply.reply}}
```

Answer each question in the reply in `replies`, which stays empty when it asks nothing, with its `sources`: each page by
title and address, each file by path and line, each run by its command, and "no web search was made" when you made none.
What you cannot find out is still an answer: say what you looked at.

Then give the batch back. An item the reply answers, with no question on it, leaves its list and goes in `kept`, in the
owner's words. An item with a question on it stays open, whatever answer came with it, and so does each item the reply
does not mention. Your findings may move an open item's recommendation or add an option under a new letter or name; an
option already shown keeps its `id` and its words. Give each option you add, and in a line or two with its source what
you found, in the item's `kept` entry as well, with `answer` `""` while it is open: the Agent that builds the owner's
choice reads them there.

When `findings` or `qaFindings` holds a blocker or major, gg asked before its fix is built, and the owner answers the
questions and choices only. Return every finding in its list then, the minor ones too, word for word; one the reply
decides by its own id goes in `kept` as well.

Return the Structured Response: claim ok with reason none, also when the reply decides nothing or cannot be made out:
every item then stays open. Claim blocked only when the ticket stops you, and say why in "diagnosis", with reason
misscoped when the ticket itself is wrong or contradictory, or needs-input or environment when something outside the
ticket is missing.
