---
status: accepted
date: 2026-11-28
---

# A call cut off by gg's own exit gets its own agent Action Event, with null Usage

Amends ADR 0011 and the frozen Execution Record (#23, `docs/interfaces/record.md`) for grey-goo-ri issue #504. When
gg's own process dies during an agent call, the next Run's Reconciliation recovers the Interrupted Attempt (ADR 0011:
rescue, reset, retry once), but the cut-off call left no Action Event and no call evidence. Provenance did not count
it (`Calls 1` for two calls that ran, live trial T2a, 2026-11-21), and a held recovery left no Provenance row at all.
#487 covered a call gg stops itself; here gg is the process that stopped. The owner decided Clarify's Q1 A and Q2 A on
2026-11-28, and review round 1's D1 A, D2 A and D3 A the same day.

1. **Its own agent Action Event, first in the Run that finds it (Q1 A, D1 A).** The Run that finds the open call
   intent saves the cut-off call's evidence and its agent Action Event in one write, before anything else it does, so
   the recovery's retry and each of its three holds (a failed rescue or reset, a call whose processes were not proven
   ended, the crash retry already spent) have it, and so do the exits before the recovery: an admission hold, abandon
   or fault, and each hold or abandon of Reconciliation, a reset replayed for a record a version-5 gg saved among them.
   A Run that finds the evidence saved writes neither again, so a second crash leaves the Event once. The intent
   stays open until the recovery's retry completes it, as before.
2. **Null Usage, never zero (Q2 A).** Every count of the Event's Usage, cumulative and delta, and of the evidence's
   `usageDelta` is `null`, `costBasis` too. gg does not read the Session's transcript back: the Session id of a fresh
   call comes only from the CLI's stream, which died with gg, and the Harness member that reads a Session's Usage,
   `metrics`, waits for slice 7 (#425 Q4 A). No Harness changes.
3. **What the Event holds.** Outcome and fixed row `interrupted`, direction `stop`, `signals` `{}`; the Agent's
   harness, model, effort and Persona hash from the Visit's Configuration Snapshot, which the Run has not yet
   replaced; `launchProfile` and `confinement` as its Config Hash pinned them for that Harness, which the call ran
   under whatever this Run's Harness has (D4 A), else this Run's when the pin holds no entry gg saves for it: a pin from
   before #428, which has none, or an entry `config.isLaunchEntry` refuses (D5 A); `durationMs` 0, since gg measured
   none of the call and the field is a number; Session, transcript, `tools` and every other field only the call could
   have reported `null`.
4. **Provenance counts it (D2 A).** The cut-off call's evidence keeps the Agent and Persona it ran as (`agent`:
   harness, model, effort, Persona name and hash), and Provenance takes a call's Agent from it, else from the call's
   Session, so a held call with no Session saved is counted whatever Visit the record is at later; its tokens add
   nothing.
5. **`RECORD_SCHEMA_VERSION` goes to 6** under ADR 0024's rule: the fixed row `interrupted` and the call evidence's
   optional `agent` are saved, and a version 5 row, which holds neither, still reads. The Epic Record shares the
   version. `EVENT_SCHEMA_VERSION` stays at 3: an agent Action Event's `outcome` and `rule.row` are strings, and its
   Harness fields are nullable already.

## Considered options

- Its own Event only when the recovery retries (Q1 B). Rejected: the three holds, every POSIX recovery among them,
  would leave the calls that ran uncounted.
- The call's Usage on the rescue's Event (Q1 C). Rejected: a rescue with nothing to rescue makes no Event, and a field
  added to a deterministic Action Event is an Event version bump.
- Read Claude's transcript back for its tokens (Q2 B). Rejected for now: it needs gg to choose the Session id at
  launch, a launch profile version and `metrics` built ahead of its slice, and a cost would stay null anyway.
