# grey-goo-ri

Grey goo, regulated intelligence. A configurable bounded workflow graph of persona Agents, each a persona, model, effort and tool set
handed to an agentic harness (Claude Code or Codex CLI), that takes GitHub tickets from plan to reviewed pull request
with deterministic gates, full tracing and usage metrics. Successor to feature-flow.

Status: under construction, and not yet usable on a real ticket.

- `gg init` writes an example, a Flow with its Agents, Procedures, Briefs and Personas, into `.agents/gg/` of the
  repository, and keeps one that is already there. It also creates your own `gg.json`, with the machine settings
  `maxParallel` and `worktreeRoot`, in `GG_HOME` (default `~/.agents/gg/`), where your own Flows go too, named
  `user:<name>` when you run them. `gg init --harness <name>` names each Agent's harness, model and effort.
- `gg doctor` validates the configuration and prints each Resolved Flow.
- `gg run <ticket>` would carry a Ticket through its Flow, but the Claude Code and Codex Harnesses are stubs, so its
  preflight fails with "not implemented" for every Vertex that has an Agent, before any Ticket is admitted.
- `gg init`, `gg doctor` and `gg run` act on the repository holding the current directory, or the one `--repo <path>`
  names. A Run reads the repository's GitHub `owner/name` and puts each ticket worktree at
  `<worktreeRoot>/<owner>/<name>/ticket-<n>`.
- `gg work abandon <ticket>` sets a Ticket's Execution Record aside as abandoned, so the next `gg run` starts over, and
  keeps its worktree and branch. `gg work restore <ticket> [<Execution id>]` brings back the one of that id, or the last
  abandoned without an id, swapped with a newer one if there is one. A Ticket keeps every abandoned record; of those gg
  cannot read, only the last.
- `gg work approve <ticket> <outcome>` answers a Ticket's Approval Request. Until `gg run` takes the answer, `--replace`
  changes it and `gg work withdraw <ticket>` takes it back.
- `gg work resume <ticket> --at <vertex>` hands a stopped Ticket back to its Flow and runs it, and
  `gg work done <ticket>` records that a person finished it by hand. Once you merge the PR of a `ready-for-qa` Ticket,
  the same command closes the Ticket out: it records it as `done` and removes its worktree, its local branch and the
  Rescue Refs its Execution Record names.
- `plan`, `publish`, `trace`, `stats`, `gg work list` and `gg work reset` are not implemented.

## Install

gg installs from a clone of this repository, linked into npm's global prefix. It needs Node 26.13 or later.

```
git clone https://github.com/jamsethoth/grey-goo-ri.git
cd grey-goo-ri
npm ci
npm install -g .
```

`npm ci` installs gg's dependencies in the clone, not globally. `npm install -g .` (or `npm link` in the clone) puts a
link to the clone in the global `node_modules` and a `gg` command on the path, so `gg` runs the clone's files. Check it
with `gg --help`.

To update, run `git pull` and then `npm ci` in the clone; the link stays. To remove gg, run
`npm uninstall -g grey-goo-ri`.

A copy of gg cannot start, so `npm install -g <tarball>`, `npm install -g git+https://…` and a published package all
fail with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. gg's TypeScript runs through Node's type stripping, with no
build step (ADR 0018), and Node will not strip types in a file whose real path is under `node_modules`. A linked install
keeps every real path in the clone. `package.json` is private, so `npm publish` refuses gg until
[grey-goo-ri issue #243](https://github.com/jamsethoth/grey-goo-ri/issues/243) builds it for publishing.

Behaviour is decided by `docs/requests/node-harness-dag.md`; contributors and agents start at `AGENTS.md`.

License: AGPL-3.0-or-later.
