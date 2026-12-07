---
status: accepted
date: 2026-12-07
---

# A call its CLI gave up on for the schema is completed with no response

States a rule of the frozen Harness contract (#23, `docs/interfaces/harness.md`) for grey-goo-ri issue #634. When a
model's answer fails the output schema on every try Claude Code allows, the CLI ends the call as an error, exit code 1,
with the result subtype `error_max_structured_output_retries`. gg read that as a failure of class `unknown`, which ends
the Ticket at needs-human, while a malformed answer gg reads itself gets a `parse-retry`. One of #615's 14 recorded
Claude example calls ended this way. The owner decided Clarify's Q1 A and Q2 A on 2026-12-07.

1. **The call is `completed` with `response: null` and no failure (Q1 A).** It is the malformed case the contract
   already has, so the Transition Table is unchanged: `parse-retry` while the `parse` budget lasts, then the Outcome
   `harness-unparsed`. The exit code stays 1, and the Action Event's `finalEventSubtype` still names the give-up.
2. **Only the give-up itself is read so.** A call whose init line reported plugin or MCP server errors still fails for
   them, whatever its answer, and a call gg stopped keeps its own status. An API retry earlier in the stream does not
   make the give-up a failure, since it is not what ended the call.
3. **The retry resumes the Session that gave up, with gg's parse-retry nudge (Q2 A)**, as after any malformed answer
   (request 3.4), so it repeats no work. It may give up again.
4. **`FAKE_HARNESS_VERSION` goes to 11** under AGENTS.md's freeze rule, since the contract's `response` rule changed. The
   fake's scripting keys are the same: it scripts the case already, as a null `response`. No field, value or Failure
   Class is added to the Execution Record or the Events, so their versions stay, and a saved row keeps the result it was
   saved with.

An Agent's `fallback` (ADR 0037) therefore catches a give-up by `outcome: harness-unparsed`, once the `parse` budget is
spent, and no longer by `failure.class: unknown`.

## Considered options

- A Failure Class of its own, `unparsed` (Q1 B). Rejected: the same fault would have two shapes, gg's own malformed
  answer with no class and Claude's with one, and a saved class is hard to take back.
- The Transition Table reading `finalEventSubtype`. Rejected: it puts a Claude name in gg's core.
- The last refused answer as the `response`. Rejected: gg would judge an answer the CLI had refused.
- A fresh Session with the Brief for the retry (Q2 B). Rejected: it repeats the whole Action, a writing Agent finds its
  own uncommitted changes with no note of them, and it needs a new saved field.
