---
status: accepted
date: 2026-12-27
---

# A failed Check hands on its output

Adds an output to every Check kind but `repeat`, for grey-goo-ri issue #782. gg kept what a Check printed for later
Vertices only when the Check passed, as its `evidence` (N9), or inside `<vertex>.rescue` when the failing Vertex's Agent
had left work to rescue (R5c, W3). A failed Check with no Agent's work beside it, such as the CI gate, routed to a
Vertex that was told nothing about the failure. The owner decided Clarify's Q1 B on 2026-12-27.

1. **What is handed on.** A failed Check leaves `<vertex>.<check>.output`, text: its command's output, or its reason when
   the command printed nothing or none ran. When a command that failed by its exit alone printed nothing, the Check has
   neither, and the text is empty. A `repeat` Check gives neither a command's output nor a reason, so it leaves none.
2. **Diagnosis, never proof.** N9 stands: `evidence` exists only when the Check passed. A later Vertex reads `output` to
   find what went wrong; no Check, Claim or PR body may take it as showing that something holds.
3. **One result per Visit.** Within a Visit, a pass drops the `output` of the failure before it, as a failure drops a
   pass's `evidence`. Across Visits an input reads the latest that produced a value (S4), so a pass in a later Visit
   does not hide an earlier failure; `once` ends that at the reading Vertex's next Visit.
4. **The Flow still routes.** gg supplies what went wrong; the Flow says where the failure goes and names the input. The
   validator counts `output` as it counts a rescue: it may arrive, but no route guarantees it, since another Check may
   be the one that failed. So a required input fed by it alone is an error; the input is `optional` or `once`.
5. **No version bump.** The frozen Execution Record (#23, `docs/interfaces/record.md`) already lists
   `outputs[].value.output` as optional text on any Action's output, and its reader accepts it there. No saved shape
   changes, so `RECORD_SCHEMA_VERSION` stays 9 (ADR 0044 point 4).

## Considered options

- A second Check in the Flow that reports the failure and always passes, so its `evidence` is handed on (Q1 A). Rejected:
  it closes the gap for one Flow, and the next one meets it again.
- A rescue with no ref. Rejected: `<vertex>.rescue` promises one.
- Adding the text to the next Brief with no input named. Rejected: a Vertex that already reads the rescue would print
  it twice.

## Consequences

Any Flow gives a failure's text to the Vertex it routes to with one input and a line in its Brief. gg saves the last
65,536 characters of a command's output, and a Brief prints the last 6,000 of a reference ending in `.output`, so a
Check whose failure is long must print what matters last. An Execution Record saved before this has no such output; an
input over it is absent there. A failed Check now reports something, so for a `once` input a Visit whose only Action was
that Check counts as a Visit since the value, as the request document says; before, it left only its cleanup report,
which does not count (#747).
