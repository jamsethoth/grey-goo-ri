---
status: accepted
date: 2026-12-09
---

# A resume keeps the person's Resume Note on its Event

Amends request L12's `gg work resume` and the frozen Events (#23, `docs/interfaces/events.md`) for grey-goo-ri issue
#675. Only a Vertex behind an Approval Request gets a person's answer back today; every other stop is a one-way trip. A
person can resume the Ticket at a Vertex, but cannot tell its Agents why or what to do. The owner decided Clarify's Q1 C,
Q4 A, Q5 A and Q6 B on 2026-12-09.

1. **Where the words come from (Q1 C, Q5 A).** `gg work resume` takes `--reply <text>` or `--reply-file <path>`, `-`
   reading standard input, never both. Without either, the resumer's non-blank comments on the Ticket after the stop's
   comment, the last comment gg posted in the Execution, are read as a Decision's reply is; with none posted, there is no
   note. The flag wins when both exist. The file is read before gg touches the repository.
2. **What it is called (Q6 B).** A Resume Note, a GLOSSARY.md term; "direction" is an Outcome's kind.
3. **Where it is kept (Q4 A).** `ticket_resumed` gains `resumeNote`, the Resume Note or null, and
   `EVENT_SCHEMA_VERSION` goes to version 5. A version 4 row, which has none, still reads (ADR 0024). The Execution
   Record is unchanged, so `RECORD_SCHEMA_VERSION` stays.

## Considered options

- Only the issue comments (Q1 A) or only the flag (Q1 B). Rejected: gg is driven from the command line or by an agent
  first, and a person on GitHub should still be heard.
- gg posts a flag's note as a comment on the issue (Q4 B). Rejected: a GitHub write on every resume, which a gh outage
  fails, and the Trace still lacks the words.
- No copy beyond the Execution Record (Q4 C). Rejected: `gg work abandon` deletes the record's row, and a Trace would
  show who resumed but not what they said, unlike an Approval reply, which its Decision's Event keeps (#333).
- "reply", a Decision's word, as the name (Q6 A). Rejected: one word would name two things.
- `--reply` alone, the shell reading a file (Q5 B). Rejected: through a cmd.exe shim a note past about 8,000
  characters fails, and an unquoted `&` cuts it.

## Consequences

Every Agent Visit after a resume is briefed with why the Ticket stopped and its Resume Note (#675 Q2 A).
