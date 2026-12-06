---
status: accepted
date: 2026-12-06
---

# An Agent a Vertex reaches through fallbacks is used, and a fallback's condition must fit its field

Records what three Problem codes mean (`docs/interfaces/problems.md`, whose promise asks for an ADR), for grey-goo-ri
issue #610, part of epic #619. ADR 0037 gave an Agent its `fallback` list. An Agent only a list names still got
`unused-agent`, though a Run may call it, and a mistyped value in a `when` passed the validator and never held, so the
failure it was written for stopped the Run. The owner decided Clarify's Q1 A and Q2 A on 2026-12-06.

1. **`unused-agent` is a declared Agent no Vertex reaches (Q2 A).** An Agent counts as used when a Vertex names it by
   `use`, or when the fallback list of an Agent that counts as used names it, whatever its `when`. An Agent named only
   by the list of an unused Agent still warns, since nothing can run it.
2. **`rule-condition-mismatch` covers a fallback's `when` too, and there a value as well as a type (Q1 A).** Each value
   must be one its field can hold: `failure.class` a Failure Class, `outcome` one of the four `harness-*` Outcomes,
   `visit` an integer of 1 or more, `vertex` the id of a Vertex in any Flow of the same `gg.json`, and the Run Fields
   `true` or `false`. A comparison such as `visit >= 3` names no value and is not judged. For a Rule Table the code
   means what it did: there a value its field lacks is an `unreachable-row`.
3. **`undeclared-agent` covers a fallback entry's `use` too.** #611 reports it there, at the entry, since ADR 0037 point
   1 has `use` name an Agent of the same source.

The new codes `fallback-cycle`, `fallback-access-differs`, `fallback-never-caught` and `fallback-user-fixed` are ADR
0037's points 3 to 5, and adding a code needs no ADR.

## Considered options

- Leave `unused-agent` as it was (Q2 B). Rejected: a standing warning on every Agent only a fallback names, whose
  advice, followed, deletes the fallback's Agent.
- Count an Agent any list names as used. Rejected: one named only by an unused Agent never runs.
- Refuse only what ADR 0037 names (Q1 B). Rejected: a typo then shows only when the failure comes and the Run stops.
- Analyse each list as a Rule Table, refusing an entry never taken and warning on two that can hold together (Q1 C).
  Rejected: ADR 0037 point 1 has a user list one entry per state, each naming the same Agent, which that warning flags
  with nothing to fix.
