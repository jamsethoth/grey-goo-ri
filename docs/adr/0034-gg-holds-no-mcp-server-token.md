---
status: accepted
date: 2026-11-28
---

# gg holds no MCP server's token

Amends the frozen Harness contract (#23, `docs/interfaces/harness.md`, its `validate` row) and request 3.1's secrets
paragraph, for grey-goo-ri issue #517, part of epic #478. Request 3.1 had gg refuse a literal in an Agent's
`mcp.env`, expand each `${VAR}` reference into a temp file and redact every expanded value from what it writes. No
`mcp.env` key exists: an Agent's `mcp` lists server names, as `skills` and `plugins` do, and each CLI keeps a server's
definition in its own store. The owner decided Clarify's Q1 A, Q3 A and Q4 A on 2026-11-28, and that the solution is
common to every Harness, with what differs per CLI only in its adapter.

1. **A Harness's `validate` refuses a listed MCP server that would make gg hold its token** (Q1 A, Q4 A). It refuses
   a server whose stored definition holds a literal value or forwards a variable from gg's environment, and accepts
   one that uses the CLI's own login, a headers helper command, or a launcher command that resolves a reference (such
   as `op run`). Only the adapter knows where its CLI keeps a definition and which keys hold a token. Codex's launch
   lists afresh before each spawn (ADR 0031 point 7), so a token added to a listed server since preflight fails that
   call before it spawns, naming the server and the key.
2. **`validate` resolves a `Validated`, `{ ok, errors, refusedServers }`**, each refused server as `{ server, key }`:
   the key that holds or forwards the token, never its value (`lib/run-context.ts`). Preflight reports each as one
   `mcp-server-refused` Problem `{ vertex, harness, server, key }` at the Vertex, a new code under problems.md's
   promise, and `errors` as before under `harness-preflight-failed`. A Harness whose CLI runs no listed MCP server
   (Claude, which declares `mcp` unsupported) gives an empty list.
3. **Codex launches with `mcp_oauth_credentials_store="keyring"`** (Q4 A), so a server's OAuth login never lands in a
   file in gg's Codex home; the launch profile's version bumps to 2. Where no OS keyring is available such a login
   fails, and only a launcher works there. The example's three Codex recordings stay at version 1 (Q5 A): its golden
   test admits them while each argv gg sends, less this setting, equals its recording's, which holds only while the
   example uses no MCP server; the next re-recording ends the exception.
4. **gg expands no reference and redacts no value** (Q2 dropped under Q4 A): it holds none. A server whose listing
   lacks the keys the adapter reads is refused as an unexpected listing (Q3 A), so a new CLI version that moves a
   token key fails closed.
5. **`FAKE_HARNESS_VERSION` goes to 9** under AGENTS.md's freeze rule, since the contract's `validate` result changed.
   The fake's `validate` gives an empty `refusedServers` unless a test scripts one.

## Considered options

- An `env` key per listed server in gg.json, with `${VAR}` references gg expands (Q1 B). Rejected: a new configuration
  shape every Harness must hand to its CLI, and gg would hold each token in its environment, which every call and
  Check inherits.
- gg reads the named variables and masks their values wherever it writes (Q1 A's first answer, Q2). Rejected by Q4 A:
  masking needs gg to hold the value, which the model's shell can then read from the environment.
- Leave it until a second Harness runs MCP servers (Q1 C). Rejected: Codex runs them now.

## Consequences

A server's token reaches neither gg's configuration, its environment, its records nor its Events. A server that
returns its token in a tool result still reaches the model, out of gg's reach; the CLIs' own logins, other tokens in
the environment and credential files on disk are #563's. When Claude's Harness runs MCP servers, its adapter reads
Claude's server store under the same rule.
