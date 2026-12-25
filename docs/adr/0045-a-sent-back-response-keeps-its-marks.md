---
status: accepted
date: 2026-12-25
---

# A sent-back response keeps its marks

Amends the frozen Execution Record (#23, `docs/interfaces/record.md`) and what a `response` Check's `unnamedIn` means
(#802), for grey-goo-ri issue #813. A Check that fails for a marked Finding no question names sends the response back,
and the Agent returns it whole. The Check read that second response alone, so one that set the mark to false, lowered
the severity or left the Finding out passed, and its fix was built without asking the owner. The owner decided
Clarify's Q1 A on 2026-12-25.

1. **What is held.** Before each recovery pass, gg holds the ids that each `response` Check's `none` condition with
   `unnamedIn` matches by `where` in the response the pass replaces, asked about or not, whichever Check sent it back.
   Only the ids are held, not the response.
2. **What the Check compares.** On a later pass, such a Check also fails for each held id it no longer matches, and its
   reason names them. An id is all it knows an item by, so an item given a new id counts as dropped. A pass that marks
   the item again passes. Under `allOf` an id is kept while any such condition matches an item that has it.
3. **What follows a drop.** What follows any failure of the Check: a recovery pass while `recover` has one left, then
   the Procedure's `failed` row. The configuration gains no key.
4. **Where it is kept.** `visitState.markedIds`, the ids by Check id, saved before the next pass's call starts, so a
   Run that resumes the Visit compares the same ids. It is absent until a response sent back marked an item.
   `RECORD_SCHEMA_VERSION` goes to 9. A version 7 or 8 row has no such field and still reads (ADR 0044), so the lowest
   version stays 7.

## Considered options

- A Flow rule that stops a second pass with nothing marked (Q1 B). Rejected: it misses a mark dropped beside one kept,
  and stops a response rightly corrected after another Check's send-back.
- Only telling the Agent to keep its marks (Q1 C). Rejected: a response that drops one is still built.
- Keeping the ids in memory. Rejected: a restart between the two passes would lose them.
- Reading them back from the failed Check's saved reason. Rejected: that parses gg's own prose, and a Check that passed
  the first time has no reason.

## Consequences

An Agent that rightly withdraws a mark after a send-back, or gives the Finding a new id, stops too, and a person
decides. A mark the Agent never set in a response sent back is not caught, nor one dropped from an item whose id another
such condition of the same `allOf` still matches in a second list; each list in its own Check avoids that. A gg from
before version 9 refuses a row this one saved.
