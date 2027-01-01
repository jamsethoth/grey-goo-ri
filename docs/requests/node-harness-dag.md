# Request: an agent / harness / workflow-graph framework for ticket-driven agentic development

Date: 2026-10-14, revised 2026-10-15 after an adversarial review. Owner: James Irwin. Status: ready for planning.
Supersedes feature-flow (`C:\dev\projects\feature-flow`, main at 89e1d67). The new tool is `gg`.

This document is organised by capability. Where it shows config or grammar, the shape is an illustration of what the
capability must support, not a syntax decision. The planning session decides syntax, ticket by ticket. The authored
graph is a bounded workflow graph: every cycle contains an Edge or Vertex with a Bound, and exhausted Vertex
targets cannot form a loop. "DAG" in older notes means this.

## 1. Target, in the owner's words

"The workflow is a configurable dag, where each node is a persona definition, a model, an effort, and a set of skills
and mcps and plugins passed to an agentic harness. If we have this core behavior, we can then configure the dag at will
and expand or reduce the scope as necessary for different workflows. The node should be an abstraction, with harness
specific implementation for codex and claude to start."

In gg's language (GLOSSARY.md) "node" in this quote is now an Agent, the reusable declaration, or a Vertex, its
placement in a Flow.

Also required: usage metrics for every harness, detailed per-vertex tracing, a unified end-to-end view of a run, and
management of the work submitted to a workflow across all its instances on one machine. The existing feature-flow
implementation is thrown away; this is a ground-up rewrite in this repository.

## 2. Non-negotiables

- Plain Node ESM, Node 26 LTS (26.13 or later, ADR 0020), native Windows first, nothing to install beyond Node and
  the harness CLIs; npm dependencies are allowed when they earn their place, node built-ins preferred. Spawn
  executables without a shell;
  a command string that cannot be avoided goes through the job-object runner.
- Agents never run git write commands or gh. The orchestrator owns commits, pushes, PRs, comments and labels.
- Topology is data. Work is code: gg's own Actions, Check kinds and integrity rows. A Procedure composing them is
  data (ADR 0014). No per-agent code; an agent is only configuration.
- A session starts empty. The shipped defaults add no skills, plugins, MCP servers, hooks or repository instructions
  to any session. Everything an agent gets is declared in config. Ponytail and every other plugin are user or repo
  config, never framework.
- No degraded runs: an agent field its harness declares unsupported fails preflight; a field declared hint runs with
  its declared semantics and is recorded as hinted; a permission intent must be enforceable on every surface the
  agent uses or preflight fails. Nothing is silently dropped.
- Every agent action is traced with normalised usage. A field a harness cannot produce is declared absent, never zero.
- Wrongly advancing is costlier than wrongly holding. Advance needs evidence. Which Checks a Procedure requires for each Claim
  token is configuration, visible in validation output; that advance never happens while a required Check is failing
  or was run on another tree, and that integrity violations stop, is not. Which legitimate Outcome a Visit takes is
  the Procedure's rule tables (ADR 0014).
- GitHub issues are the source of truth for what work exists and what humans decided. The local execution record is
  the source of truth for where the machine was. Human decisions are read only from records GitHub cannot edit.

## 3. Capabilities

### 3.1 Agent

An Agent is a named, declarative unit of work for one Agent CLI. Fields, all with declared semantics per harness (3.2):

| Field | Meaning |
|---|---|
| `harness` | `claude` or `codex` |
| `model`, `effort` | harness-native strings; shape validated at load, value validated by the CLI; effective value recorded per action |
| `persona` | markdown file name, resolved beside the `gg.json` that declares the Agent, the repository's or the user's (ADR 0022); gg ships none (ADR 0014); hashed |
| `skills`, `mcp`, `plugins` | lists applied generically by the harness; no plugin name appears in code; default empty |
| `mode` | `headless` (default) or `interactive` (the planner) |
| `access`, `network` | permission intents: `read-only` or `workspace-write`; network boolean. Harness translates per surface |
| `resolutionPolicy` | per-class retry budgets and the hand-off budget (3.4, ADR 0029); shipped default, overridable per budget. Outcome order is the Procedure's (ADR 0014) |
| `contextBudget` | optional; past it the agent hands off: it ends its Attempt with a note of what remains, and the next Attempt starts a fresh Session with the note, the handed-off Session kept on the record for a question (ADR 0029); the harness compaction threshold stays set above it as a backstop; compaction count logged |
| `timeouts` | optional stall and wall-clock overrides (3.5) |
| `realClis` | optional boolean: whether the Agent's commands may start the real `claude`, `codex` and `gh`; unset, `false` for a `read-only` call and `true` for a `workspace-write` one; a Vertex may override it (#743) |
| `fallback` | optional ordered list of `{ use, when }`: the Agent that takes the next Attempt, and the condition it is taken on (Fallback, below; ADR 0037). A Vertex takes none of its own |

Agents live in a shared `agents` library in each source's `gg.json`, and a Flow uses only its own source's. A vertex in a flow either inlines a definition or
`use`s a library agent with field overrides. Provenance, stats, session state and the trace key on the vertex id and
visit number.

Fallback (ADR 0037): an Agent's optional `fallback` is an ordered list of `{ use: <agent>, when: <condition> }`, the
user's choice of which Agent takes the work and when. `when` is one Rule Table condition (3.4) over `failure.class` and
`outcome` (the Visit's last Attempt's Failure Class, and its engine Outcome when that is `harness-transient`,
`harness-timeout`, `harness-unparsed` or `harness-handoff`), `visit`, `vertex`, `run.quota` and `run.unavailable`. The
two `run` fields are booleans about the Harness of the Agent whose list is read, false at each `gg run`'s start:
`run.quota` is true once that Harness gave a `quota` failure earlier in the same `gg run`, `run.unavailable` once it
failed preflight. The validator refuses a value its field can never hold (ADR 0040). Before every Attempt, from the
Vertex's Agent, the first entry whose `when` holds picks the Agent, whose own list is read in turn; the validator
refuses a cycle, and a fallback whose `access` differs from its Agent's. A failure is caught when, in that walk after
it, an entry's `when` holds and the walk ends at an Agent other than the one that failed: that Agent runs the next
Attempt, in the same Visit, in place of the failure's fixed row (3.4), after a writing Agent's work goes to a Rescue Ref
and the worktree back to the Visit's baseline (ADR 0011), in a fresh Session, with no Approval. An Integrity Violation
and `cleanup-unconfirmed` are never caught. `gg doctor` warns on an entry that names `auth` or `budget`. Preflight fails
an Agent on a Harness that failed it unless an entry whose `when` holds with `run.unavailable` true and no failure yet
names an Agent on a passing Harness.

Secrets (ADR 0035, #517): gg holds no MCP server's token. An Agent's `mcp` lists server names only, and each Harness's
`validate` refuses a listed server whose stored definition holds a literal value or forwards a variable from gg's
environment; a token comes only from the CLI's own login or a command the definition runs to resolve one (such as
`op run`). Each refusal is an `mcp-server-refused` Problem naming the server and the key, never the value, so gg expands
no reference and has no value to redact. A test refuses a sentinel token and asserts it appears in no gg-written
artefact.

### 3.2 Harness

One module per CLI exporting the same contract. Tests inject one fake harness object. Field names and the capability
matrix follow Archon's provider contract for comparability
(https://github.com/coleam00/Archon/blob/main/packages/provider-contract/src/capabilities.ts); module layout is
guidance, not a requirement.

```
name, capabilities, protectedPaths, validate(agent), resolveTools(agent, ctx), run(call),
interactiveArgs(agent, opening, opts), metrics(session), doctor(cfg)
```

`protectedPaths` lists the paths that configure the Harness, which 3.6 adds to the Protected Files. Harness knowledge
lives only in the Harness modules: no other module names a Harness, so a new Harness is one new module and one entry
in the list of shipped Harnesses.

Capability semantics, per field per harness: `exact` means the harness enforces the field; `hint` means the field
is passed as prompt text or a best-effort setting and the action is logged as hinted so eval can tell variants apart;
`unsupported` means an agent that lists the field fails preflight. A harness declares one of the three for `skills`,
`mcp`, `plugins`, `access`, `network`, `contextBudget`. Current declarations: Claude `plugins` exact, `mcp`
unsupported (until filtering lands), `skills` hint; Codex `plugins` exact, `mcp` exact for config servers, `skills`
hint until verified per installed version, `contextBudget` exact by its hand-off hook (ADR 0033). The matrix also declares `interactive`, `backgroundSessions`, `sessionResume` with its
preconditions, `structuredOutput`, `sandbox: none | codex-windows | codex-posix`, `peakContextReporting`,
`costReporting`, `turnCountReporting`, `toolCallReporting`, `reasoningTokenReporting`, `backgroundWork: reported |
none | unobserved`.

Permission intents are enforced per surface, and the harness states which surface each mechanism covers: shell
commands, built-in file tools, MCP tools, plugins and hooks, network. A combination the harness cannot enforce on
every surface the agent uses fails preflight; for example a Claude read-only agent that lists MCP servers, or a Codex
agent with `network: false` and an MCP server that reaches the network. On native Windows Claude has no command
sandbox. A Claude `workspace-write` agent therefore runs in a declared trusted-command mode, which the matrix names
as `confinement: trusted-commands` rather than a sandbox: only the repo's declared commands and gg's allow list may
run, git write and gh commands are denied, network tools are denied unless the agent allows network, and the
post-action assertions in 3.6 detect changes to the checked surfaces only. A command that writes outside the checked
worktrees or reaches the network through its own means is neither prevented nor observed in this mode. The owner
accepts this knowingly; the mode is recorded on every event and in the config hash, and it is never described as
equivalent to a sandbox.

`run(call)` returns three separate things, never conflated: the agent's structured response (unvalidated; its claim
is one field of it),
the harness result (`completed | failed | timed-out | killed`, session id, normalised usage cumulative and delta,
transcript path, exit code, signal, final event subtype, init metadata, permission denials, commands-run count as
diagnostics only), and for `failed` a typed `failure.failureClass` of `auth | quota | budget | rate-limited | transient |
unknown` with `retryAfterMs`. A harness never throws for an expected failure; a throw is an unexpected fault (3.4).
The orchestrator validates the claim against the schema regardless of harness and derives the outcome from the
transition table in 3.4. Outcomes are classified from the final event, not the exit code. A reported case where
Codex did not enforce the schema with MCP tools active is kept as a versioned regression fixture, not a rule.

`doctor` makes cheap checks on every `gg doctor` and `gg run` preflight, with no model call (ADR 0028): CLI versions
against pinned minimums, login state, the platform's shell, sandbox lock, labels the resolved flow references, and the
`--bare` help line, whose change is a warning naming `gg doctor --probe`. Model probes run only under
`gg doctor --probe`: `codex exec resume` with `--output-schema`, the Claude launch profile below, and a `--bare` probe
with `CLAUDE_CODE_OAUTH_TOKEN` so the switch to bare mode happens the day it works on a subscription; with no token it is
skipped with a warning naming `claude setup-token`. The launch profile in use is part of the config hash.

Claude launch profile, validated on 2026-10-15 against claude 2.1.300 on this machine with a subscription login:

- `--setting-sources ""` so no user, project or local settings file is read: no hooks, no installed plugins, no
  `enabledPlugins`. `--strict-mcp-config` with gg's own `--mcp-config` or none. A gg-owned `--settings` file for
  permissions and gg hooks (the context-budget hook). For a workspace-write call rules allow its shell's renames and
  copies, `mv` or `Move-Item`, `Rename-Item` and `Copy-Item` (ADR 0025 points 6 and 7). For an Agent with network they
  allow `WebSearch` and `WebFetch` on any page (#771). `--plugin-dir` per listed plugin. Environment
  `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Verified: the init event listed only
  built-in plugins, a project `.claude/skills` entry was absent, and a CLAUDE.md instruction was not followed.
- Read-only actions add `--restricted`, which confines file tools to the working directory and removes Bash and
  WebFetch unless `--tools` names them, plus `--disallowedTools "mcp__*"` unless the agent lists MCP. The review
  brief carries the diff text, so the reviewer needs no shell. Verified: `--restricted -p` authenticates with the
  subscription.
- Explicit `--permission-mode` and `--permission-prompts none`. `--system-prompt-snapshot off` on every call, with
  the persona supplied from the visit's pinned snapshot (3.5), written to a file in the run directory, never from
  the live configuration directories. A resumed call therefore sees exactly the persona the visit entered with, the hash
  recorded per action is the one the model ran, and a persona edit takes effect at a later Run's next Vertex entry.
- `--output-format stream-json --verbose`. The init event (first line) supplies `plugins`, `plugin_errors`,
  `mcp_servers`, `mcp_server_errors` and `capabilities`; a non-empty error array or a listed server not connected
  fails the action. The result event (last line) supplies usage, cost, turns, `structured_output`,
  `permission_denials`. Stream liveness feeds the stall timeout. Verified with `--json-schema` on a fresh session and
  on `--resume`. Fallback if the stream misbehaves on a future version: `--output-format json --verbose`, which
  returns the same events as one array; observed, not documented.
- Spawn the resolved `claude` executable directly, no shell. On this machine it is a native `.exe`; a `.cmd` shim is
  resolved to its target first. Prompts go through stdin or a file, never argv. Paths with spaces are tested.
- `--bare` is not used: it refuses subscription credentials ("Not logged in", verified), and reporters say the OAuth
  environment token is ignored under it as well. Bare mode also removes `.claude/skills`, `.claude/commands` and
  `.claude/agents` discovery, which the profile above does not promise to remove. The probe in section 9 saw a
  project skill absent under the profile, so this content is treated as potentially discoverable rather than as
  declared: gg does not rely on it being loaded or unloaded, its digest is recorded on every attempt so two runs that
  differ only in repository `.claude` content are distinguishable, the launcher acceptance test records whether the
  installed version exposed it, and the protected-files check in 3.6 stops an agent from changing it. This content
  is live, not pinned: a human may change it mid-visit, so every agent-action event records its current digest
  separately from the pinned config hash, and a test edits it between two calls of one visit and asserts both
  digests appear. This is the one stated exception to "sessions start empty".
- Cost and usage on `--resume` are the session's cumulative totals; gg stores the previous totals per session and
  logs the delta. The session id from the first non-resume call of each session is the one persisted; a resumed
  call's init id is never stored.

Codex specifics: every harness-owned key as a `-c` override, since CLI overrides rank above project and user config;
`--sandbox` and `-C` before `resume`; sandbox policy re-checked from the rollout on resume; strict output schemas;
`features.hooks` explicit; `commandWindows` required for any hook on win32; no fallback to unelevated, which #479
found isolates nothing usable, so an mxc error ends the call as a typed failure (ADR 0031); usage delta from the
cumulative `turn.completed`; rollout lookup by session id across the sessions tree; on a non-zero exit the failure
carries the stream's error and the CLI's stderr, since codex-cli 0.171 keeps no call log under `$CODEX_HOME/logs`
(#482 Q3 A); verify expected filesystem changes and checks rather than command counts. Installed: codex-cli 0.171.0 (#479),
which accepts `exec resume --output-schema`.

Claude `protectedPaths`: `.claude/`, `.mcp.json`, `CLAUDE.md`. Codex `protectedPaths`: `.codex/`, `AGENTS.md`.

Plugin hook injection is dropped (ADR 0033, #485): Codex runs hooks under `exec`, so no `harnesses.codex.injectHooks`
runner is built, and a listed plugin bringing hooks stays refused on Codex. A Codex Agent with a `contextBudget` runs
with `features.hooks=true`, `--dangerously-bypass-hook-trust` and gg's hand-off hook inline; every other Codex call
keeps hooks off.

### 3.3 Workflow definition

A flow is a graph of Vertices, each running one Procedure (3.4). A Vertex routes to another Vertex or to an end
(ADR 0014).

A source's `gg.json` declares Flows under `flows`, by name. Each object below takes only the keys listed; any other key fails
admission (`lib/validate/` holds the lists):

| Flow object | Keys | What each key takes |
|---|---|---|
| `flows.<name>` | `actionCap`, `ticket` | the Action Cap, a positive integer; the ticket section |
| `ticket` | `entry`, `routes`, `vertices` | the id of the first Vertex; the Flow-wide routes, from Outcome to target, for an Outcome a Vertex's own route does not name, where `*` catches any Outcome no route names and no Vertex's `*` caught; the Vertices by id |
| `vertices.<id>` | `use`, `procedure`, `inputs`, `route`, `max`, `exhausted`, and any Agent key (3.1) | the Agent it uses, whose keys it may override; the Procedure it runs (3.4); its Vertex inputs by name; its routes, from Outcome to target, where `*` catches any Outcome named in neither the Vertex's nor the Flow's routes; optional, the Bound on its Visits and the target when that Bound is exhausted |
| `route.<outcome>` | `to`, `max`, `exhausted` | a target is a Vertex id, `{ end: <end> }`, or this edge: the Vertex to go to; optional, the Bound on its traversals and the target when that Bound is exhausted, required with it |
| `inputs.<name>` | `from`, `optional`, `once`, `until`, `pick` | a reference path `<vertex>.<action id>.<output>`, such as `reviewer.review.response.findings`, or `<vertex>.rescue`, or a list of them where the latest Visit that produced any wins; optional, `true` when no route need produce one; optional, `true` when the value is absent once the Vertex, or a Vertex the value's Vertex reads, has had a Visit since it was made, so a Decision lapses once a Vertex it read has a newer Visit, which makes the input optional (#747); optional, `<vertex>.<action id>`, such as `owner-apply.commit`, or a list of them, where the value is absent once any of those Actions has made an output since it was made, which makes the input optional too (#799); optional, a field to project a list of objects onto |

The name a `gg.json` gives a Flow, Vertex, Agent, Procedure, Claim token, input or Action is a string with a character
other than whitespace. A Vertex id, an Action id and an input name are non-empty with no `:`, `.`, `/`, `--` or
whitespace: the Action Marker (3.5) and the Await and Decide Labels split on `:`, a reference path on `.`, the key an
Action's retries are saved under joins its parts with `/`, the HTML comment that carries a marker in a PR body or
comment ends at `-->` or `--!>`, and a marker is read back only when its parts have no whitespace. A
Procedure name takes the same form. Admission reports a name that breaks the rule at its location (R6d,
#269).

- Vertex: a `procedure` (3.4), an agent (3.1) when the Procedure has an agent Action, `inputs` read from earlier
  Vertices, and edges. A gate is a Vertex whose Procedure has no agent Action and a `command` Check.
- An approval vertex is a Vertex whose Procedure ends in an `await-approval` Action, after any Checks and with no
  agent Action. It pauses for a human decision through GitHub labels (3.5); the Action declares its `decisions`
  (`approved` and `rejected` by default, more allowed), and the Decision is the Visit's Outcome (ADR 0014).
- Ends: `end: ready-for-qa`, `end: needs-human`, `end: needs-replan`, each setting its state label; the set is fixed.
  Marking the PR ready is the `pr-ready` Action in a Vertex that requires a Check, so a flow in which a path reaches
  `end: ready-for-qa` without running `pr-ready` fails validation. At `end: needs-replan` the stop comment is posted on
  the ticket and the epic.
- Every end carries a Terminal Reason, `ready-for-qa` included: `decidedBy` (the Vertex, Visit, Action id and Recovery
  Number of the Action whose Outcome took the Edge, or `{ hold: <name> }` when the Execution stopped before any Action, such as
  `dirty-worktree`, or `{ human: <label> }` for a human's abandonment; a hold or abandonment that cuts a Visit off names
  it beside its key, with the Vertex, Visit, Action id and Recovery Number, the Action null when the cursor is at none
  (#341)), `outcome` and `rule` from that Action (null for a hold), and `text`, one sentence for a human
  saying why it succeeded or stopped. It is stored in the Execution Record beside the state, is the `terminalReason`
  of the ticket end event, and its text and Action Marker are posted on the ticket with the Terminal's label change,
  through the write-ahead log (a stop token's comment carries it rather than a second comment). It points to the
  deciding Action's event for the full Signals rather than copying them.
- Edges: `route: { <outcome>: <vertex | {end} | {to, max, exhausted}> }`; a Flow's default `routes`, `"*"` included,
  apply to every Vertex that does not route the Outcome itself. An Edge or Vertex may have `max` and `exhausted`,
  counting Edge traversals or Vertex Visits respectively. Every cycle contains an Edge or Vertex with `max`; the
  Ticket's Action Cap does not count as a cycle's Bound. Bounded Vertices' `exhausted` targets must not form a loop.
- Counting semantics, so tests are deterministic: an edge `max` counts traversals of that edge per ticket; a vertex
  `max` counts entries per ticket; recovery passes (`recover`) and Attempt retries count
  toward the ticket action cap but not toward edge or vertex counts; when an edge and a vertex exhaust on the same
  action the vertex `exhausted` wins; the ticket action cap exhausting goes to needs-human and wins over both; counts
  survive a restart because they live in the execution record and are checked before the action runs, so a restart at
  a boundary routes the same way. The `repeat` Check compares normalised findings with earlier reviews by the same
  Vertex within the same execution only: the whole list with each earlier list, or, by its `match`, each finding with
  every earlier one (#334). One worked example with nested retries, a cap boundary
  and a restart ships with the interpreter tests, since the validator never runs a flow.
- Per-ticket graphs are sequential. Parallelism is across tickets only.
- A Flow is one graph, its `ticket` section, under an `actionCap`; `gg run` runs it per ticket. A planning Flow is
  another Flow, run at epic level by `gg plan`; how it is selected and told apart is slice 7's design (3.8), and a
  Flow has no `plan` key until then (grey-goo-ri issue #298). The planner is never a ticket vertex.
- Entry cases: `gg run <epic>` runs every ready ticket of the epic under the epic's plan approval; `gg run <ticket>`
  runs one ticket under the repo's default flow or `--flow`. A ticket inside an epic inherits the epic's plan
  approval. Readiness requires every blocking issue closed, as today.
  Epic-level state, including a pending plan approval, lives in an epic record under the same records directory
  (3.5), and executions reference it by epic number.

Illustration only (shape, not syntax):

```
red(tests-fail) -> green(implement) -> reviewer(review)
green: failed -> senior-green(implement, max 1, exhausted end: needs-human) -> reviewer
reviewer: ok -> publish, changes -> {to: implementer-fix, max: 2, exhausted: senior-dev}, repeat -> senior-dev
implementer-fix = use implementer, procedure fix -> reviewer
senior-dev(fix, max 1, exhausted end: needs-human) -> reviewer
publish(no agent: test Check, pr-ready) -> end: ready-for-qa
```

Flows and Procedures are declared in either of two sources, the repository's `.agents/gg/gg.json` and the user's
`GG_HOME/gg.json` (default `~/.agents/gg/`), as `flows` and `procedures` maps (ADR 0022). Each source is read whole and
nothing merges: a Flow resolves its Procedures, Agents, Briefs, Personas and schemas only in its own source. A flow is
selected by `--flow <name>`, else `default`; an unqualified name is the repository's and `user:<name>` the user's, so no
Flow shadows another. A key left out is optional or required, never inherited, and `null` is never a value (the
validator reports it, `null-value`; grey-goo-ri issue #298); each Problem names the `gg.json` it is in. Every run
writes the fully resolved flow (after `use` expansion) to the run directory and hashes that file.

Validation before any ticket starts: unknown agents or harnesses; unreachable vertices; cycles without an Edge or Vertex
Bound; loops of exhausted Vertex targets; route keys that are not Outcomes the Procedure can produce; Outcomes with no
route on the Vertex or in the Flow's defaults; Check commands not declared; the Procedure and graph checks of ADR 0014
(rule tables, inputs on every path, a commit on every passing path, bounded cycles); approval decisions without a route;
resume across different vertices or harnesses; listed fields the harness declares unsupported; permission intents the
harness cannot enforce on every surface the agent uses; strict-schema lint for Codex agents; MCP servers whose
definition holds or forwards a token; retries on an agent whose harness options disable session persistence;
`end: ready-for-qa` reachable without `pr-ready`; a warning when reviewer and implementer share a model.

### 3.4 Procedures, outcomes and resolution

Procedures are data (ADR 0014), declared in either source (ADR 0022) and built only from gg's Actions (agent, check, commit,
push, pr-upsert, pr-ready, comment, await-approval) and Check kinds (`command`, `tests-fail`, `response`, `repeat`, `items-kept`,
`change-class`; `changes` is named but built after option 1). A
Procedure has at most one agent Action. It declares its Claim tokens, each `{ requires: [<check ids>] }` or
`{ stop: true }`; its Checks; `tests: frozen | named | write`; optionally `access: read-only`; `recover: { max, brief }`;
and its `passed`, `failed` and `stopped` rule tables with `otherwise`. Multi-step work is composed from Vertices, and
Sessions never cross Vertices. gg ships no Procedure; the example `gg init` writes does today's work:

- `tests-fail` (red): red brief, the `tests-fail` Check (expected fail, verified), commit tests. Within the
  Procedure's recovery budget, recovery resumes the red Session when a required Check fails recoverably: the named
  tests unexpectedly pass, the output does not mention the named tests, or no file under `testPaths` changed since
  the Visit's baseline. A Check may opt out with `recoverable: false`; a timeout, a runner that could not start or
  gave no exit code, and a named test reported only as TODO or SKIP are not recoverable.
- `implement` (green): a fresh Session with the full context (ticket, branch, commands, rules, committed test list,
  failing output, the last two through `inputs`), the `test` command Check, commit, push, draft PR. Recovery resumes
  the green Session when the test command fails.
- `fix`: fix brief with history and the review findings, the `test` Check, commit, push. `tests: named` lets it
  change the test files the findings name, each in its `testFile` (`""` names none, #498); the immutability
  baseline then moves to its commit, and the reviewer brief lists every test file changed since the first test commit.
- `review`: read-only call with the diff in the brief, worktree-unchanged assertion, PR comment, a `response` Check
  for review-pass and three `repeat` Checks over normalised findings (whitespace and line numbers stripped): `repeat`,
  the whole list again by file, severity and issue text; `class-repeat`, a blocker or major whose `class` an earlier
  blocker or major had, which goes to `senior-dev` once and then to a person; and `new-findings`, nothing an earlier
  review had not given, after which a `changes` review that passes review-pass goes on as `ok`, or back to `red` when
  it asks for a missing test (#334).
- `publish`: no agent; the `test` Check, PR body re-render, and `pr-ready` on the tree that Check passed.
- `plan`: interactive launch; exit is `gg publish`.

A source's `gg.json` declares Procedures under `procedures`, by name, each taking only these keys (`lib/validate/` holds the
lists):

| Procedure object | Keys | What each key takes |
|---|---|---|
| `procedures.<name>` | `actions`, `claimTokens`, `tests`, `access`, `scratch`, `recover`, `passed`, `failed`, `stopped`, `otherwise` | its Actions, in order; its Claim tokens by token, declared only with an agent Action (without one, the implicit token `ok` requires every Check); `frozen` (the default), `write` or `{ named: <reference path> }`; optional, `read-only`; optional, `true`, a scratch directory for each Visit (ADR 0039); optional, `{ max, brief }`, the recovery passes and their Brief; the rule tables, each a list of `{ when, outcome }` rows; optional, the Outcome when no row matches |
| `claimTokens.<token>` | `requires`, `stop`, `comment` | either `requires`, the ids of the Checks the token is held to, or `stop: true` with an optional `comment` template |

Order: the agent Action, when a Procedure has one, comes first and is its only one, so a recovery pass runs every
Check again after it; every Check comes before any effect Action (`commit`, `push`, `pr-upsert`, `pr-ready`,
`comment`, `await-approval`), so no effect runs before its pass is decided.

Reference paths read the Visit, wherever a Procedure or its templates name one (a rule table's `when`, `with`,
`testNames`, `list`, `tests: { named }`): `response.<field>` (the agent's Structured Response), `inputs.<name>`,
`<action id>.<output>` (the outputs below), `claim` (the token the agent claimed), `pass` (the pass number) and
`check.<id>` (`passed` or `failed`). A stop token's `comment` is the exception: it reads the response,
`inputs.<name>` and `<action id>.<output>`, and the stop's own `end`, `outcome`, `reason` and `marker`, but not
`claim`, `pass` or `check.<id>`. Two start elsewhere: an input's `from` starts at a Vertex
(`<vertex>.<action id>.<output>`, such as `reviewer.review.response.findings`, or `<vertex>.rescue`), and a `response`
Check's paths start inside the response (`findings`, not `response.findings`).

An output is written when its Action completes: `evidence` only when its Check passed, `response` only for a valid
Claim. `output` is written only when its Check failed (#782, ADR 0046): the command's output, or the Check's reason when
it printed nothing or ran no command. A `repeat` Check has neither, so it leaves none. A Vertex the failure routes to
reads it to diagnose the failure, never as proof, and through an input that is `optional` or `once`, since the Check may
not be the one that failed. A pass leaves none, but an input then still reads an earlier failed Visit's; `once` ends that
at the reading Vertex's next Visit.
`startCommit` (#785) is the commit an Agent's last call in the Visit started from, given beside its `response` and read
from the write-ahead log, not saved again: an `optional` input that reads the Vertex's own, named by `since`, has the
Brief's `{{diffSince}}` show what changed since the last Visit that answered. After a rewrite of the branch the diff
starts where the branch left that commit, and it is empty when git no longer holds the commit.
`cleanup` (decision L11) is written when its Action's call returns, and `<vertex>.rescue` (W3) when a failure routed to
another Vertex is rescued, which a worktree with nothing to rescue is not, so it cannot alone meet a required input.

Every Action declares `id` (its Action id) and `do` (its kind), and only its kind's keys; any other key fails
admission (`lib/procedures.ts` holds the lists):

| `do` | Keys | What each key takes | Outputs |
|---|---|---|---|
| `agent` | `brief`, `schema`, `since` | the Brief template; the Structured Response schema; optional, the reference path to the commit the Brief's `{{diffSince}}` starts from (#785) | `response`, `startCommit`, `cleanup` |
| `check` | `kind`, `recoverBrief`, `recoverable`, and the Check kind's keys below | the Check kind; optional, the recovery Brief section for a failure; optional, `false` opts out of recovery | by its Check kind, below |
| `commit` | `type` | the commit type, such as `test`, `feat` or `fix` | `files` |
| `push`, `pr-ready` | none | | none |
| `pr-upsert` | `body`, `with` | the PR body template; optional, a name for each reference path the body reads | none |
| `comment` | `target`, `body` | `pr` or `ticket`; the comment template | none |
| `await-approval` | `decisions`, `reply` | the Decision values it accepts, `approved` and `rejected` by default (3.3); optional, `{ ids, outcomes }`: the paths into `inputs` of the lists whose item ids `gg work approve` holds a reply to, for the Decisions in `outcomes` (#710) | `decision` |

A `push`, and a `pr-upsert` that finds no open PR, first counts the commits the branch has that origin's base lacks,
after fetching it; at zero it makes no effect and ends the Visit with the engine Outcome `nothing-to-publish`, so no
branch equal to its base is pushed and no PR is created for one (ADR 0034). Its Terminal Reason names
`gg work done <n> --close`, L12's end for a Ticket that needed no change.

| Check kind | Keys | What each key takes | Outputs |
|---|---|---|---|
| `command` | `command`, `reuse` | a Declared Command's name; optional, `tree` reuses a pass recorded for the same tree | `evidence`, `output`, `cleanup` |
| `tests-fail` | `command`, `testNames` | a Declared Command's name; the reference path to the test names the agent wrote | `evidence`, `output`, `cleanup` |
| `response` | `field`, `is`, `none`, `any`, `all`, `count`, `where`, `unnamedIn`, `<`, `<=`, `>`, `>=`, `=`, `allOf` | one condition: `{ field, is }`, `{ none \| any \| all: <list>, where }` or `{ count: <list>, where, <op>: <integer> }`, with `<op>` one of the comparison keys, where a list condition may also take `unnamedIn: { list, field }`, which leaves out each item whose `id` an item of the response's `list` names in its `field`, a list of ids (#802); or `allOf: [<condition>, ...]`, passing when every one holds | `output` |
| `repeat` | `list`, `fields`, `match`, `where` | the reference path to a list of objects; the item fields compared, which its Findings Hash covers; optional, when it fails (#334): `list` (the default), the Findings Hash equals an earlier Visit's, `any`, an item equals one an earlier Visit listed, or `all`, the list is not empty and every item does, `any` and `all` over a list of the Visit's own outputs only; optional, the field values of the items that count, here and in the earlier lists | `findingsHash` |
| `items-kept` | `lists`, `settled` | the lists of the response whose items are held, each an object naming the list, the fields that are an item's words and, optionally, a where for the items a later response must account for; the list of the response that settles an earlier item, each by its id with why (#722) | `output` |
| `change-class` | `since`, `classes`, `otherwise` | optional, the reference path to the commit the change is measured from; the classes, lightest first, each `{ name, paths }`, its paths globs as `testPaths` takes them; the name of the class a path that no class takes is in (#785) | `evidence`, `output` |

A failed Check that the claimed token requires starts a recovery pass, while the Procedure's `recover` has one left,
when its kind can recover from the failure and it does not set `recoverable: false`: a `command` Check from a non-zero
exit other than 127 (the command could not start), a `tests-fail` Check from the failures named above, a `response`
or an `items-kept` Check from any failure, and a `repeat` or a `change-class` Check from none. A Check whose command
changed the worktree fails and starts none, whatever its exit. A Check with no `recoverBrief` gets gg's own section,
which gives its reason and its output, each when it has one.

A `change-class` Check names the class of a change, for a rule table to match on as `<action id>.evidence.class` (#785).
The change is each path that differs in the worktree from the commit `since` reads, uncommitted and untracked files
included and ignored ones not. A path is in the heaviest class that takes it, and the change in the heaviest class of its
paths, so the order of `classes` is their weight; a change of no path is in the lightest. When `since` is left out or
reads nothing, the change is measured from where the branch left origin's base, fetched. A merge of the base after the
commit `since` reads counts what it brought, so it can only make the class heavier. When the branch's history no longer
holds that commit, the Check fails and starts no recovery pass: a lighter class could be wrong.

A response sent back keeps its marks (#813, ADR 0045): on a later pass of the Visit, whichever Check sent the response
back, a `none` condition with `unnamedIn` also fails for each item its `where` matched in a replaced response and no
longer matches, by `id`. So an item unmarked, left out or given a new id fails the Check, though a question names it.
Under `allOf` the ids are held for the Check, not for each condition: an id is kept while any such condition matches an
item that has it. So give items of two such lists different ids, or give each list its own Check.

How gg recognises a command that could not start, on each platform:

- POSIX: the shell exits with 127 for a command it cannot find.
- Windows: it does not. `cmd.exe` exits with 1 for a command it cannot find, as a failing test does, and gg adds
  nothing to the command line. So on Windows gg cannot tell a missing command from one that exits with 1: a `command`
  Check and a `tests-fail` Check may each start a recovery pass for one, the latter with a reason that the output does
  not name the test, not that the runner could not start.

On both platforms gg reads only the exit code the line returns, so it does not see a command missing inside a script the
line runs (such as `vitest` inside `npm test`). A line that returns 127, as a script that passes its shell's 127 on
does, starts no recovery pass. A line that returns any other non-zero code may start one, while `recover` has a pass
left.

An `await-approval` Action's `decision` is `{ outcome, actor, reply }`: the Decision's value, its actor's login, and the
reply its actor wrote in non-blank comments (3.5), or `null` when there is none.

A Check's `evidence` is `{ command, output }`, and a `tests-fail` Check's adds `foundByNameOnly`, true when the runner
printed no per-test statuses and the test was found by its name alone. A `change-class` Check's adds `class` and
`commit`, the commit it measured from, and its `output` is the changed paths, one a line. A `cleanup` is
`{ confirmed, survivors, reason, containment }`, each survivor `{ pid, created, commandLine, error }`, or `{ confirmed: true, survivors: [] }` for a Check
that ran no command (a reused pass, or `tests-fail` with no test changed). A `<vertex>.rescue` is
`{ ref, output, diffStat }`.

Validation prints each Vertex's effective Procedure, Checks, rule tables and Outcomes, so nothing a Procedure
verifies is hidden in code.

Three layers that never mix: the agent's claim (one dedicated structured-output field holding exactly one enum token, no
free-text marker fallback), the harness result (completed, failed with class, timed out, killed), and the orchestrator's
deterministic checks (the Procedure's Checks and gg's integrity assertions). Unconfirmed cleanup takes precedence over
every other row and suspends the Action's completion. Integrity assertions (3.6) run after every terminated attempt
whose cleanup is confirmed, whatever the harness result, against its original baseline, before any Check, retry,
rollback or routing; a violation takes the integrity row even when the attempt timed out or returned nothing, so a
prohibited change never survives into a retry. A later Run confirms a held Action's cleanup afresh under its recorded
containment and runs the assertions against the original baseline; a violation then holds the Ticket and keeps the work,
since a human may have made it. Otherwise the suspended Action completes from its recorded result and the Claim
validated before the hold, applying the harness, parse, hand-off and retry rows before any Check; a held Check's result
stands on an unchanged tree, and a changed tree the assertions permit re-runs the Visit's Checks. Checks other than
integrity run only on a completed attempt with a valid claim. One transition table of fixed rows, obeyed by every
harness and Procedure, derives the outcome; its last rows hand over to the Procedure's rule tables. It lives in exactly
one interpreter module that takes the harness result, the validated claim, the check results and the agent's retry
budgets and returns the outcome, its direction and the row that fired; harnesses and procedures never decide outcomes.
The rows are data-shaped in code so they are tested row by row, and `gg doctor` prints a vertex's effective table next
to its effective check list:

| Harness result | Claim | Checks | Transition |
|---|---|---|---|
| any | any | cleanup unconfirmed | stop: `cleanup-unconfirmed`; Pending cleanup hold (`gg:await:cleanup`), with no retry, rollback or routing until cleanup is confirmed |
| any | any | integrity violation | stop: discard the agent's changes, needs-human |
| failed, class transient or rate-limited | none | integrity only | retry the attempt within the class budget, honouring `retryAfterMs`; exhausted: `harness-transient` |
| failed, class auth, quota or budget | none | integrity only | unless an Agent's `fallback` catches it (3.1), stop the whole run: every active ticket to needs-human, class on the run end event; a Pending one (an Approval Request made, or a cleanup hold) is left Pending as it was |
| timed-out or killed | ignored, even if partial | integrity only | one retry as a fresh attempt, resuming the session where the harness allows; then `harness-timeout` |
| failed, class unknown | none | integrity only | needs-human, no retry |
| completed | invalid: field missing, malformed, or more than one token | integrity only | parse-failure retry resuming the session with a return-the-result nudge, default 1; exhausted: `harness-unparsed` |
| completed | valid, `handed-off`, which gg adds for an Agent with a `contextBudget` | integrity only | hand-off: retry as a fresh Session whose Brief carries the note, default 3 (ADR 0029); exhausted: `harness-handoff` |
| completed | valid, a stop token | all run and recorded | the `stopped` table, else the token, routed like any Outcome; passing checks never override this |
| completed | valid, a token with `requires` | a required Check fails | recovery within the Procedure's `recover`; then the `failed` table, else `otherwise`, else the engine Outcome `failed`, whose route applies, default `end: needs-human`; edge and vertex bounds apply to the traversal as usual |
| completed | valid, a token with `requires` | every required Check passed on the current tree | the `passed` table, else `otherwise`, else the token |
| gg throws: bug, I/O error, a remote failure that ends only its Ticket | any | any | unexpected fault: ticket to needs-human with the error on its end event, record marked, exit code 1, never retried automatically; its comment carries a next step after its Terminal Reason, a fix by the kind of fault and the commands that hand the Ticket back (#815); a fault that interrupts a Terminal posts its own comment, carrying the error and the interrupted Terminal's Terminal Reason, which its end event also carries as `interrupted` |

The Harness rows read one Failure Class table, and so do a remote Action's retries (the gh or git call of a comment,
PR, push or ready Action), so a class means one thing whichever source reports it:

| Failure Class | Reach | A Harness Attempt | A remote Action |
|---|---|---|---|
| transient, rate-limited | retry | retried within the class budget | retried within the Action's remote budget, after GitHub's own wait |
| auth, quota, budget | run | stop the whole run, unless an Agent's `fallback` catches it | stop the whole run: its Execution ends at needs-human with a run-stop Terminal Reason naming the Action, every other at its next check |
| permission, rejected, invalid, unknown | ticket | needs-human, no retry | a fault of its own Ticket, no retry |

A remote 401 and git's own credential failure are auth; a 403 that is not a rate limit is permission (a token scope or
branch protection). A Harness reports only auth, quota, budget, rate-limited, transient and unknown.

The diff in a Brief and the line counts on `ticket_end` compare the Ticket's branch with the base branch as origin has
it then: gg fetches it first, and never compares with the local branch or the last fetched copy (#612). A transient or
rate-limited failure of that fetch is retried twice, after a remote Action's waits, and the Ticket's labels are read
again before each retry, so a needs-human label a person set meanwhile wins; after that, or at once for any other class,
it is a fault of its own Ticket.

An Agent's `fallback` (3.1, ADR 0037) catches a Harness Attempt's failure when, in the walk after it, an entry's `when`
holds and the walk ends at an Agent other than the one that failed: the next Attempt goes to that Agent in place of its
row in the Transition Table and the Harness column above, whether that row retries, stops the Run, ends at needs-human
or gives a routed `harness-*` Outcome. Otherwise the row decides as above. The cleanup-unconfirmed and
integrity rows are never caught, and neither is a remote Action's failure.

Outcomes are the Procedure's own (its tokens, its tables' Outcomes and `otherwise`) plus gg's engine Outcomes
`failed`, `harness-transient`, `harness-timeout`, `harness-unparsed`, `harness-handoff` and `nothing-to-publish`, each
routable and defaulting to `end: needs-human`. In the example, `blocked` is the one stop token, with a `reason`;
`misscoped` is the `stopped` table's Outcome for `reason: misscoped`, which the Flow's defaults route to
`end: needs-replan`, and the Flow's routes name `nothing-to-publish`'s `end: needs-human`. Thrown errors go to
needs-human with the error on the ticket end event. A stop is honoured after every agent Attempt, recovery included;
today's ff misses those, so this is a correction, not a port.

Admission outcomes are Terminals too: gg creates the record first when none exists, saves the decision and its Terminal
Reason before the first effect, and an Execution has landed only once its ticket end event exists, logged after its
latest `gg work resume` when it has one (#642). A decided hold or
abandonment whose comment or label fails is not a fault: the run exits 1 with that intent open, and the next run
finishes those reporting actions, and only those, before it admits any work. A landed hold decided when no record
existed before it restarts as a new Execution once a human removes needs-human; a hold on a record that already
existed waits for a person's `gg work resume`, `done` or `abandon`.

| Admission outcome | Lifecycle events | Exit |
|---|---|---|
| Preflight or Flow rejection | none | 1, or 2 for an unset Harness |
| Skip: not ready, locked, stuck, finished | run start and end only | 0, or 2 under needs-human |
| Admitted | ticket start before the first label write, then the Execution's own | by outcome |
| Hold: unknown dirty state, merge conflict, wrong branch | ticket start, comment and label actions, ticket end with the Terminal Reason | 2 |
| Fault: an admission step throws | ticket start, best-effort comment and label actions, ticket end with the error | 1 |
| Human needs-human label on a readable record | ticket start, a removal action when in-progress is there or gg had set another end's label, ticket end `abandoned` | 2 |
| Hold or abandonment whose comment or label fails | ticket start and the actions that completed, no ticket end | 1; the next run finishes it |

Resolution. Fixed, not configurable: an Outcome from the `passed` table needs a completed harness result, a valid
claim and every Check the claimed token requires passing on the current tree; an integrity violation always stops;
publishing runs only on the tree its Vertex's required Checks passed. Which Outcome a Visit takes among the
legitimate ones is the Procedure's rule tables, first match, analysed at admission for unreachable rows and overlaps
over the inputs of every Claim token that reaches each table (ADR 0014). Configurable per agent through `resolutionPolicy`, with a shipped default: per-class retry budgets. Every
signal received and the rule that decided (`{ table, row }`) are recorded on the action event. A Visit's own Outcome,
from its `passed` table, `otherwise` or its Claim token, or from the Action that stopped it, is recorded with the rule
that decided it and the Edge it took on the Visit's `visit_end` lifecycle event (3.7).

### 3.5 Execution record, approvals and work management

One persisted record per work item (ticket), with each abandoned record kept beside it (#818, ADR 0047), plus
one per epic for plan approval and epic-level pending state,
each a schema-versioned JSON document stored as one row of the state database `<git common dir>/gg/gg.db`
(`node:sqlite`, ADR 0009), readable with any SQLite client and with `gg work show` (slice 6). Contents: the repository's GitHub `owner/name`, the
flow name with its source (`default` from the repository, `user:strict` from the user's directory, ADR 0022) and config
hash, run id, graph position, visit counts per vertex and traversal
counts per edge, session lineage per agent Action (session id, harness, persona hash, last cumulative usage), the outputs
later briefs need (each Vertex's Action outputs and the inputs snapshot of each Visit, ADR 0014; history), worktree
and branch identity, base revision, PR number, pending approval state, and the write-ahead log below. A Run reads the
repository's `owner/name` once, with `gh repo view --json nameWithOwner`, after its preflight checks pass and before
any other GitHub read, and a failed read fails preflight naming the checkout. `gg doctor` reads it too, even beside
configuration errors, and gives a failed read as the same error (#372). A new ticket worktree goes at
`worktreeRoot/<owner>/<name>/ticket-<n>`; a resumed Execution keeps the repository and worktree its record holds.
`gg run`, `gg doctor` and `gg init` act on the repository holding the current directory, or the one `--repo <path>`
names.

An execution belongs to a ticket; an epic has an epic record but no execution. A run is one `gg run` invocation:
one run may admit several tickets' executions, and a later run resumes them. An action's identity is `(execution,
vertex, visit, action, recovery)`: the Action id is unique within its Procedure, and the Recovery Number counts the
recovery passes run in the Visit, 0 before the first (ADR 0014); an attempt adds `(run, attempt)`. The action marker
names an attempt, since the attempt is what produced the effect. The Visit of a Terminal's reporting Actions counts the
Execution's stops: 1, and one more for each `gg work resume` before it, so each stop posts its own comment and sets its
own label, with its own retries. `gg work done`'s Actions are numbered the same way, so a rerun with no resume between
finishes the report it left (#642). One `implement` visit, in order: green call
(green, 0), test Check (test, 0), commit, push, PR upsert; after a recovery pass the green call is (green, 1) and the
Checks that run again carry 1 too. An attempt number rises only when the same action is tried again, for instance a
parse-failure retry of the red call is attempt 2 of (red, 0). The action cap counts attempts. Every action with a side effect is recorded in three steps: intent before the effect, including the intended payload (commit message,
expected parent and the intended tree hash from `git write-tree`; PR title and body hash; comment body hash; label
name); the effect's own evidence; completion after. The marker travels with the effect: in the commit trailer next
to the vertex and harness, in a hidden marker line in PR bodies and comments, and as the `await` label event for
approvals. Resume reads the log: an intent without completion is reconciled by looking for the marker, never for
mere existence. A commit is complete only when its trailer carries the marker and its parent and tree match the
intent; a marker with a different tree, for instance a commit amended by a human between crash and resume, holds
the ticket for a human. A PR that exists but whose body lacks the marker or hash gets the intended update reapplied,
which is idempotent; a comment without the marker is posted; a label present is accepted. The golden trace tests
kill the process before the effect, between effect and completion, and after completion, for a commit, a PR upsert
and a comment, assert no duplicate and no stale payload, and include the amended-commit fixture.

Reconciliation with GitHub at resume: labels decide whether a executions, the record decides where it continues.
State label says needs-human and record says mid-action: label wins, record marked abandoned. State label in-progress
with no record: stuck, reset path. Configuration is pinned per vertex visit: the record stores the resolved
configuration snapshot a vertex entered with, persona contents included as bytes, not as a path; the current vertex
finishes on that snapshot even if the config hash or a persona file has changed, every call in the visit is supplied
from the snapshot, and a later Run's configuration takes effect at the next Vertex entry, logged as a change.
Reconciliation instead holds a resumed Visit in progress, running and discarding nothing, when its snapshotted
Procedure's hash differs from the current definition, including when that Procedure is missing, or when its Agent's
Harness's current Launch Profile or Confinement differs from the entry its Pinned Configuration recorded. A test edits
a persona between a green call and its recovery pass and asserts the recovery ran the old bytes. If the current
vertex no longer exists in the new flow, the ticket is held for a human. Transcript missing for a session the record
wants to resume: that Action starts fresh with the full brief. Corrupt record: held for a human, never auto-discarded.

Dirty state. Unknown uncommitted changes at ticket start are held: the ticket goes to needs-human with the diff stat
posted, and nothing is deleted. Rollback by gg is limited to changes the record proves this run's agent made (an
Integrity Violation, or a failure routed to another Vertex, rescued to a Rescue Ref first, ADR 0014) and to an Interrupted Attempt, whose leftovers are first saved
to a Rescue Ref and which is then retried once from its saved baseline (ADR 0011); the call gg's own exit cut off gets its own agent Action Event, with null Usage (ADR 0036). git does not keep ignored files, so each agent Attempt snapshots the
untracked files, ignored ones included, under the Protected Files and the test paths, and a rollback restores them;
ignored files outside those paths are neither detected nor rolled back, as in snapshot-based agent checkpoints (only a
disposable copy per Attempt would cover them). Two commands are the only destructive paths, each run by
a person with the ticket named: `gg work reset`, which refuses when a published PR exists, and `gg work done` on a
`ready-for-qa` Ticket whose PR is merged. The second removes the worktree, the local branch and the Rescue Refs the
record names, or refuses and changes nothing while the worktree holds uncommitted changes or the branch a commit the PR
lacks (#825). Cleanup never deletes a worktree that is dirty or has unpushed commits.

Locks and timeouts. A per-ticket lock, an epic lock for epic-record writes and approval reconciliation, and a
repo-level lock around every orchestrator git write, so two gg processes on one repo serialise correctly. Each lock
is a `node:sqlite` `BEGIN EXCLUSIVE` transaction held open on `<git common dir>/gg/locks/<name>.db`; the OS releases
it when the holder dies, so there is no stale takeover (ADR 0008). The
in-process mutex alone is not enough and the document says so. Retry on index lock with backoff. Stall timeout when
the output stream and transcript stop growing (default 15 min) and a wall clock per agent action (default
120 min), per agent overridable; expiry kills the process tree through the job object and records a typed timeout
outcome. GitHub writes are idempotent by action identity: PR found by head branch before create, one marked comment
updated in place, label adds that tolerate presence.

Comment length (#774). One rule covers every comment gg writes, on a ticket or a PR: the comment is saved whole in its
intent and cut once, as it is posted, so `gg run` prints a request whole. Each text that gg or a template puts in a code
fence of its own, such as an error, a hand-off note, a quoted reply, a list of files or a value, shows at most 3,000
characters: whole up to that, else its first and its last whole lines, about half each. gg tells its own fences from an
Agent's by an invisible character, U+2063, which it writes at the end of a fence's first line in the saved comment. It
takes that character out of every text it puts in a comment or a PR body, and out of a comment it posts, keeps in a file
or prints, so a fence an Agent writes, whatever its shape, counts only toward the whole comment.
The whole comment, its Action Marker counted, is at most 262,144 bytes of UTF-8. Past that it is shown as its
source, in one code fence with the Action Marker after it, so nothing in it can hide its end: its first 20,000 and its
last 60,000 characters, the end holding the next step. A last line longer than those 60,000 loses its start. Where text
is left out, one line says how many lines and characters are missing and names the file, one for the comment, that keeps
the comment whole: `<git common dir>/gg/runs/<run>/comment-<hash>.txt` on the machine gg ran on. For a long list of
files this replaces its first files and a count (#670). The reply a human posts with `gg work approve --reply-file` is
never cut, and a PR body is not counted. The limit is GitHub's own, met by a run on a sandbox issue on 2026-12-24: it
accepted 262,144 bytes, both as 262,144 one-byte and as 65,536 four-byte characters, and refused 262,145 one-byte
characters with HTTP 422, "Body is too long (maximum is 65536 characters)", a number that is not the limit the run met.
The run does not show whether GitHub counts bytes or characters; counting bytes is safe either way. A comment GitHub
still refuses fails as any refused gh write does.

Remote retry cooldown. The Actions of one `gg run` share the latest retry deadline, and each Action's retry, with its
deadline, is saved before it waits, so a resumed Execution waits out what is left of it. Separate Runs, and so two gg
processes, do not share a cooldown, by decision: GitHub counts its quotas per credential and resource across every
repository, so a deadline kept in one repository's State Database would hold back writes the quota still allows and miss
the same account's writes from any other repository. Each Run reads GitHub's own wait instead: Retry-After, the reset
time of an exhausted quota, or a read of `gh api rate_limit` when the failure gave neither (#85).

Labels are namespaced; the prefix is the repository's required `labelPrefix`, which `gg init` writes as `gg`:

| Family | Pattern | Written by | Examples |
|---|---|---|---|
| Lifecycle state | `gg:state:<name>` | gg only | `gg:state:in-progress`, `gg:state:needs-human`, `gg:state:ready-for-qa`, `gg:state:needs-replan`, `gg:state:done` (set by `gg work done`) |
| Approval request | `gg:await:<vertex>` | gg only | `gg:await:plan`, `gg:await:qa-approval` |
| Human decision | `gg:decide:<vertex>:<outcome>` | humans only | `gg:decide:plan:approved`, `gg:decide:qa-approval:needs-changes` |

`gg run` ensures gg's State Labels, the cleanup Await Label and the Await and Decide Labels of every Flow it can run
immediately before its first label addition, retrying setup after a failure; a user's Flow that names a command this
repository does not declare cannot run here, so its labels are left out. `gg init` creates no GitHub labels; `gg doctor`
warns about missing approval Await and Decide Labels. A human touching a state or await label is an external
intervention and reconciles as above. gg never reads or writes ff's unprefixed labels; ff and gg are never run on the
same repository at the same time, and ff goes unused once gg is accepted.

Approval flow, the only one. When a run reaches an approval vertex, or `gg publish` finishes a plan:

1. gg creates a pending instance with a unique id: for a ticket (execution, vertex, visit, nonce); for an epic
   (epic, plan, publish ordinal, nonce), since an epic has no execution. It computes a digest of what is being
   approved: for a ticket, branch HEAD, the ticket body revision and the full config hash; for a plan, the plan
   document, the ticket set with their bodies, and the full config hash.
2. gg retires any earlier request on the item: it removes the vertex's `await` label and every `decide` label for
   that vertex, so no stale decision can follow a new request. It writes the pending instance to the record, applies
   the `await` label, which creates a fresh labeled event, posts one comment naming the instance id, the digest and
   the decide labels, and ends the run for that item.
3. A human applies a `decide` label in the GitHub UI, the mobile app, or with `gg work approve <ticket> [outcome]`,
   which applies the same label through gh. gg never applies a `decide` label; it only removes them to retire or
   consume, or when a person takes their answer back. `gg work withdraw <ticket>` does that until gg has persisted the
   consumption: under the ticket lock it removes the vertex's `await` label and its `decide` labels, so the next
   `gg run <ticket>` asks again and the withdrawn answer's comments come before the new request. `gg work approve
   --replace` checks the new answer, withdraws the old one, has `gg run` ask again and answers the new request, unless
   its digest differs from the one the person answered (#712).
4. On the next run gg reads the issue's event timeline, which has no edit or delete API: it takes the `await`
   labeled event matching the pending instance as the request time, looks for `decide` labeled events after it that
   no later unlabeled event undid, checks each actor's repository permission is write or higher (or the actor is in
   the optional `approvers` list), recomputes the digest and compares it with the record. Exactly one authorised
   decision and a matching digest: consume it. Consumption is a write-ahead action like any other: gg first persists
   the pending instance id, the decision event id, actor and time, the outcome, the next graph position and the reply
   to the record, then removes the decide label, then marks completion. The reply is the actor's non-blank comments on the
   ticket after the request's comment, oldest first and separated by a blank line, or `null` when there are none.
   gg comments under the owner's login, so it leaves out the comments its own record says it posted, by their ids,
   whatever a human comment quotes; gg reads the comments once, before that record write. A crash after the record write but before
   or after the removal resumes by completing the recorded consumption, never by re-reading the timeline or the
   comments, so the unlabeled event gg itself created cannot invalidate the decision. An approver answers questions
   in comments, not by editing the body, which the digest covers. More than one surviving authorised decision: hold, retire
   both, re-request. Digest differs: stale, retire, re-request with the new digest. Record or pending instance
   missing: cannot verify, retire, re-request. Epic-level approvals reconcile under an epic lock file; once verified,
   the epic record stores the approved digest and event id, and every execution under that epic reads the epic
   record rather than the timeline. The stored approval is a cache, not an authority: before admitting any ticket,
   gg recomputes every approval input (plan document, ticket set, each ticket body revision, full config hash) under
   the epic lock and compares it with the approved digest; a mismatch, whether from `gg publish`, a replan, a ticket
   body edited directly on GitHub or a config change, retires the approval and re-requests. Tests cover a direct
   body edit and a config change after approval. The golden trace covers record loss, a repeated
   visit to the same vertex, crashes around consumption, and two ticket processes entering under one epic approval.

Human recovery, `gg work`: list across every repo in the user-dir registry, resume (with `--at <vertex>` to hand a
`needs-human` Ticket back to gg), done (a person finished it, or merged its PR: the human end `done`, decision L12), abandon
(keep the worktree, set the position aside), restore (bring an abandoned position back, #818), reset (as above), approve,
withdraw (take an answer back). `gg work abandon <n>` marks the Ticket's Execution Record abandoned, readable or not, and
keeps it under its Execution id with its Events, worktree and branch (ADR 0047). It first removes every State Label the Ticket carries, since readiness refuses any, and every Await Label, since
the Approval Request it stands for is set aside with the record, and every Decide Label, since with no Approval Request
behind it one would show a Decision where none stands, so the next
`gg run <n> --flow <name>` starts a new Execution on that branch; it refuses while the ticket lock is held. `gg work
restore <n> [<Execution id>]` makes that abandoned record, or the last abandoned, current again, at its exact position. A newer Execution's record is abandoned in
its place, once those same labels are off the Ticket, so a second restore swaps the two back. `gg work
resume <n>` clears the record's Approval Request, so it removes the same State, Await and Decide Labels first. Doctor validates records and reports disagreement with GitHub,
and lists as an error every record a Run would resume whose Flow is no longer declared (a Run keeps such a record,
logs an error naming both remedies, declaring the Flow again or `gg work abandon`, and exits 2). Single machine; the
user's directory, `GG_HOME` (default `~/.agents/gg/`), holds the user's Flows and machine settings and a registry of
repo paths appended on each run; repo config is `.agents/gg/`; state is under the repo's git common dir. gg never reads ff's config or state; ff's open
branches and PRs finish under ff; cutover (section 6) archives ff after a real-harness acceptance run.

### 3.6 Checks and evidence

- Red check: accepted only when the runner exited non-zero on its own (not timeout, not 127) and the output names at
  least one test the agent reported. Where the runner's output distinguishes per-test status (node:test TAP, pytest,
  jest), the named test must be reported failing, not merely present. Otherwise the substring rule is a heuristic and
  the document says so; the counterexample "named test passed, unrelated old test failed" is a fixture that must be
  rejected on runners with per-test status. In the example, one recovery pass resumes the red Session, then every Check runs again.
  Red evidence is captured once after the test commit and reused in every PR body.
- Quality gates are `command` Checks a Procedure declares, naming Declared Commands (ADR 0014). Pass or fail by exit
  code in v1; thresholds come from the tool's own flags. Output captured, fed back in the recovery brief, recorded
  with the Check signal. Results reach the reviewer's brief through `inputs`.
- Test Immutability: test paths are the repository's required `testPaths` (ADR 0014; `gg init` writes today's globs) and
  include additions, renames and shared fixtures. It runs after every agent Attempt once its cleanup is confirmed, as an
  integrity assertion. Its baseline is the last commit gg made in the Execution, or the Execution's base before any;
  every gg commit either passed it or came from a Procedure allowed to change tests (`tests: named` or `write`). A
  violation is an integrity stop, not a retry.
- Git ownership, after every agent Attempt once its cleanup is confirmed: HEAD and index of the agent's worktree
  unchanged by the agent; no change to protected files; for read-only actions the tree unchanged as well, untracked
  files included. Other worktrees are checked only over intervals in which they are proven idle: every worktree carries
  in the record a busy flag and an activity generation. The flag is set before any process gg launches in that worktree
  starts (agent actions, gate and declared commands, git operations) and cleared only after that process and its
  descendants have terminated, with the generation bumped at every transition. A snapshot is three fingerprints: HEAD,
  the index (`git write-tree` of the index) and the working tree including untracked files. At action start gg reads
  generation, takes the snapshot and the busy flag, and reads generation again, keeping the snapshot only if both reads
  match and the flag was idle. Once the action's cleanup is confirmed it repeats the read, and asserts unchanged only a
  worktree that was idle at both snapshots with the same generation at both. Activity that encloses the action (busy at
  start) and activity enclosed by it (generation moved) are both skipped, not misattributed; tests cover both shapes, a
  concurrent format quality gate in the other worktree, and an index-only mutation in an idle one. A violation stops the
  ticket and discards the agent's changes, except one found when a later Run completes a cleanup hold, which keeps them.
  These assertions observe the checked surfaces only: worktree HEAD, index, tree and protected files. Writes elsewhere
  on the machine and network effects of commands are not observed, which is the stated weakness of the trusted-command
  mode in 3.2.
- Protected files: agent diffs touching gg's own paths, `.agents/`, `.github/workflows/` or `.github/actions/` (the
  last two added by decision L3), or any path a shipped Harness declares in its `protectedPaths` (3.2) are rejected.
  The union covers every shipped Harness, not only those the Agents use: an agent on one Harness must not change the
  configuration a later Vertex on another would load. Under the Claude launch
  profile, settings, hooks, `.mcp.json`, CLAUDE.md and memory are not consumed; `.claude/skills`, `.claude/commands` and
  `.claude/agents` are potentially discoverable, as 3.2 states. Codex trust level is set explicitly so project config is
  not consumed.
- Agents get read-only git (diff, log, status, show) and no movement commands (checkout, switch, worktree, stash,
  reset, add, commit, push, remote, gh). Confinement: Codex sandbox; Claude file tools confined to the working
  directory with prompts off, `--restricted` on read-only actions; the idle-worktree assertion for shell writes.
  Agents are never told the worktree root.
- Declared commands are passed in the brief, not assumed read from AGENTS.md.

### 3.7 Tracing, metrics and export

Events come in two kinds. Action events record one attempt and belong to their execution. Lifecycle events record a
run, an execution or a visit starting or ending (run start and end, ticket start and end, visit end), or a resumed
execution's config hash changing at a vertex entry (`config_change`, with both hashes), and belong to the run or the
execution they describe; stats reads both, and an execution's trace is its action events plus its own lifecycle
events. Action events, schema 2, appended as rows of the state database carry: flow name, config hash,
launch profile, ticket, run, vertex, visit, procedure, action, recovery, attempt, duration, outcome, direction, signals
received, the resolution rule applied, and the failure class and error, null unless the action failed. Agent actions
add: harness and CLI version, model and effective effort, persona hash, resolved tools with hint fields marked, init
metadata (plugins, MCP servers), session id and lineage, transcript path, usage cumulative and delta, cost delta, peak
context, turns, tool calls, compactions, exit code, signal, final event subtype, permission denials, commands run
(diagnostic). Deterministic actions record events too: a remote action that fails for good records its event where it
fails, with its failure class, error, and the outcome and rule of what it leads to (a run stop or a fault). An
execution's run stop is the first of its action events whose failure class stops the run.

Token rules, the same for both harnesses: `inputTokens` is uncached input tokens only; `cacheReadTokens` is cache
reads; `cacheWriteTokens` is cache creation; `outputTokens` is output tokens from the result; `reasoningTokens` where
the harness reports it, else absent. `peakContextTokens` is the maximum over the session's requests of `inputTokens +
cacheReadTokens + cacheWriteTokens` for that request. Cost is the delta of the harness's cumulative figure per session, or computed from `apiPrices` where the
harness reports none, or null, and carries its basis (`reported`, `priced` or null); an Attempt also records the
subscription quota and credit snapshots its harness saw, or null (decision J13; reports in grey-goo-ri issue #135).
Codex reports no cost, so its cost is null with no basis; `apiPrices` and the priced basis come with the quota windows
in #135 (F11, #482 decision 3). Fixtures cover a resumed Claude session and a resumed Codex thread.

Stats: every action event carries the vertex id, visit, action id and recovery; lifecycle events carry only the run or execution they describe; aggregation defaults to procedure and action, with vertex,
harness and model as further dimensions, so two reviewers on the same procedure stay distinguishable and renaming
a vertex does not hide escalations. `rounds`, `red_failed` and `blocked` remain derivable. A visit whose outcome
takes its edge records `visit_end` in the same transaction as the next cursor: its outcome and rule, where the route
went (`next`), the bounded edge's key and new count (null for an unbounded route or a spent bound), and the bounds it
passed spent (`spent`, each `{ edge }` or `{ vertex }`). Stats derives from it the traversals per bounded edge by the
outcome that took it (`rounds` by outcome), each spent bound and where it routed, and, with the agent action events,
the cost per vertex. The commit trailer text
`Gg-Vertex:` (feature-flow's `Feature-Flow-Stage:` under a gg name, grey-goo-ri issue #198) carries vertex and harness.

Config hash = resolved flow + persona hashes + harness settings + launch profile + declared commands. It covers the
pinned configuration only; the repository content digest (3.2) is live and recorded per attempt, outside the hash.
Written with the resolved flow to the run directory, and the pinned configuration it fingerprints is stored by hash in
the state database the first time a run uses it, so any two hashes in a trace or a record can be diffed (`gg config
diff`, slice 6). Secrets never enter it (3.1).

Retention: nothing in the state database is purged automatically. `gg work archive --before <date>` (slice 6) exports
the events of executions that ended before the date as JSON lines under `<git common dir>/gg/archive/`, deletes those
rows, their run directories and pinned configurations nothing references any more, then checkpoints and vacuums. An
execution record is deleted by `gg work reset`, an unreadable abandoned one also when a Ticket's later unreadable one replaces it (#818),
and outlives its merged worktree (#825); an epic record when the epic is
closed and its ticket records are gone. `gg doctor` reports the database size and the oldest event, with no threshold.

Export: Agent Trajectory Interchange Format (ATIF, Harbor), pinned to the schema version Harbor's validator accepts
at implementation time and recorded in the file. One parent trajectory per execution whose ATIF steps are the
actions, deterministic actions with `llm_call_count: 0`, graph identity and init metadata in `extra`. Each agent action
contributes a subagent trajectory built from the transcript segment that action added (messages after the previous
action of the same session), with a unique `trajectory_id`, so a resumed session is never exported twice; per-action
`metrics` and root `final_metrics` come from the normalised usage. The transcript holds the per-message usage,
model and tool calls this needs; it does not hold init metadata, which is why that comes from the run output.
`gg trace <epic> [ticket]` prints the timeline from the export. Rendering in Harbor's viewer or Phoenix is a
separate acceptance step with its own import check; Phoenix truncates very long single sessions, which short
sessions avoid.

### 3.8 Planning and replanning

The planner is an agent with `mode: interactive`, run at epic level by `gg plan`, with the context-budget stop hook and
background sessions ported. In the example Flow, `misscoped` from any ticket vertex lands in `end: needs-replan` through the Flow's defaults; `gg plan --replan <epic>`
resumes planning with the collected diagnoses. A planning Flow is a Flow run at epic level; how `gg plan` selects it
and what tells it apart from a ticket Flow is this slice's design, with no `plan` key on a Flow before it (grey-goo-ri
issue #298). Publish keeps its planning-session guard for planning Flows, and publish resolves ticket dependencies into
blocking issues as today.

### 3.9 Config and migration

Two sources, the repository's `.agents/gg/` and the user's `GG_HOME` (default `~/.agents/gg/`), each read whole;
nothing merges (ADR 0022). Each `gg.json` declares `flows`, `procedures` and `agents`, and each file it names (a
Persona, Brief, template or schema) resolves beside it. gg ships no defaults (ADR 0014): `gg init` writes an example
into the repository, whose agents have empty `skills`, `mcp` and `plugins`, no hooks and no injection, and each name a
harness, and creates the user's `gg.json` with the machine settings when there is none; `gg init --harness <name>`
writes the harness, model and effort `examples/<name>.json` holds into the example's Agents. The owner's user config
adds ponytail or anything else. The repository contract is the repository's alone, whichever Flow runs: Declared
Commands (`commands`; preflight checks each name and command line, ADR 0013), `testPaths` (required, ADR 0014),
`approvers` (an optional list of GitHub logins whose Decision counts below write permission, 3.5, pinned in the Config
Hash, #119), `approverComments` (optional, `true` or `false`: whether every Approver's comments on a Ticket reach its
Agents, or only those by the login gg runs under, #809), `labelPrefix` (required, with no `:` or whitespace) and
`baseBranch` (required). A Flow reaches commands only by name: a repository Flow that names one the repository does
not declare is an error, and a user Flow that does is a warning in `gg doctor` and an error in preflight when
selected. The user's `gg.json` holds the machine settings
`maxParallel` (a positive integer) and `worktreeRoot`, both required. Each `gg.json` takes only its own keys: any other
is an `unknown-key` Problem naming the file, as is a contract key in the user's or a machine setting in the
repository's, and a missing or malformed setting is a Problem too; `gg doctor` and preflight list them alike. The four
stage keys, `stageTools`, `toolkit`, `escalationEnabled`, `maxReviewRounds` and `contextBudget.<stage>` do not exist in
gg; a `gg.json` using one gets that Problem naming the replacement (`agents`, `plugins`, `flows`). Keys that carry
over by name when they land: `planApproval`, `stuckAfterHours`, `allowNetwork` and `style` in the repository, and
`apiPrices` and `contextBudget.byModel` in the user's `gg.json`. A `gg.json` that is not JSON, or has a duplicate key,
is a load error. An eval variant is a named Flow in either source, picked with `--flow` (#122). The Config Hash
fingerprints a Flow's content, not its source: the Pinned Configuration takes only the files the selected Flow uses.
Without a Flow in either source, preflight and `gg doctor` fail naming `gg init` (P1a). `gg init` also creates the
State Database, and nothing else does (ADR 0023): preflight and `gg doctor` fail without one (`state-database-missing`),
naming `gg init`, and `gg init` keeps an existing one, or fails, leaving it untouched, on one no command can open.

## 4. Behaviours to port, and deliberate changes

From feature-flow at 89e1d67; see `C:\dev\ff-review-work\design-vetting-code.md` section 1 for line references.

Ported as they are:

- Red check acceptance rules, single still-green retry (now one recovery pass), red evidence captured once, failed red
  records the reason into history, "No tests were written" as a distinct failure. A failed red now leaves its work in
  place at an end, or rescues it to a Rescue Ref when routed to another Vertex (ADR 0014).
- Resume rules: recovery resumes its Visit's agent Session, and a new Visit never resumes (ADR 0014); history goes
  to the red, fix and review briefs (the review's since #120, decision L4).
- Review is read-only with the before and after HEAD and dirty comparison; order after review: event, PR comment, PR
  body re-render with provenance, then ready and labels.
- Draft PR upserted after every green commit and push; escalation diagnosis comment when non-empty; provenance table
  with persona hash; commit trailer parsed by outcome refresh.
- Labels never throw: logged, event, exit code 1; exit 2 on any needs-human. In-progress added only after the
  worktree exists.
- Stuck detection: label age past `stuckAfterHours` is the trigger to inspect; a ticket is stuck when its in-progress
  state label stands and no recoverable execution record is behind it; a dead holder's lock is already free (3.5), so a
  recoverable record with no live holder is resumed, not stuck. Reset
  refuses when a published PR exists and closes every draft; cleanup keeps dirty or unpushed worktrees.
- Worktree add serialised, ownership validated, branch reused on title change; push without `-u`.
- Ticket dependency ordering at publish (unknown and cyclic dependencies rejected, blockers resolved to issue
  numbers) and blocker readiness at run, standalone tickets included.
- Codex: sandbox and `-C` before resume, sandbox re-check from the rollout, thread id fallback, usage delta, no MXC
  fallback (an mxc error is a typed failure, ADR 0031), node_repl lock warning, persona on first prompt only, strict
  schemas, allowlists as inline tables, listing failures throw, cost null with no basis, since Codex reports none
  (`apiPrices` and the priced basis go to #135 with the quota windows, F11; #482 decision 3).
- Claude: all plugins off then the agent's back by directory, allow and deny lists with prefixed twins, missing plugin
  fails before spawn. (ff's throw on `is_error` or missing structured output is superseded; see the deliberate
  changes below.)
- Preflight resolves tools for every active vertex before any gh call or worktree, all failures in one error; plan
  approval admission check; pool with `maxParallel`; per-epic log and usage file; run start and end events.
- Process containment: job object through `node:ffi` (`lib/containment.ts`) for shell runs, timeout kills orphans,
  fallback chain and survivor reporting; green check timeout 30 minutes.
- Planning: interactive launch with session id and stop-hook budget warning, background sessions, plan marker,
  `--finish`, transcript metrics.

Deliberate changes, each with its own regression case:

- Fresh green session with the full brief (ff resumes red).
- Review `ok` requires the `review-pass` Check: `definitionOfDoneMet`, `redGreenEvidenceOk` and no blocker or major findings (ff
  advances on the verdict alone).
- Test immutability over `testPaths` after every agent Attempt once its cleanup is confirmed, the baseline moving only
  through a Procedure allowed to change tests.
- A stop token honoured after recovery Attempts too.
- Red check requires per-test failure where the runner reports it.
- Approvals bound to a digest and read from label events, not from a label's presence.
- Unknown dirty state held, never discarded.
- Input token accounting split into uncached, cached and cache-write.
- Sessions start empty; ponytail and skills hints come from config.
- Harness failures are typed results, not throws (ff's adapters throw on `is_error` and on missing structured
  output); the transition table in 3.4 replaces per-adapter behaviour.
- Push publishes the last recorded commit by sha, still without `-u`, never the branch tip (ff pushes the branch), so a
  branch changed by hand is never published.

## 5. Tests to port and tests to add

Port `test/exec.test.mjs` (18) and `test/publish.test.mjs` (7) unchanged. Port `test/retry-e2e.test.mjs` (7) and
`test/stuck.test.mjs` to inject the fake harness instead of `deps.invoke`; they are the golden-trace seeds: real bare
origin, fake gh spread over the real module, fake harness that writes files into cwd. From `test/core.test.mjs` port
the behaviours listed in `design-vetting-code.md` section 6 plus the dependency-order tests at lines 71 and 78; skip
the four shape-specific ones.

Golden trace test, staged with the slices in section 6. Slice 1 asserts the exact action sequence and events
for: a first-visit pass, a `changes` verdict into a fix vertex, a failed red, a blocked claim with passing tests, an
invalid structured output, an integrity violation, and the three crash points around a commit, a PR upsert and a
comment with resume continuing correctly. Slice 4 adds: an escalation, a quality gate failure with retry, a repeated
findings hash, a stale approval. Concurrency: two tickets in parallel with the idle-worktree assertion, and two gg
processes on one repo serialised by the lock.

Launcher acceptance, per harness, against the fake CLI: prompt via stdin, stall timeout, wall-clock timeout, cancel,
orphan descendants killed, diagnostics retained, exit code and signal recorded. The existing exec tests stay and are
not treated as covering this.

Fake harness needs: scripted responses keyed by (vertex, visit, action, recovery, attempt), optional file writes into cwd, a
session id per call with lineage, recorded `write`, `resume`, launch profile and tool arguments, usage with nulls for
declared-absent capabilities, init metadata including error arrays, a way to throw with a failure class, a way to
hang, and a capability matrix the validator reads.

## 6. Delivery

- This repository, binary `gg`, own `test` command, so the installed `ff` runs the tickets from a separate checkout.
  Bootstrap constraint: ff's red check needs failing tests that name themselves in runner output, so the first ticket
  lands an importable scaffold (entry points that export stubs) and every later test fails inside a named case,
  never at import.
- Slice order: (1) harness interface, fake harness, event schema 2, execution record with write-ahead log,
  interpreter with `tdd`, `fix` and `review` on ported git, gh and exec verbs, label namespace, slice-1 golden
  traces. (2) Claude harness with the launch profile and launcher acceptance. (3) Codex harness with sandbox and
  resume quirks. (4) Bounds and escalation, resolution policy, quality gates, approval vertex, slice-4 golden
  traces. (5) Flows in config, `--flow`, configuration sources, migration errors. (6) Trace, stats, ATIF export, `gg work`,
  registry; `gg work reset` also deletes the Ticket's Rescue Refs (`refs/gg/rescue/`), which gg keeps until then (#68) or until
  `gg work done` closes out the merged Ticket and deletes those its record names (#825). (7) Planning, publish, replan.
- Interface freeze: the fake harness, the execution record schema and the event schema are frozen at the end of
  slice 1 before any parallel ticket starts. Parallel-safe after that: the two harness modules, flow loader and
  validator, trace renderer, migration table.
- Serial interpreter work is encoded as ticket dependencies, including merging the prerequisite before the dependent
  ticket starts.
- Planner guidance: small tickets per file area; one interpreter-touching ticket in flight at a time; the staged
  golden trace is the definition of done for anything the interpreter touches.
- Cutover: a separately authorised acceptance run of `gg` on its own tickets with the real Claude and Codex
  harnesses on this machine, since fake-harness success proves nothing about native Windows CLI behaviour. It runs
  after ff's last epic on this repository has finished and with no ff run active. Then ff is uninstalled and
  feature-flow archived; ff and gg never run on the same repository concurrently.

## 7. Deferred

Bare-mode launch profile (switch when subscription auth works; `gg doctor --probe` probes it); replay beyond
resume; agent-level brief files; parallel branches and fan-out inside a ticket;
non-GitHub ticket sources; multi-machine work management; multiple approvers and git-native signed approvals;
output parsers for quality gate metrics; Claude MCP and skill filtering (becomes exact when the CLI supports it).

## 8. In-flight work in feature-flow

PR 64 merge then stop; PR 65 discard; PR 66 keep as record. Tickets 33, 35, 36, 37 paused, their facts move into the
harness modules. Ticket 46 (single execution) and 47 (approval) are covered here. 48 reshaped (guard only for flows
with a plan section). 45 and 49 reshaped around flows instead of sizes. 50 stays. Epic 1 done.

## 9. Validated facts this document relies on

All on 2026-10-15, this machine, claude 2.1.300 native executable, codex-cli 0.162.1, subscription login.

| Claim | Result |
|---|---|
| `claude --bare -p` with a subscription | Fails: "Not logged in", zero tokens |
| `--setting-sources "" --strict-mcp-config` plus the two env vars | Init lists built-in plugins only; project skill absent; CLAUDE.md ignored |
| `--restricted -p` | Authenticates; same clean init |
| `--safe-mode -p` | Authenticates; installed plugins still listed in init, their skills absent |
| `--output-format stream-json --verbose --json-schema` | Structured output produced; init event carries plugins and MCP fields |
| Same on `--resume` | Structured output produced, same session id |
| `--output-format json --verbose` | Returns the event array including init; undocumented shape |
| Transcript on disk | Per-message usage, model, tool calls; no init metadata |
| `codex exec resume --output-schema` | Flag accepted |
| Codex `-c` precedence | CLI overrides rank above project, profile and user config (OpenAI config docs) |
| GitHub issue events API | Read-only; `labeled` records actor, time, label |
| GitHub review update API | Body only; state cannot be edited; dismissal needs write access and a message |

## 10. References

- `C:\dev\ff-state-review-2026-10-14.md`: scorecard, 47 findings, research grounding.
- `C:\dev\ff-review-work\design-vetting-code.md`, `design-vetting-discourse.md`: findings this document folds in.
- `C:\dev\ff-review-work\astra-review.md`: the adversarial review this revision answers.
- `C:\dev\ff-review-work\frameworks.md`: 23 candidates scored; build, do not adopt.
- ATIF RFC: https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md
- Phoenix ATIF import: https://arize.com/docs/phoenix/tracing/how-to-tracing/importing-and-exporting-traces/importing-atif-trajectories
- Claude headless and CLI reference: https://code.claude.com/docs/en/headless, https://code.claude.com/docs/en/cli-reference
- Bare mode and OAuth: https://github.com/anthropics/claude-code/issues/39069
