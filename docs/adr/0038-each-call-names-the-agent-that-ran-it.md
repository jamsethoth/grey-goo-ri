---
status: accepted
date: 2026-12-05
---

# Each call's saved result names the Agent that ran it and the fallback entry that picked it

Amends the frozen Execution Record (#23, `docs/interfaces/record.md`) for grey-goo-ri issue #611, which builds the
interpreter's side of ADR 0037 (an Agent's fallback). ADR 0037 point 8 left the record change, its version bump and its
field names to #611, under an ADR of its own: the PR's Provenance table and the round's comment name the Agent that ran
and why, and Provenance renders from the Execution Record alone, which kept one Session for each Action and no reason.
The owner decided Clarify's Q2 A and Q3 A on 2026-12-05, and Q5 A followed from Q2 A in Clarify round 2.

1. **Each call's evidence names its Agent and the entry that picked it (Q2 A).** An agent call's completion evidence
   (`writeAheadLog[].evidence`, `writeAhead.CallEvidence`) holds `agent` for every call, not only one gg's exit cut off
   (ADR 0036 point 4): its harness, model, effort and Persona, and now `name`, the Agent's name, or null for a Vertex's
   inline Agent. Beside it, `fallback` is the entry that picked that Agent, `{ from, entry, matched }` as the agent
   Action Event's `fallback` holds it (ADR 0037 point 8), or null when the Vertex's own Agent ran. Provenance and the
   round's comment read both from the record, so a Run that resumes renders the same rows. The call's intent payload
   (`writeAhead.CallPayload`) saves both before the call starts, so the evidence a later Run saves for a call gg's exit
   cut off names the Agent that ran it: a walk in that Run reads its own `run.quota` and could end at another.
2. **The Visit pins the Agents its fallback list reaches.** The Configuration Snapshot gains `use`, the Vertex's
   Agent's name (null for an inline Agent), since a Run that resumes the Visit may run a Flow that renamed it, and `fallbacks`: each Agent
   the Vertex's Agent reaches through its list, in turn through theirs, by name, with its Persona's name, bytes and
   hash, pinned at the Visit's entry beside the Vertex's own Agent, so a resumed Visit runs the fallback it entered
   with.
3. **Each Agent its own retry budget in an Action (Q3 A).** `retries` keeps the Vertex's own Agent's budgets under the
   Action's key, as before, and a fallback Agent's under that key with its name after a slash: `green/2/agent/1/backup`.
   A caught failure spends neither; an uncaught one spends the budget of the Agent that failed.
4. **One Session per Action still (Q2 A, Q5 A).** `sessions` stays keyed by the Action, with no Agent in its key: every
   change of Agent in an Action, a return to the Vertex's own included, starts clean with a fresh Session, which
   replaces the entry, so no Session is kept for each Agent.
5. **`RECORD_SCHEMA_VERSION` goes to 7** under ADR 0024's rule: `agent.name`, `fallback`, `use` and `fallbacks` are optional
   when read, so a version 6 row, which holds none, still reads, and a version 5 row is refused. The Epic Record shares
   the version. A retries key with an Agent's name is a new key of a keyed object, which any version reads.

## Considered options

- Each Session entry names its Agent, with `sessions` keyed by Action and Agent (Q2 B). Rejected: a cut-off call has
  no Session, so its evidence would still need `agent`, and two places would name an Agent; a returning Agent would
  resume a Session that describes edits the rescue reset away (Clarify round 2).
- Swapping the snapshot's Agent at a change of Agent. Rejected: the snapshot is what the Visit entered with, and a
  return to the Vertex's own Agent would need the original back.
- One retry budget for the Action, checked against the running Agent's limits (Q3 B). Rejected: a fallback taken once
  the budget is spent would get no retry, and the count would mix two Agents' limits.
- Each Agent's budget reset at every change of Agent. Rejected: a ping-pong between two Agents would then be bounded
  only by the Action Cap.
