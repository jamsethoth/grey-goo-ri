---
status: accepted
date: 2026-12-19
---

# A guarded Agent's commands find no real CLI by name

For grey-goo-ri issue #743. A read-only Agent's Persona told it never to start a real `claude`, `codex` or `gh`, and on
two routes that sentence was the only guard: a test file run through the `test-file` Declared Command, and the reviewer
on Codex, whose read-only sandbox runs a shell command without approval. On #720 a reviewer ran `gg doctor` and the real
`claude` ran. The owner decided Clarify's Q1 A, Q2 A and Q3 A on 2026-12-19.

1. **The key (Q3 A).** An Agent key `realClis`, true or false, checked at every site an Agent key is written and
   overridable per Vertex. Unset, it follows the call's access: a read-only call is guarded, a workspace-write call is
   not (`lib/harnesses/real-clis.ts`, `available`).
2. **The guard (Q1 A).** A guarded call's commands get a PATH on which a start of `claude`, `codex` or `gh` by name
   fails, typed or from a test file. Claude sets no environment for its commands alone, so the CLI's own environment
   carries it; Codex gets it through `shell_environment_policy.set`, which leaves Codex and its helpers their own.
3. **The mechanism, by platform.** On Windows each PATH directory holding one of the three (as `.com`, `.exe`, `.bat`,
   `.cmd`, `.ps1` or a bare name) is left out. Every other entry is handed down as Windows' final path for it, the
   folder gg checked; an entry with none is left out too: one not fully qualified (relative, `.`, rooted on no drive
   such as `\tools`, drive-relative such as `D:tools`, an unexpanded `%VAR%`, empty), one ending in a dot or a space
   unless a folder of that literal name exists (then handed down: a dot one as below, a space one harmlessly, since a
   PATH search appends the file name after it), and one for a missing folder. gg reads such text from its own directory
   and drive, the commands from theirs, trimming trailing dots and spaces, so no check of gg's can judge it. PATH is
   split at every semicolon first, so a quoted entry holding one is judged in pieces, and the piece before it stays
   when it names a folder. A final path is read literally, but the commands read PATH as Windows does, splitting at
   each semicolon and dropping a folder name's single trailing dot, so a final path holding a semicolon or a folder
   name ending in one dot (a last folder such as `t.`, a middle one such as `x.`, or a link to such a folder or to one
   whose name holds a semicolon) is handed down as is and may name another folder to the commands: a gap left for a
   follow-up, reached by no PATH on the machine probed (#743 review r3, D5 A). Elsewhere a directory of stand-in
   scripts in the call's Run directory goes first; each says why and exits 127.
4. **gg's own starts.** gg finds its CLI on its own PATH before the launch, so the guard on the CLI's environment does
   not stop it; `gg doctor --probe` finds it the same way. A guarded call's commands also get `GG_REAL_CLIS_PATH`, gg's
   full PATH, which only gg ask-session reads, taking it back as its PATH before it starts any CLI, on any Harness
   (ADR 0029 point 6). `gg doctor` never reads it, so run by a guarded command it finds no CLI.
5. **What it does not stop.** A start by full path, or through `GG_REAL_CLIS_PATH`. The Persona sentences stay for
   that. A real recording per Harness (Q2 A) shows whether each CLI's shell keeps the PATH gg sets.

## Considered options

- Only an ADR, accepting the Persona sentence (Q1 B). Rejected: it was skipped on three tickets.
- The guard for every Agent (Q1 C). Rejected: the owner wants it per Vertex, with read-only as the default.
- A list of names to hide (Q3 B), or the `network` intent (Q3 C). Rejected: no Agent needs a partial set, and
  `network` would couple two meanings.
- Empty `.exe` stand-ins first on PATH on Windows (an earlier Green build). Rejected: a spawn with no shell fails
  quietly, but cmd and PowerShell show a "This app can't run on your PC" dialog and wait on it.
- Leaving directories out everywhere. Rejected: outside Windows `/usr/bin` or `/opt/homebrew/bin` often holds `gh`
  beside git, node and the shell.

## Consequences

On Windows a guarded Agent also loses each tool that shares a directory with a real CLI: with an npm-installed
`claude` or `codex`, that is the npm global directory, `gg` included, so a guarded command cannot start `gg ask-session`
by name. A follow-up can narrow this. Both launch profiles move: `claude-headless` 7, `codex-exec` 5.
