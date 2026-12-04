---
status: accepted
date: 2026-12-04
---

# An Agent's fallback takes the next Attempt when the condition its user wrote holds

Amends request 3.1 and 3.4 and the frozen Events (#23, `docs/interfaces/events.md`) for grey-goo-ri issue #609, part
of epic #619. A `quota` failure (Codex's "You've hit your usage limit", Claude's `billing_error`) has reach `run`
(`lib/outcome.ts`), so one exhausted Harness stops the whole Run, and nothing lets a Vertex's work go to another Agent
when its own cannot run. gg-ticket hands its review to an Opus reviewer when Codex is out, and after Codex's second
round. The owner wants "one way to declare a fallback, and a way to declare when that fallback is taken", and "the
user should decide how and when fall back should apply". The owner decided the design in #518 (Q1 to Q16,
2026-12-03), and Clarify's Q1 A, Q2 A and Q3 B and review 1's D1 A to D4 A on 2026-12-04. #610 builds the validator
and `gg doctor`, #611 the interpreter, #612 this repository's configuration.

1. **One declaration, on the Agent.** `agents.<name>.fallback` is an ordered list of `{ use: <agent>, when:
   <condition> }`. `use` names an Agent of the same source's library; `when` is one Rule Table condition, the grammar a
   Procedure's rule rows take, its fields joined by and. A Vertex or a Flow names no fallback. The list is first-match,
   so an Agent that should fall back on any of several states lists one entry per state, each naming the same Agent.
2. **What `when` reads.** `failure.class`, the Failure Class of the Visit's last Attempt, absent unless it failed with
   one; `outcome`, the engine Outcome that Attempt gave when it is `harness-transient`, `harness-timeout`,
   `harness-unparsed` or `harness-handoff`, absent otherwise (D2 A); `visit`, the Visit number; `vertex`, the Vertex
   id; and `run.quota` and `run.unavailable` (Q1 A), booleans about the Harness of the Agent whose list is read, each
   false at a `gg run`'s start. `run.quota` turns true once that Harness gave a
   `quota` failure earlier in the same `gg run`, on any Ticket; `run.unavailable` is true once it failed the checks
   before any Ticket starts (point 6). Neither outlasts its `gg run`. A Rule Table condition tests no list, so gg keeps
   the set of Harnesses itself, and an Agent moved to another Harness keeps its entries.
3. **Read before every Attempt.** From the Vertex's Agent, the first entry whose `when` holds picks the Agent, whose
   own list is read in turn (a chain), until no entry holds; the validator refuses a cycle. The Agent the walk ends at
   runs the Attempt, so a Visit whose condition no longer holds goes back to its own Agent. A failure is caught when, in
   the walk after it, an entry's `when` holds and the walk ends at an Agent other than the one whose Attempt failed
   (D1 A): that Agent runs the next Attempt in place of the failure's fixed row. Otherwise the fixed row decides as it
   does today: a failure no entry was written for is not caught, and a fallback that fails the same way does not loop.
   It is the same Visit and the same Action: Bounds and routes count as before, and each Attempt counts against the
   Action Cap. Whose retry budgets a fallback's Attempts spend is #611's.
4. **Never caught: an Integrity Violation and `cleanup-unconfirmed`.** Both stop before the list is read: a prohibited
   change must never survive into another Attempt, and while writers may still be running no Attempt can be trusted.
   Any other Failure Class may be named, and so may each `harness-*` Outcome (point 2). `gg doctor` warns on an entry
   that names `auth` or `budget`, which a login or a spending limit fixes, not another Agent. A remote Action's failure
   is never caught: a fallback is an Agent's.
5. **The fallback starts clean, and with no Approval.** Its `access` equals its Agent's, which the validator holds;
   its harness, model, effort and Persona are free. Before it runs, a writing Agent's work goes to a Rescue Ref and the
   worktree back to the Visit's baseline, as a failure routed to another Vertex does today (ADR 0011), and the fallback
   starts a fresh Session.
6. **Preflight passes an Agent on a failed Harness only through a fallback that covers it (Q2 A).** A Harness whose
   preflight fails (`harness-preflight-failed`, `harness-doctor-failed`) fails `gg run` for each Agent on it unless
   one entry of that Agent's list, whose `when` holds with `run.unavailable` true and no failure yet, names an Agent on
   a passing Harness. Then `run.unavailable` is true for every Agent on the failed Harness for the rest of the Run. A
   fallback is still taken only when its `when` holds, so the user writes that entry; none is implied.
7. **What each failure does, with a fallback and without one.** "With a fallback" means the failure is caught (point
   3): in the walk after it an entry's `when` holds, and the walk ends at an Agent other than the one that failed.

   | Fixed row | `outcome` after it | Without a fallback | With a fallback |
   | --- | --- | --- | --- |
   | `cleanup-unconfirmed` | absent | Pending cleanup hold | never caught: the same |
   | `integrity-violation` | absent | stop, changes discarded, needs-human | never caught: the same |
   | `transient-retry` | absent | the Agent retries within its class budget | the retry is the fallback's Attempt |
   | `transient-exhausted` | `harness-transient` | the Outcome is routed, by default to needs-human | the fallback's Attempt, no Outcome |
   | `run-stop` | absent | the whole Run stops | the fallback's Attempt; the Run goes on |
   | `timeout-retry` | absent | one retry, resuming the Session where the Harness allows | the fallback's Attempt, though no field of `when` names it (point 2) |
   | `timeout-exhausted` | `harness-timeout` | the Outcome is routed, by default to needs-human | the fallback's Attempt, no Outcome |
   | `unknown-failure` | absent | needs-human, no retry | the fallback's Attempt |
   | `parse-retry` | absent | a retry resuming the Session with a nudge | the fallback's Attempt, though no field of `when` names it (point 2) |
   | `parse-exhausted` | `harness-unparsed` | the Outcome is routed, by default to needs-human | the fallback's Attempt, no Outcome |
   | `handed-off` | absent | a fresh Session whose Brief carries the note (ADR 0029) | the fallback's Attempt, though no field of `when` names it (point 2) |
   | `handoff-exhausted` | `harness-handoff` | the Outcome is routed, by default to needs-human | the fallback's Attempt, no Outcome |

   By Failure Class, a Harness reports six, and `when` may name each:

   | Failure Class | Its fixed row | Without a fallback | With a fallback |
   | --- | --- | --- | --- |
   | `transient`, `rate-limited` | `transient-retry`, then `transient-exhausted` | retried within the class budget, then `harness-transient` | the fallback's Attempt, at the first failure or once the budget is spent, as the entry says |
   | `quota` | `run-stop` | the whole Run stops | the fallback's Attempt; `run.quota` is true for the Harness's Agents for the rest of the Run |
   | `auth`, `budget` | `run-stop` | the whole Run stops | the fallback's Attempt, with a `gg doctor` warning on the entry |
   | `unknown` | `unknown-failure` | needs-human, no retry | the fallback's Attempt |
   | `permission`, `rejected`, `invalid` | none: only a remote Action reports them | a fault of the Action's own Ticket | never caught: the same |

8. **`EVENT_SCHEMA_VERSION` goes to version 4.** The agent Action Event gains `fallback`: `{ from, entry, matched }`,
   the Agent whose entry was taken (the last in a chain), that entry's index in its list and the condition that held,
   or null when the Vertex's own Agent ran. A version 3 row, which has none, still reads (ADR 0024). The PR's Provenance table and the
   round's comment name the Agent that ran and why. Provenance renders from the Execution Record alone, which keeps one
   Session for each Action and no reason, so that needs a record change: it, its `RECORD_SCHEMA_VERSION` bump and its
   field names are #611's, under an ADR of its own (Q3 B). This ADR names only the Event bump.

## Considered options

- `run.quota` and `run.unavailable` as one boolean per Harness, such as `run.quota.codex` (Q1 B). Rejected: the field
  set grows with every Harness, and an Agent moved to another Harness needs its entries rewritten.
- The two as lists of Harness names, with a membership test added to the Rule Table grammar (Q1 C). Rejected: it
  changes a grammar and an overlap analysis every Rule Table shares, for no use found.
- An Agent on an unavailable Harness always takes its first fallback on a passing Harness, whatever its `when` (Q2 B).
  Rejected: a second way a fallback is taken, beside `when`.
- The Execution Record change decided here too, as record version 7 (Q3 A). Rejected for this ticket: it keeps #609
  to the scope #518 named; #611 decides how the PR learns the Agent and the reason.

## Consequences

Request 3.1's Agent table gains its `fallback` row with #610, which adds the key. #511's same-model warning stays. To
come with the same shape: `run.spend` (#574), `quota.used` (#135), and a command fallback, `{ use, when }` on
`commands` (backlog).
