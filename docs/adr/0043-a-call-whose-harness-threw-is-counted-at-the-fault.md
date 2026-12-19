---
status: accepted
date: 2026-12-18
---

# A call whose Harness threw is counted at the fault, under the fixed row `faulted`

Amends ADR 0036 and the frozen Execution Record (#23, `docs/interfaces/record.md`) for grey-goo-ri issue #739. When an
Agent's Harness `run` throws, the Run faults the Ticket to needs-human with the call's intent open. ADR 0036's count runs
only at the start of the next Run, which skips the stopped Ticket, and `gg work resume` closes the open intent with
nothing found. So the call that ran got no agent Action Event and no Provenance count, for good. The owner decided
Clarify's Q1 A and Q2 C on 2026-12-18.

1. **Counted at the fault (Q1 A).** The Run that faults counts its open call before it reports the fault, as ADR 0036's
   count does at a Run's start (`attempt.endCutOff`): the call's evidence and its agent Action Event in one write, with
   null Usage. Any fault the Run reaches with the intent open counts it so: a Harness throw, or a step after the
   answer, such as the check of the worktree. A save that fails is not: it stops the Run as gg's own exit, and the next
   Run counts the call `interrupted` (point 2). So the call is counted whether a person resumes the Ticket, ends it with
   `gg work done`, or leaves it. The
   intent stays open, so a resume still finds it and warns of the files the call may have changed, but no longer lists
   it in `ticket_resumed`'s `superseded`, since its evidence is saved.
2. **Its own fixed row (Q2 C).** The Event and evidence name outcome `fault` and the fixed row `faulted`, direction
   `stop`, and otherwise hold what ADR 0036 point 3 gives a cut-off call. `interrupted` keeps meaning a call gg's own
   exit cut off, and `unknown-failure` a Harness Result of status `failed`.
3. **`RECORD_SCHEMA_VERSION` goes to 8** under ADR 0024's rule: the fixed row `faulted` is saved, and a version 7 row,
   which holds none, still reads. A version 6 row no longer reads; this repository held none. The Epic Record shares the
   version. `EVENT_SCHEMA_VERSION` stays at 5: an agent Action Event's `outcome` and `rule.row` are strings, so its
   fields do not change. The new rule line in `docs/interfaces/events.md` would take a version bump by the freeze rule's
   letter; the owner approved keeping 5 on 2026-12-18 (review D1 A), since a bump would refuse every saved version 4
   Event.

## Considered options

- Count it at `gg work resume` (Q1 B). Rejected: a Ticket never resumed stays one call short, and the Event would name
  the resuming Run, which the Action Cap never counted.
- Leave the intent open at resume, for the resumed Run's start to count it. Rejected: the open call then reads as an
  Interrupted Attempt whose recovery holds the Ticket.
- The fixed row `unknown-failure`, outcome needs-human (Q2 A). Rejected: every other such Event holds a Harness Result
  in `signals`.
- The fixed row `interrupted` (Q2 B). Rejected: counts of gg's own crashes would count Harness throws too.
