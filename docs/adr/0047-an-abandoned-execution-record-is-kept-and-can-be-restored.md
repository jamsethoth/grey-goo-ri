---
status: accepted
date: 2026-12-29
---

# An abandoned Execution Record is kept and can be restored

Amends request 3.5's `gg work abandon`, and the frozen State Database (#23, `docs/interfaces/record.md`) by the row
kinds `abandoned:<Execution id>`, for grey-goo-ri issue #818. Abandon deleted the Ticket's Execution Record, and with
it the position, the Visits' outputs and the owner's settled answers. On #784 three answers were lost that way, and a
new Run would have asked for them again. The owner decided Clarify's Q1 A, Q2 A, Q3 C, Q4 A and Q5 B on 2026-12-29; Q3
C replaced a Q3 A of the same day.

1. **Kept under its own row kind (Q2 A, Q3 C).** `gg work abandon <ticket>` changes the kind of the Ticket's row in
   `records` from `ticket` to `abandoned:<Execution id>` and leaves its JSON untouched, its `state` included. The
   table's key is kind and number, so the id in the kind lets one Ticket keep several. No row of kind `ticket` is left,
   so the next `gg run` starts a new Execution, as it did after the delete, and that Execution's saves never touch an
   abandoned record. The State, Await and Decide Labels still go first (#690, #698).
2. **Brought back by its own verb (Q1 A).** `gg work restore <ticket> [<Execution id>]` changes the kind back, so the
   record returns at its exact position. It sets no label. An open Approval Request is asked again, since abandon
   removed its Await Label.
3. **Every abandoned record kept, each restored by its id (Q3 C).** Without an id, restore takes the last abandoned; an
   id no abandoned record has is refused, with the ids kept. Abandon prints the restore command, id included, and so
   does the advice of a hold or a fault that a person can resume from (Q5 B). When the Ticket has a current record,
   restore abandons that one in the same transaction, so a second restore swaps them back. The current one's State,
   Await and Decide Labels go first, and the records move only once GitHub shows them gone.
4. **A record gg cannot read is kept too (Q4 A).** This changes #439's Q2 A, under which abandon deleted it. A newer
   gg, or a repair by hand, may read it later; until then restore refuses it and leaves it where it is. Its id cannot
   be read either, so it is kept as `<ticket>.corrupt`, the id its hold's comment uses, and a second unreadable record
   of the Ticket replaces the first; abandon and restore say so.
5. **No version bump.** The freeze rule's letter would bump a version for the new kinds; the owner approved keeping
   both on 2026-12-29 (review D1 A). `RECORD_SCHEMA_VERSION` stays 9, since no saved record's shape changes (ADR 0044
   point 4), and a bump would make an older gg refuse every record this one saves. `stateDatabase.SCHEMA_VERSION` stays
   1, since the tables' SQL is the same, and `open` refuses any version but its own. An older gg asks for the kinds
   `ticket` and `epic` alone, so it does not see an abandoned row.

**ADR 0042 stands, one reason aside.** It rejected keeping the Resume Note in the Execution Record alone (its Q4 C)
partly because `gg work abandon` deletes the record's row. That no longer holds. The rejection does, on its other
reason: a Trace, which reads Events, would show who resumed but not what they said.

## Considered options

- `gg work resume` on an abandoned record, with no new verb (Q1 B). Rejected: resume starts a new Visit at a named
  Vertex, so the exact position does not come back.
- `state: 'abandoned'` in place, with a new field for the state it had (Q2 B). Rejected: a new saved field takes a
  version bump, and the next Execution's first save would overwrite the record.
- Restore refuses once a newer Execution has started (Q3 B). Rejected: one `gg run` by mistake would put the good
  record out of reach.
- One abandoned record a Ticket, a later abandon replacing it (Q3 A, the owner's first answer). Rejected: abandoning a
  newer Execution before restoring would lose the older record for good, and #784 had started two Executions.
- A column for the id (Q3 C's alternative). Rejected: it changes the tables' SQL, so it bumps `SCHEMA_VERSION`.
- An unreadable record still deleted (Q4 B). Rejected: point 4.

## Consequences

A Ticket keeps one row per abandoned Execution, and no command removes them yet, which the owner accepted with Q3 C;
`gg work reset`, once built, deletes Execution Records (request 3.7). `gg work done`, `gg work resume` and `gg doctor`
act on the current record alone, so an abandoned one takes a restore first. Restore brings back the record, not the
worktree or branch: where a newer Execution has moved the branch, Reconciliation holds the restored record as it holds
any whose branch has moved, and `gg work resume` hands it back at a new Visit, its settled answers kept.
