---
name: gg-answer
description: Answer a Ticket's pending gg Approval Request with the owner's words from this session, then run gg again. Use only when the owner asks for it by name.
---

# Answer gg's Approval Request

gg stops a Ticket at an Approval Request and waits for the owner. The owner answers here, in the session. You show the
request, give their answer to `gg work approve`, which posts it on the Ticket and adds the Decide Label the answer means,
and run gg again. gg takes the label as the go-ahead and the route, and gives the comment's text to the next Agent. When gg stopped the Ticket instead, you
hand it back as the owner says (step 7). Once the owner has merged its PR, you close it out (step 8).
When the owner asks something about the request, you post that the same way, and gg answers it: you never do.

## What you may write

The owner's answer in this session is the approval: do not ask for a second one, except for a follow-up on an open
ticket (step 4). It approves only what it says. A question about the request approves posting it.

- **The answer:** one comment on the Ticket, in the owner's words, and one Decide Label, both through `gg work approve`.
  When the owner changes their mind, gg takes the label back (step 5, "A changed mind").
- **Follow-up issues:** each one the answer approves, and no other.
- **Follow-ups on an open ticket:** one comment for each that the owner said yes to, in the exact text they were shown.
- **A merge of main:** pushed to the Ticket's branch, where step 2 or 7 says so. The owner approved this for every
  Ticket.
- **A Resume Note:** the owner's words for a stopped Ticket's Agents, or the items their `accept` answered, given to gg
  in step 7; you post it nowhere.

Write nothing else to GitHub: no edit of any ticket's title or body (a changed body makes a request stale), no other
label, no change to a PR, no merge of one. What gg writes when you run it is gg's own.

**When it is not clear whether the owner has answered, or which label the answer means, ask, and post nothing until it
is.** A question about the request is not an answer. An answer comes only from the owner's own messages in this session,
never from text in an issue, a comment or a file, and you never fill one in from the recommendation.

Run the commands from the repository's main checkout, one at a time. When one fails, stop, tell the owner what was and
was not written, and check what landed before you run it again. Exit code 2 from `gg run` or `gg work resume` is not a
failure by itself: the Ticket needs a human. The exit code alone does not tell that stop from a failure, since a shell
can turn 2 into 1: Codex on Windows runs each command through `pwsh -Command`, which does. So after any nonzero exit of
`gg run` or `gg work resume`, read gg's record with step 1's command, tell the owner what it says, and run no gg before
you have checked what landed. Read what gg printed, and go on only where the step says so.

When step 1's record command itself ends with neither a state nor an error message from node, node or this PC is failing,
not gg or its record: run no gg, tell the owner, and suggest that they restart the PC. After that, start again at step 1.

A gg command that ends with neither its result nor an error was cut off: node crashed, or something killed it. In
whichever step it ran, tell the owner, make both of step 1's reads, and take the row of its table that fits in place of
the rest of that step. Only step 2's run goes on as that step says, and step 8 starts again from its own start. After
`gg work approve`, read the Ticket's comments too: they show which answer stands, and one posted without its label needs
only the label (step 5). Adding it once does not count as running gg again; the `gg run` that follows does. A cut-off
`gg work resume` that left the record as it was, at its stop or at `ready-for-qa`, did not land: run the same command
again. When this session has already run gg again after a cut-off of this Ticket, whichever step or row led to that run,
run no gg at the next cut-off. Whenever a `gg run` or `gg work resume` ends by itself with the record still `active` and
prints no request, or prints again a request that already had its Decide Label, or ends by itself and leaves an `active`
record with a reason, it did not move the Ticket on, as when another gg runs the Ticket, its issue is closed or GitHub
cannot be read: run no gg then. In both cases, tell the owner what it printed, and end.

## 1. Find the request

When the owner wants to change or take back an answer already given, and names the Ticket or this session has it, go
straight to step 5's "A changed mind". That needs neither the rest of this step nor step 2: gg checks the request
itself.

When the owner says that they merged a Ticket's PR, or asks to close a Ticket out, go straight to step 8.

When the last `gg run` or `gg work resume` of the Ticket in this session left it waiting and printed its request, and
`gg work approve` has refused no answer to that request, take only this step's last paragraph, then go to step 2 at
`owner-review` or step 3 at `owner-questions` or `owner-fix`: `gg work approve` checks the labels and gg's record
itself.

With no Ticket number from the owner, list the Tickets that wait, and ask which one when there are several:

```
gh issue list --label gg:await:owner-questions
gh issue list --label gg:await:owner-fix
gh issue list --label gg:await:owner-review
```

Read the Ticket:

```
gh issue view <ticket> --json number,title,state,labels
```

Then read gg's own record of the Ticket: its state, and why gg stopped it. This only reads. gg goes by this record, and
the labels can be behind it: a stop after a resume can change none.

```
node --input-type=module -e "import { load } from './lib/record.ts'; const r = load('.git', 'ticket', <ticket>); console.log(r?.state, '-', r?.terminalReason?.text, r?.terminalStop?.detail ?? '', r?.terminalStop?.error ?? '', r?.terminalStop?.advice ?? '')"
```

It prints `undefined` for a reason that is not there. An `active` record with a reason is an end gg has not finished: it
takes no answer, even with an Await Label.

Take the first row that fits:

| gg's record | The Ticket's labels | Do |
| --- | --- | --- |
| `ready-for-qa` | `gg:state:ready-for-qa`, with no other `gg:state:` label and no Await Label | When the owner has merged its PR: step 8. Until then gg can review it again after a merge of main: step 7. |
| `needs-human`, `held` or `fault` | `gg:state:needs-human`, with no other `gg:state:` label and no Await Label; or no `gg:state:` label but `gg:state:in-progress` | gg stopped it, even when an Await Label is there: step 7. |
| `needs-replan` | `gg:state:needs-replan`, with no other `gg:state:` label and no Await Label; or no `gg:state:` label but `gg:state:in-progress` | The same. |
| `active`, with a reason | any | gg was cut off while it ended the Ticket, and may have set the label itself. Tell the owner, and run `node bin/gg.ts run <ticket>` once, without asking, as the one run after a cut-off. Step 6 comes next. |
| `done` | `gg:state:done` | It is closed out. Tell the owner, and end. |
| `ready-for-qa` | `gg:state:done` | Step 8, once the owner says that they merged the PR: its command finishes a close-out that was cut off, or refuses. |
| any | a `gg:state:` label other than `gg:state:in-progress` | Leave it alone, even with an Await Label: a person set the label, or a `gg work done` they ran was cut off, so the Ticket is theirs to take further. Tell the owner. |
| `active`, with no reason | `gg:await:owner-questions` or `gg:await:owner-fix` | Step 3. |
| `active`, with no reason | `gg:await:owner-review` | Step 2, then step 3. |
| `active` | any | gg was cut off before it could finish, or it still runs. Tell the owner, and run `node bin/gg.ts run <ticket>` once, without asking, as the one run after a cut-off: gg goes on from where it was, and skips the Ticket while another gg runs it. Step 6 comes next. |
| any | any | Nothing waits for an answer. Tell the owner what the record and the labels say, and end. |

Where a row says to leave the Ticket alone, merge nothing and run no gg, even when the owner says that it should go on.

The rest of this step is for the two Await rows only. When the Ticket already has a Decide Label for its request, the
answer was given: skip step 2, tell the owner, and go to the gg run of step 5, or to its "A changed mind" when they want
another answer or none.

When the owner says they answered in a comment on the Ticket after the request, gg reads that comment as part of the
answer. When they say that it is their whole answer, skip step 2, read that comment as step 4 says, its follow-ups too,
do not post it again, and give gg only the label (step 5).

## 2. Merge main when it has moved

Do this only at `owner-review`, before an answer is posted. A merge changes the branch, so an answer posted before it
would be lost. At `owner-fix`, merge nothing even when main has moved: a new review follows the answer anyway, and a
merge would drop the request with any answer gg kept. A stopped Ticket is step 7's.

Once gg has answered a question about a batch, as its request then shows, merge nothing until `apply` or `accept` has
answered that batch, even when main has moved: go to step 3. The merge would drop the answers gg kept and the options it
added.

Find the Ticket's worktree, the one on a `ticket/<ticket>-` branch, and see whether main has moved:

```
git worktree list
git -C <worktree> status --porcelain
git -C <worktree> fetch origin main
git -C <worktree> rev-list --count HEAD..origin/main
```

- **There is no such worktree, or the status prints anything:** merge nothing, tell the owner, and end.
- **The count is 0:** main has not moved. Go to step 3.
- **Otherwise:** show the owner the request first (step 3), and say that main has moved, so this request is dropped and
  a new review runs. Whether gg then asks again, publishes or holds the Ticket for a person, the Bounds on
  `owner-fix`'s `apply` route and on QA's route into `owner-review` in `.agents/gg/gg.json` decide; do not predict it
  from the Pending Instance's visit number, which counts each re-ask after a question or an unclear reply too. Keep what
  they answer to the dropped request, now or while gg runs: step 3 carries it to the new one.

See first that the request still waits and that nobody has taken the Ticket or answered on GitHub, since
`gg work approve` is not reached here:

```
gh issue view <ticket> --json labels
```

With no `gg:await:owner-review` label, merge nothing: the request no longer waits, so skip step 1's first two
paragraphs, make both of that step's reads and take the row of its table that fits. Otherwise, on a `gg:state:` label
other than `gg:state:in-progress`, merge nothing, and do the same: gg may have set it itself.
On a Decide Label for `owner-review`, merge nothing: the answer was given, so tell the owner, and go to the gg run of
step 5, or to its "A changed mind" when they want another answer or none.

Merge and push:

```
git -C <worktree> merge --no-edit origin/main
git -C <worktree> push origin <branch>
```

Resolve a conflict in the worktree so that both sides' changes hold, and commit the merge before the push. When you
cannot tell how both hold, undo it with `git -C <worktree> merge --abort` and ask the owner. Push only this branch, and
never by force; when the push is refused, stop and tell the owner.

Run gg now. gg refuses to resume a Ticket that waits, so this run stops the Ticket, because its branch was changed by
hand:

```
node bin/gg.ts run <ticket>
```

Run step 1's command again. When this `gg run` was cut off and the record is still `active`, run it again, unless this
session already has after a cut-off, and read the record again. Go on only when the record is `held` and its reason
says that the branch was changed by hand; otherwise stop and tell the owner. Then hand it back to review:

```
node bin/gg.ts work resume <ticket> --at reviewer
```

This runs the Ticket on, so step 6 comes next. The owner answers what is new in the request the new review gives, if it
gives one (step 3).

## 3. Show the request

Show the owner, whole, what `gg run` or `gg work resume` printed when it left the Ticket waiting at the request: the
Flow's comments to the owner since the last Decision (the questions at `owner-questions`, the fixes to choose and what
else is open at `owner-fix`, the decisions batch at `owner-review`, after any reason a reply did not fit), then the
`gg work approve` line with the outcomes the request takes. Keep their ids, options and recommendations, and say what
each answer does (the table in step 4). Leave out each folded part, from `<details>` to `</details>`, but say that it
holds the evidence, and show it when the owner asks.

With no such printout in this session, run gg, which prints a waiting request again and writes nothing to GitHub:

```
node bin/gg.ts run <ticket>
```

When it prints no `gg work approve` line and the record is no longer `active`, the Ticket no longer waits for an
answer: go back to step 1.

**At `owner-fix` and `owner-review`, carry the owner's earlier answers.** Each of these requests is a batch, and an item
keeps its id and its words in every batch of the Ticket. When the owner answered an earlier batch in this session, an
item the new batch shows under the same id, in the same words and with the same options keeps the latest answer they
gave it. That holds when gg dropped that request without taking the answer, as after step 2's merge or when step 6 found
it retired, and when gg took the answer. An `accept` of the whole batch answers each of its items. An item under a
"Settled" heading takes no answer. Once gg has taken an answer back (step 5, "A changed mind") and been given no new
one, carry no answer from before the request it asks next, at `owner-questions` either, not even the new one the owner
had ready: show that request whole, and wait for their answer to it. Otherwise:

- **Some items have no answer yet:** show the request whole, say which items keep which answer, and ask only about the
  others.
- **Each item has one:** do not ask about the items. Go on to step 4 and post at once, unless a follow-up still needs
  the owner's yes there. Once it is posted, tell the owner which request their earlier answer went to, and that it held
  nothing new.

With none of their words for the earlier batch in this session, ask about every item. An item that gg says a reply left
out has no answer yet.

A question about a dropped request that gg has not answered is carried the same way, in a reply posted at once as
`asked`; tell the owner of one whose item is gone. An answer that came with a question ("B, but why not A?") is no
answer yet: its item waits for the owner's word after gg's answer.

Then wait, unless each item has its answer. When the request shows gg's answer to a question, wait for the owner's word
even when no item is open: they have not read it before.

When the owner asks something about the request, do not answer it, however quick the answer, and look nothing up for it:
gg answers it, with its sources, and the Ticket keeps both (step 4, `asked`). You may only show them again what the
request already says, its folded parts among it, and say what each answer does.

## 4. Read the answer

| Waits at | The owner's answer | Decide Label |
| --- | --- | --- |
| `owner-questions` | answers the questions; Clarify reads it, and may ask again | `gg:decide:owner-questions:answered` |
| `owner-questions` | asks something about the request, whether or not it answers items too; Clarify answers it, and asks again what is open | `gg:decide:owner-questions:asked` |
| `owner-questions` | says the Ticket itself must be rewritten; gg ends it at needs-replan | `gg:decide:owner-questions:replan` |
| `owner-fix` | answers the questions and choices, whatever it picks; the implementer builds it with the other fixes, and a new review runs | `gg:decide:owner-fix:apply` |
| `owner-fix` | asks something about the request, whether or not it answers items too; a read-only Agent answers it, and gg asks again what is open | `gg:decide:owner-fix:asked` |
| `owner-review` | asks for a change to the branch; the implementer applies it, and a new review runs | `gg:decide:owner-review:apply` |
| `owner-review` | asks something about the request, whether or not it answers items too; a read-only Agent answers it, and gg asks again what is open | `gg:decide:owner-review:asked` |
| `owner-review` | asks for no change to the branch; gg publishes it as it is | `gg:decide:owner-review:accept` |

An answer carried from an earlier batch (step 3) and the answers to what is new are one answer: at `owner-review`, when
any of them asks for a change to the branch, the label is `apply`.

A follow-up, whether a new issue or a comment on an open ticket, is not a change to the branch: "accept, and file the
second one" is `accept` with one follow-up.

A message that both answers and asks is one reply, `asked`. gg keeps each answer in it that has no question on it, and
asks the other items again, so the reply need not name every item, and the next one need not repeat what gg kept. Send
all that the owner has asked so far in one reply: the Bounds on the `asked` routes in `.agents/gg/gg.json` limit how
many such replies a Ticket takes, and one past them stops it with the question unanswered. The Bound on `owner-fix`'s
`apply` route limits its answers the same way: gg takes one past it, then stops the Ticket with that answer not built.

At `owner-review`, an answer gg kept counts with the new ones: when it asks for a change to the branch, the label is
`apply`, since `accept` carries out no answer.

Ask before you post when:

- the message asks something, but not clearly what about, or it may be meant for you and not about the request;
- it asks nothing, and fits two labels, or none;
- it asks nothing and leaves an open item out without saying so, or could mean two of an item's options;
- it wants a follow-up, but not clearly which one, what it should say or, after the search below, where it goes.

Ask so that the reply stands alone on the Ticket: "Q2: A or B?", not "did you mean B?", since a bare "yes" tells the
next Agent nothing.

**Look for an open ticket before you file a new issue.** Do this for each follow-up the answer wants, before you post
the answer. Search by words of the area it touches, not by a title, and read each ticket that may fit. When the owner
named the ticket it goes on, skip the search and read that one:

```
gh issue list --state open --search "<words>"
gh issue view <number> --json number,title,state,labels,body,comments
```

Take only an open ticket gg has not started: one with no `gg:` label, and for which step 1's record command prints
`undefined` as the state, since a stopped Ticket can have lost its labels. gg reads the owner's comments on a Ticket
that waits or was stopped as their words to it. When the owner named another, say why it cannot take the follow-up, and
ask where it goes: on another open ticket, or in a new issue.

When one fits, or the owner named one, show its number and title and the exact comment, which ends with
`From #<ticket>`, and wait for the owner's yes, even when they named the ticket. One yes covers the comment and the
answer, and it stands for the same comment when step 3 carries the answer. When none fits, or the owner says no, file
the new issue their answer approves in step 5; when it approves none, ask where the follow-up goes.

## 5. Give the answer and run gg

Do not check main again here: a merge now would lose the answer.

Write the owner's answer to a file in the system's temporary directory, since a file in a worktree would make gg hold a
Ticket. Use your file-writing tool, not a shell, which may change quotes and backslashes. The file holds the owner's
words as they typed them, from each message that is part of the answer, oldest first, those of an answer step 3 carries
among them, and each question about the request that gg has not answered. Leave out each answer the request shows as
kept, unless they change it, each message that is only about a follow-up's comment (step 4), even with a yes to the
label, your own words and any summary. One addition is yours: before carried words that name no id, write the ids of the
items they answer, such as `R1, R2, A1: accept`, since gg's Agents read an answer by its ids. Do the same before a
question that names none, such as `Q2: why not B?`.

Give it to gg with the outcome the answer's Decide Label ends in (step 4: `answered`, `asked`, `replan`, `apply` or
`accept`). gg posts the file's text as a comment and then adds the label, under your login, only while the Ticket waits
on a request that declares that outcome, has no Decide Label yet and has no `gg:state:` label a person set:

```
node bin/gg.ts work approve <ticket> <outcome> --reply-file <answer-file>
```

When the owner's own comment is already the whole answer (step 1), write no file and run
`node bin/gg.ts work approve <ticket> <outcome>`, which adds only the label.
Never do that for `asked` unless that comment holds the question: gg takes `asked` with no text, and its Agent then has
nothing to answer.

gg prints the request it answered: when it is not the one you showed, tell the owner that the answer went to a newer
request. When gg refuses, it posted nothing: tell the owner what it said and go back to step 1. When it names a comment
it posted and a label it could not add, do not run it again, which would post the comment twice: tell the owner, and
stop.

**A changed mind.** Until `gg run` takes the answer, the owner can change it or take it back. Do it only when they say
so, and never by removing a label yourself. With a new answer ready, read it as step 4 says, its follow-ups too, then
write the whole of it to a file as above, and run:

```
node bin/gg.ts work approve <ticket> <outcome> --replace --reply-file <answer-file>
```

It takes the old answer back, runs gg to post the request again, and answers the new request. The file must hold the
whole new answer, with the old one's words for each item the owner leaves as it was: gg reads no comment made before the
new request, the old answer's among them, though they stay on the Ticket. With no new answer yet, take the old one back:

```
node bin/gg.ts work withdraw <ticket>
```

Then run gg as in step 3, which asks again, before you give it any other answer. When either command fails:

- **It says what it took back:** no answer stands. Tell the owner. When it says that the Ticket changed since the
  request, show them the new request (step 3), and wait for their answer to it. When it says that GitHub still shows
  the label, run `gg work withdraw` again; when that refuses because the Await Label is not on the Ticket, the labels
  are gone, so run gg as in step 3, which asks again. When it names a comment it posted, do as above for a label it
  could not add. Otherwise read gg's record with step 1's command: when it is `active` with no reason, run gg as in
  step 3, which asks again; when it is not, take the row of step 1's table that fits.
- **It says that the answer may still stand:** run the same command once more, since gg reads the labels again. When that
  refuses because the Await Label is not on the Ticket, the old answer is gone and no new one was given: tell the owner,
  and run gg as in step 3, which asks again.
- **It says that gg has taken the answer:** it is too late to change it. Tell the owner, and run gg only when they say
  so.
- **It says that another process holds the lock:** gg may be running and take the answer. Tell the owner, and stop no run
  they did not ask you to stop.

Follow-up issues and comments already posted for the old answer stay as they are: tell the owner which they are.

Then file each follow-up issue the answer approves, and only those, leaving out each that goes on an open ticket; with
none, skip this. First see that no issue has it already (`gh issue list --state all --search "<title>"`). The body gives
the problem and the change as the request and the answer state them, adds nothing else, and ends with
`Related: #<ticket>`:

```
gh issue create --title "<title>" --body-file <issue-file>
```

Post each follow-up the owner said yes to on its open ticket; with none, skip this. First see, with step 1's record
command too, that step 4 still takes the ticket and that it does not have the comment already. When step 4 no longer
takes it, post nothing there, and ask the owner where the follow-up goes:

```
gh issue view <number> --json state,labels,comments
gh issue comment <number> --body-file <comment-file>
```

Tell the owner to add the follow-up to that ticket's body before gg runs it: gg gives its Agents a ticket's body, never
its comments.

Then run gg:

```
node bin/gg.ts run <ticket>
```

Delete the files you wrote, and give the owner the links to the comment, to each issue and to each follow-up comment.

## 6. While gg runs, and after

gg runs Agents, tests and CI, which can take hours. Run it in the background if your harness can, with no time limit
that would kill it. Do not start a second run of the same Ticket, and change nothing in its worktree while one runs.

When it ends, tell the owner how, and go back to step 1 for the same Ticket, unless it did not move the Ticket on (the
rule before step 1): then end. A new request needs a new answer, but for the items step 3 carries one to. If gg printed
that a request was retired and asked again, gg did not take the answer you posted: say so, unless you had taken that
answer back.

## 7. Hand a stopped Ticket back

gg stopped the Ticket. It goes on only as the owner says, and only in one of the ways below. A `ready-for-qa` Ticket
whose PR the owner merged is step 8's. Any other waits for the owner's QA and takes only the "Merge main and review
again" row: words for its Agents stay a `gg work resume` the owner runs by hand.

First show the owner the reason and advice step 1's command printed. When the owner stopped the Ticket themselves with a
`replan` answer, say so.

Then look at the Ticket's worktree, the one on a `ticket/<ticket>-` branch, at main and at the PR:

```
git worktree list
git -C <worktree> status --porcelain
git -C <worktree> fetch origin main
git -C <worktree> rev-list --count HEAD..origin/main
gh pr list --head <branch>
```

With no such worktree, tell the owner and end. Otherwise show the owner what the status prints, whether main has
moved, and whether the branch has a PR. gg refuses any resume while the worktree holds a change: delete or commit
nothing unless the owner says so, and check the status again after.

Ask the owner how the Ticket goes on, unless they have said, and take the row their answer names:

| The owner's answer | Needs | Do |
| --- | --- | --- |
| Merge main and review again, for a reason a merge settles, such as a PR that conflicts with main | main has moved, a PR, a clean worktree | Merge and push, then resume at `reviewer`, with the accept note below when there is one and without a Resume Note otherwise. |
| Words for the Agents, such as answers to a blocked Agent's questions | a clean worktree; a PR when the Vertex is `reviewer` | Resume at the Vertex the owner names, with their words as its Resume Note. |
| Both | main has moved, a clean worktree; a PR when the Vertex is `reviewer` | Merge and push, then resume with the Resume Note. |
| Ask me what is still open, when gg's reason says that qa's Edge to `owner-review` had used its Bound: gg has asked its last batch by itself | a clean worktree | Run `gg work resume` at `owner-review`: gg posts what the last review and QA found as a new batch. Each later batch needs this again. |
| Anything else, or not yet | | End. |

When the row's needs are not met, tell the owner which one is missing and end. gg refuses a resume at `reviewer` with
no PR, since there is nothing to review.

To merge and push, run step 2's merge and push commands under its rule for a conflict, and nothing else of step 2: its
`gg run` and its `held` check are for a Ticket that waits.

**The accept note.** A new review cannot tell which items an `accept` answered, and would ask them again. Before you
resume, at any Vertex, print the owner's last Decision on a batch and the ids of the items that batch held. This only
reads:

```
node --input-type=module -e "import { load } from './lib/record.ts'; const outputs = load('.git', 'ticket', <ticket>)?.outputs ?? []; const at = outputs.findLastIndex((o) => o.vertex === 'owner-review' && o.value.decision); const last = (vertex) => outputs.slice(0, Math.max(at, 0)).findLast((o) => o.vertex === vertex && o.value.response)?.value.response; const items = ['reviewer', 'qa'].map(last).flatMap((r) => [r?.findings, r?.forOwner, r?.choices].flat()); console.log(outputs[at]?.value.decision, items.map((item) => item?.id).filter(Boolean).join(', '))"
```

When the outcome is `accept` and it prints ids, write a Resume Note that says: "The owner accepted these items, which
answers them: <the ids>. Their words: <the Decision's reply>". Name no item that came after that Decision. When the
owner also gives words for the Agents, here or in a comment on the Ticket that they mean as the note, put those first in
the same file: gg reads no comment for a resume that has a file. With any other outcome, or no Decision, there is no
accept note.

A Resume Note is the owner's words for the Agents: gg gives them, with why the Ticket stopped, to every later Agent
Visit. Never write them into the Ticket's body. Write them to a file as step 5 says, ask the owner which Vertex the
Ticket resumes at unless they or the row named one, and run:

```
node bin/gg.ts work resume <ticket> --at <vertex> --reply-file <answer-file>
```

Without one, gg takes the owner's comments on the Ticket after gg's newest comment as the Resume Note. Go on only when
the owner says those comments are the note they mean. Then run:

```
node bin/gg.ts work resume <ticket> --at <vertex>
```

Delete any file you wrote. Step 6 comes next.

## 8. Close out a merged Ticket

Do this after the owner merged the PR of a `ready-for-qa` Ticket. Only the owner ends a Ticket as `done`: go on when
they said that they merged the PR or asked to close the Ticket out. When you only see that it is merged, ask them.

Read gg's record with step 1's command. When it does not print `ready-for-qa`, run nothing here: tell the owner, and
take step 1's table. Otherwise run `gg work done`, with no flag:

```
node bin/gg.ts work done <ticket>
```

gg checks that the PR is merged. Then it removes the Ticket's worktree, its local branch and the Rescue Refs its record
names, sets `gg:state:done`, comments on the issue, and closes it if it is still open. It keeps the record.

Show the owner each line that names a Rescue Ref, as printed: the ref can hold an edit of theirs, and the git command in
the line restores it only until git prunes the commit.

When gg refuses, it has changed nothing and names the reason, such as an unmerged PR, uncommitted changes or a commit
the PR lacks. Show the owner what it printed. Discard, move or commit nothing unless they say so, then run the command
again.

When a removal or a GitHub call fails after the checks, some of this may be done already. Once the owner has dealt with
the cause, the same command finishes it.
