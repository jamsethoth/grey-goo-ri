---
status: accepted
date: 2026-12-05
---

# A scratch Procedure gives its Visit a copy of the worktree to write in

Amends request 3.2 and 3.4 (the Procedure object table) and the frozen Harness contract (#23,
`docs/interfaces/harness.md`, `SentCall`) for grey-goo-ri issue #615, part of epic #619. QA's value is its probes: a
vacuity probe breaks a changed behaviour in a throwaway copy and shows its test fails. A read-only Agent can write
nowhere: the Integrity Assertions hold its worktree's head, index and tree (`lib/integrity.ts`), and Claude's read-only
launch allows only the Declared Commands and read-only git. So #616's QA Vertex has no place to make that copy (#518,
D2 B). The owner decided Clarify's Q1 A to Q5 A on 2026-12-05, and drew the line between the two kinds of write: a
Ticket's code changes only in its worktree, and only gg's `commit` Action commits it; a scratch write lands outside the
worktree, is never committed, and is removed after the Visit.

1. **A Procedure asks for it: `scratch: true` (Q1 A).** The key sits beside the Procedure's optional `access`, and
   only that Procedure's Visits get a scratch directory, so a Procedure that sets none stays as narrow as before.
   Amended 2026-12-24 (grey-goo-ri issue #681; the owner's answer on #672, Q1 B): the review's Procedure in this
   repository's Flow, which this point first left out, sets `scratch` too, so the reviewer can run a probe of its own.
   Each review Visit now pays the copy (Consequences) and has the exposure point 7 accepts for QA.
   A Vertex grants it, not an Agent, so an Agent's fallback (ADR 0037) gets the same scratch with no new equality
   rule. The validator accepts only `true`, as `access` accepts only `read-only`: any other value is the new
   Problem code `invalid-procedure-scratch`, and the key on a Procedure with no agent Action is `needs-agent-action`.
   A writing Procedure may set it too. The Resolved Flow carries `scratch: true` only on a Procedure that sets it, so
   a Flow that sets none keeps its Config Hash.
2. **What it holds (Q2 A).** A detached git worktree of the Ticket's worktree, at its HEAD, with HEAD's tree as its
   index, into which every file of the worktree but its `.git` file is copied: uncommitted, untracked and ignored files
   and installed packages included. git run in the copy reads and writes the copy's own index and HEAD, never the
   Ticket's, which a plain copy's `.git` file would reach. No link is made: a junction or symbolic link in the worktree
   is copied as the files it points to, since an `rm -rf` that followed a probe copy's `node_modules` junction once
   emptied a ticket worktree's (#531, gg-ticket's no-link rule). Left out are a link with
   no target, a link to a directory that holds one the copy entered on its way to the link (a cycle), and any directory
   at or below the scratch root that a link leads to, where the copy would read what it writes or another Visit's files;
   the files such a link leads to outside the scratch root are still copied (#635).
3. **Where, and for how long.** At `<user directory>/scratch/<execution>.<vertex>.<visit>`, the user directory being
   `GG_HOME`'s (where the user's `gg.json` and gg's Codex home live), outside the repository: Codex keeps `.git`
   read-only even under a writable root, and node and git both walk up from where they start. It is made when the Visit
   starts its Actions in a gg process, after the dirty-worktree check, and removed when that Visit ends there, however it
   ends: its Outcome, a stop, an Integrity Violation, a hold or a fault. Every Attempt of the Visit is sent the same
   path. A Visit a later Run resumes, after gg's exit cut it off, gets a fresh copy at the same path.
4. **A removal that fails leaves a leftover the next Run removes while git still lists it (Q5 A, #615 D7 A).** Removal
   deletes the directory, with the retries gg uses for worktree files, then prunes its git worktree entry. On Windows a
   process whose working directory is inside it blocks that; gg then prints a warning naming the path, which asks the
   user to remove it by hand once nothing holds it, and goes on: the Visit's result stands, and the Ticket is not held.
   At its start, each `gg run` removes every leftover scratch directory of the repository that git lists as a detached
   worktree under the scratch root, except one whose Ticket's lock another process holds: that Ticket's Run is live and
   its Visit may be using it. A leftover whose `.git` file the failed removal deleted loses its entry at the next prune
   of any other copy, so no sweep finds it, and the warning covers it: the scratch root is shared by every repository,
   so a sweep cannot remove a directory git does not list as this repository's. A Pending cleanup hold's scratch
   directory is removed like any other: a later Run confirms Command Cleanup by the containment it recorded, not by the
   directory.
5. **The call carries the path.** `SentCall` gains `scratch`, the directory's path, or null for a Procedure that sets
   no `scratch`. `FAKE_HARNESS_VERSION` goes to 10 under AGENTS.md's freeze rule, since the contract's `SentCall`
   changed. Nothing is saved: the path follows from the Execution and the Visit, so the Execution Record and the Events
   are unchanged and no other version moves.
6. **`confinement` keeps its values; each Harness grants one path.** Claude stays `trusted-commands` (ADR 0025) and
   Codex `codex-sandbox` (ADR 0031): the grant is a path rule inside each, not a new mode.
   - Claude: the call adds the directory with `--add-dir`, gives a read-only Agent the Edit and Write tools, and allows
     them only there (`Edit(//<scratch>/**)`, `Write(//<scratch>/**)`); under `--permission-mode manual` with no
     prompt, an edit anywhere else is refused. A `cd` into an added directory is allowed. `claude-headless` goes to 4.
   - Codex: a read-only call with a scratch directory runs under a permission profile in place of `-s read-only`: the
     worktree `read`, the scratch directory `write`; a `workspace-write` call adds it as a writable root. Codex refuses a
     rule its runtime cannot enforce, under MXC on Windows too. `codex-exec` goes to 3.
7. **Every Declared Command may run in the copy (Q3 A).** The Agent changes into the scratch directory and runs a
   Declared Command there as it does in the worktree, so QA can run the test it broke on either Harness. On Codex every
   command runs in its sandbox, so a write to the worktree is refused. On Claude commands run unsandboxed: a command's
   write to the worktree's tracked or untracked files is caught after the call, an Integrity Violation, and a write to
   an ignored file or outside the worktree goes unseen. That is the exposure a writing Agent already has (GLOSSARY,
   Trusted-Command Mode); Claude's own sandbox, which would refuse it, does not run on native Windows.
8. **Each Harness is shown to refuse on its real CLI (Q4 A).** One new scenario in each recorder
   (`scripts/record-claude-scenarios.ts`, `scripts/record-codex-scenarios.ts`) writes in the scratch directory, writes
   in the worktree, and runs a Declared Command in the scratch directory; the owner runs both. The contract cases replay
   them over the fake CLIs: a write in scratch passes, a write in the worktree is refused, and scratch is gone after the
   Visit.

## Considered options

- The Agent asks for it, a Permission Intent `scratch: true` (Q1 B). Rejected: a second equality rule for a fallback
  beside ADR 0037's `access`, a Capability field and so a frozen-interface change, and one Agent could not review
  without scratch and run QA with it.
- Every read-only Visit gets one (Q1 C). Rejected: the reviewer would gain Edit, Write and unconfined commands it never
  needs, and every review round would pay the copy. Since #681 this repository's review takes both on (point 1), by
  its own Procedure's key: a read-only Procedure without the key still gets none.
- A plain copy without git (Q2 B). Rejected: a test command that reads git, such as this repository's `changed` stage,
  fails in it.
- An empty directory (Q2 C). Rejected: a read-only Claude Agent has no copy command, and no test can run there.
- Commands in the copy on Codex only (Q3 B), or none until Claude's sandbox runs on Windows (Q3 C). Rejected: QA's
  vacuity probe would work on one Harness, or on none.
- Argv cases now and the real behaviour at the acceptance run (Q4 B). Rejected: a CLI that ignores the rule would be
  found after #616 builds on it.
- Hold the Ticket until its scratch directory is removed (Q5 B). Rejected: a scanner or an open editor would stop a
  Ticket over disk space.

## Consequences

A scratch Visit pays the copy: about 4 s and 72 MB with installed packages (#615's Clarify probe), and only on the
Procedures that set the key, #616's QA Vertex first. A leftover git still lists is removed by the next `gg run`; one
whose entry a prune dropped stays until the user removes it, as its warning asks. A link in the worktree arrives in the
copy as files, so a POSIX `node_modules/.bin` link becomes a copy of its script; a Declared Command that names its
script's path, as this repository's do, is unaffected.
