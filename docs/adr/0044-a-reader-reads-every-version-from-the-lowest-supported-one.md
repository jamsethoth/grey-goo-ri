---
status: accepted
date: 2026-12-19
---

# A reader reads every version from the lowest supported one

Amends ADR 0024, decision 8, and the version rule lines of the frozen Execution Record and Events (#23,
`docs/interfaces/record.md`, `docs/interfaces/events.md`) for grey-goo-ri issue #729. Decision 8 had a reader accept
its own version and the one before, and refuse anything older by its number alone, even a row it could read. An Event
is never rewritten, and after cutover (#617) gg is updated by the Tickets it runs, so two version bumps while one
Ticket waits for the owner would leave that Ticket's record and Events refused as corrupt. The owner decided Clarify's
Q1 D and Q2 A on 2026-12-19.

1. **A range, not the version before.** A reader accepts every version from a lowest supported one to its own:
   `LOWEST_RECORD_SCHEMA_VERSION` to `RECORD_SCHEMA_VERSION` for the Execution and Epic Records, and
   `LOWEST_EVENT_SCHEMA_VERSION` to `EVENT_SCHEMA_VERSION` for Events. A field a later version added is optional in a
   record, and absent from an Event of an earlier version: `ADDED_FIELDS` in `lib/events.ts` lists the fields each
   Event version above the lowest added. A row older than the lowest, or newer than the current, is still refused with
   its version named. Decision 8's other rules stand: every record save writes the current version, and an Event is
   written once, at the version of the gg that wrote it.
2. **Today's lowest is kept (Q1 D): records from 7, Events from 4.** gg is not in use before cutover (#617), so no
   older row needs reading, and these are the versions read today. Rejected: every frozen version (records from 1,
   Events from 2) and the audit's floor (records from 4), each designing for rows nobody holds.
3. **When the lowest rises.** A later version raises the lowest only when it changes what a saved field means, not
   only its shape; it then rises to that version, and the version's ADR says so. A version that adds a field or a fixed
   row leaves it, so its older rows keep reading. Record version 4 was such a change (ADR 0030 decision 4: a saved
   `job` containment proves more from it on); it lies below today's lowest.
4. **No version bump (Q2 A).** `RECORD_SCHEMA_VERSION` stays 8 and `EVENT_SCHEMA_VERSION` 5, though the rule lines in
   `record.md` and `events.md` change, which the freeze rule's letter would bump. No saved shape changes, so a row's
   version still says which fields it may hold, which is all the version is for (ADR 0024 Q4 A); a bump would also make
   today's gg refuse every row the new one saves. ADR 0043 point 3 set the precedent.

## Considered options

- Every frozen version, records from 1 and Events from 2 (Q1 A), or with a version 1 to 3 row holding a `job`
  containment refused (Q1 C). Rejected: nothing before cutover is in use.
- The audit's floor, records from 4 and Events from 3 (Q1 B). Rejected: as above, and about 2,400 fixture lines for
  rows nobody holds.
- Migrating old rows on read. Rejected: a record is re-saved at the current version on its next save already (ADR 0024
  Q4 A), and an Event is never rewritten.
- Bumping both versions (Q2 B). Rejected: point 4.

## Consequences

A version bump that only adds fields no longer strands a waiting Ticket. Each version from the lowest to the current
one keeps its full fixture, `test/fixtures/record-rows-version-<n>.json` and `test/fixtures/events-version-<n>.json`,
which `test/unit/record-json.test.ts` and `test/unit/event-read.test.ts` read; a bump adds one, and a raised lowest
removes those below it. `ReadEvent` types one version below the current; once the lowest is two below, it takes one
member per version.
