# Harness interface

Frozen (#23). Every shipped Harness module (`lib/harnesses/claude.ts`, `lib/harnesses/codex.ts`) exports its
declaration as plain values and `createCli(exec)`, which builds from `exec` the members that start its CLI (`run`,
`doctor`, and `validate` when it lists what the CLI has installed, as Codex's does once per preflight, #481 Q2 A);
`shipped(exec)` in `lib/harnesses/shipped.ts` joins the two, without `createCli`, into an object with the
same contract as the test fake's (`test/support/fake-harness.ts`) (#423, Q1 A). `assertHarness(obj)` in
`lib/harnesses/contract.ts` checks it and throws naming the first missing method or Capability field. Behaviour is
decided by request section 3.2; Usage token rules by section 3.7. Changing what anything listed here specifies, outside
the Reserved section, needs a new ADR under `docs/adr/`. It also needs a version bump when a shape, or what a field
means, changes. Correcting a description to match what the code already does needs neither; the PR says so.
`test/unit/freeze.test.ts` holds every block below to the code.

## Members

| Member | Shape |
| --- | --- |
| `name` | string, the Harness name an Agent selects |
| `capabilities` | the Capability matrix below |
| `protectedPaths` | the paths that configure the Harness, each a directory with a trailing `/` or a file |
| `launchProfile` | `{ name, version }`, the launch profile the Harness starts its CLI with, or `null` when it declares none (ADR 0027) |
| `validate(agent)` | checks what the matrix cannot say about an Agent, whose matrix rules the validator owns (ADR 0026), and refuses a listed MCP server whose stored definition holds a literal value or forwards a variable from gg's environment, and accepts one that uses the CLI's own login, a headers helper command, or a launcher command (ADR 0035); resolves a `Validated`, never throws |
| `resolveTools(agent, { commands, platform })` | the tools the Harness will pass for this Agent, hint fields marked, as JSON returned at once, never a Promise; `commands` are the Declared Commands the Agent may run (the repository's at preflight, the Visit's pinned ones at a call) and `platform` is gg's `process.platform` (`ToolsContext`, `lib/run-context.ts`) |
| `run(call, hooks)` | runs one Attempt; reports it has started through `hooks.started`, and ends the Attempt when that throws (#532) or `hooks.signal` aborts; resolves `{ response, result, failure }` |
| `interactiveArgs(agent, opening, opts)` | argv for an interactive session opened with `opening` |
| `metrics(session)` | cumulative Usage of a Session |
| `doctor({ probe, agents })` | the Harness's checks of its CLI and of the Agents it runs, resolving a `DoctorReport`: cheap checks with no model call, run by `gg doctor` and `gg run` preflight once per used Harness, and with `probe` the model probes `gg doctor --probe` adds (ADR 0028, ADR 0032) |

`HARNESS_METHODS` lists these names in this order:

```text list:HARNESS_METHODS
name
capabilities
protectedPaths
launchProfile
validate
resolveTools
run
interactiveArgs
metrics
doctor
```

`lib/harnesses/shipped.ts` lists every shipped Harness by name, and `bin/gg.ts` builds them once with `shipped(exec)`
from the `exec` it passes down (ADR 0019), so no Harness module imports a launcher (`test/unit/layout.test.ts`). The Protected Files (request 3.6) are gg's own paths
plus every shipped Harness's `protectedPaths`, whichever Harnesses the Agents use; `bin/gg.ts` builds that union with
`protectedFiles` (`lib/interpreter.ts`) and passes it to the Run, so the interpreter imports no Harness module.
`protectedFiles` fails, naming the Harness, when a `protectedPaths` is not an array of paths.
gg run's pin reads the `launchProfile` and the `confinement` Capability of each Harness the Flow's Agents use into the
Pinned Configuration, so its Config Hash covers both, and every Action Event of an Agent's Vertex names that Harness's
profile as `<name>@<version>` (`claude-headless@1`) and its confinement (ADR 0027). No module outside
`lib/harnesses/` names a Harness (`test/unit/layout.test.ts`).

## Capability matrix

`CAPABILITY_FIELDS`; names follow Archon's provider contract, whose reporting Capabilities end in `Reporting`.

```text list:CAPABILITY_FIELDS
skills
mcp
plugins
access
network
contextBudget
interactive
backgroundSessions
sessionResume
structuredOutput
sandbox
confinement
peakContextReporting
costReporting
turnCountReporting
toolCallReporting
reasoningTokenReporting
backgroundWork
```

| Field | Values |
| --- | --- |
| `skills`, `mcp`, `plugins`, `access`, `network`, `contextBudget` | `exact` (the Harness enforces it), `hint` (passed as prompt text or best effort, logged as hinted), `unsupported` (an Agent listing it fails preflight) |
| `interactive` | whether `interactiveArgs` is available |
| `backgroundSessions` | whether the Harness can run a Session in the background |
| `sessionResume` | whether a Session can be resumed, with its preconditions |
| `structuredOutput` | whether the Harness enforces the output schema |
| `sandbox` | `none`, `codex-windows` or `codex-posix` |
| `confinement` | the non-sandbox confinement mode, such as `trusted-commands` |
| `peakContextReporting`, `costReporting`, `turnCountReporting`, `toolCallReporting`, `reasoningTokenReporting` | whether the Harness reports that Usage figure (`peakContextTokens`, `costUsd`, `turns`, `toolCalls`, `reasoningTokens`) |
| `backgroundWork` | `reported`, `none` or `unobserved` |

## `run(call, hooks)`

The call gg passes is `SentCall` (`lib/agent-action.ts`): `{ marker, vertex, visit, phase, attempt?, agent, persona:
{ name, bytes, hash }, brief, schema, cwd, scratch, resume, previousUsage, runDirectory, access, network?, tools, timeouts,
env }`.
`agent` is the pinned Agent with its keys (`harness`, `persona`, `model`, `effort`, `network?`, and any other the Agent
declares); `resume` is the Session to resume, or null; `previousUsage` is that Session's cumulative Usage as gg saved it
after its last call, or null when `resume` is null, so the Harness can give this call's share; `runDirectory` is the
Run's directory, `<common dir>/gg/runs/<run>`, where a Harness keeps what it writes for the Run's calls, such as a
persona file (request 3.2); `scratch` is the Visit's scratch directory, a copy of the worktree the Agent may write
in, or null for a Procedure that sets no `scratch` (ADR 0039); `timeouts` is the Agent's own, as configured (`{ stallMs, wallMs }`), or `{}`. The Harness
receives the Persona bytes, never a path. Every path of the call:

```text paths:SentCall
marker: string
vertex: string
visit: number
phase: string
attempt?: number
agent: open object
agent.harness: string
agent.persona: string
agent.model: string | null
agent.effort: string | null
agent.network?: boolean
agent.*: JsonValue
persona: object
persona.name: string
persona.bytes: string
persona.hash: string
brief: string
schema: object
schema.type?: string (referencePaths.SchemaNode)
schema.properties?: keyed (referencePaths.SchemaNode)
schema.properties.*: SchemaNode
schema.required?: list (referencePaths.SchemaNode)
schema.required[]: string
schema.additionalProperties?: boolean (referencePaths.SchemaNode)
schema.items?: object (referencePaths.SchemaNode)
schema.items.type?: string (referencePaths.SchemaNode)
schema.items.properties?: keyed (referencePaths.SchemaNode)
schema.items.properties.*: SchemaNode
schema.items.required?: list (referencePaths.SchemaNode)
schema.items.required[]: string
schema.items.additionalProperties?: boolean (referencePaths.SchemaNode)
schema.items.items?: SchemaNode | undefined (referencePaths.SchemaNode)
schema.items.enum?: list (referencePaths.SchemaNode)
schema.items.enum[]: string
schema.items.min?: number (referencePaths.SchemaNode)
schema.items.max?: number (referencePaths.SchemaNode)
schema.enum?: list (referencePaths.SchemaNode)
schema.enum[]: string
schema.min?: number (referencePaths.SchemaNode)
schema.max?: number (referencePaths.SchemaNode)
cwd: string
scratch: string | null
resume: string | null
previousUsage: object | null
previousUsage.inputTokens: number | null (events.Usage)
previousUsage.cacheReadTokens: number | null (events.Usage)
previousUsage.cacheWriteTokens: number | null (events.Usage)
previousUsage.outputTokens: number | null (events.Usage)
previousUsage.reasoningTokens: number | null (events.Usage)
previousUsage.costUsd: number | null (events.Usage)
previousUsage.peakContextTokens: number | null (events.Usage)
previousUsage.turns: number | null (events.Usage)
previousUsage.toolCalls: number | null (events.Usage)
previousUsage.compactions: number | null (events.Usage)
previousUsage.costBasis?: "reported" | "priced" | null (events.Usage)
runDirectory: string
access: string
network?: boolean
tools: JsonValue
timeouts: JsonValue
env: JsonValue
```

`hooks` is `{ started(report), signal }` (`HarnessHooks`, `lib/run-context.ts`). Once the Attempt's processes have
started, and before `run` resolves, the Harness calls `started` with what contains them (#68, N1): `kind` is `job` when a
Windows job ends them all with gg (ADR 0021), else `none`, an open string. gg saves it into the call's intent by a second
write, so at resume an Interrupted Attempt is reset and retried only under a `job`; a Harness that never calls it is
uncontained. A `job` holds only while nothing the call started has left gg's job (#532, ADR 0030 decision 4): when the
watcher first sees one of its processes outside the job, the Harness calls `started` a second time with `none` before
it adopts or ends that process. gg saves that `none`, and keeps it whatever `started` reports after it, saving nothing
more. When `started` throws (its save failed, and the Run stops), the Harness ends that process unadopted and ends the
call; gg rethrows the error once `run` settles, and saves no result of the call.

`signal` is the Run's one `AbortSignal`, always given, beside the call rather than inside it, since the Harness gets a
copy of the call and a copy of a signal is `{}` (ADR 0024). When it aborts, the Harness ends the Attempt's processes and
resolves `killed`, which the Transition Table reads as it does a timeout until #220 gives a cancel its own route.
Nothing aborts it yet: #220 wires run stops and overrides to it.

```text paths:HarnessStarted
kind: string (runContext.HarnessStarted)
```

It resolves:

```
{ response, result, failure }
```

- `response`: the unvalidated Structured Response object, or `null` when the agent returned none or unparsable output
  (the malformed case). A call its CLI ended because no answer fitted the schema, as Claude Code does after its own
  retries, is that case too: `completed` with a `null` response and no failure, whatever its exit code, unless its
  Harness fails it for another reason, such as a plugin that did not load (ADR 0041). The orchestrator validates the
  response. Its shape is the repository's response schema's, so gg reads it as opaque JSON.
- `result`: the Harness Result (`HarnessResult`, `lib/run-context.ts`) `{ status: 'completed' | 'failed' | 'timed-out'
  | 'killed', sessionId, transcriptPath, usage: { cumulative, delta }, exitCode?, exitSignal?, finalEventSubtype?,
  sessionInit?, permissionDenials?, commandsRun?, cleanup?, repositoryDigest?, agentCliVersion?, effectiveModel?,
  effectiveEffort? }`. `sessionId` is the id the call's Session reported; gg saves a fresh call's and keeps it when a
  resumed call reports another (request 3.2). `repositoryDigest` is the Harness's digest of the repository's own
  configuration for it (for Claude Code, its `.claude` directory), `agentCliVersion` the version of the CLI it ran, and
  `effectiveModel` and `effectiveEffort` the model and effort the call ran with, as the Harness saw them; each is null,
  or left out, where it reported none, and gg carries each to the agent Action Event. `sessionInit` is `{ plugins, pluginErrors, mcpServers,
  mcpServerErrors, capabilities }` as the Harness's stream reported it. `exitSignal` is the OS signal that ended the
  process, or null. `sessionInit`, `permissionDenials` and `commandsRun` are diagnostic only. Outcomes are classified
  from the final event, not the exit code.
- `cleanup` is `{ confirmed, survivors, reason, containment }` (`CleanupReport`, `lib/command-cleanup.ts`; decisions L6,
  L11, L14). `run` resolves only once the processes it started are gone, or reports that it could not confirm they
  are (L6). A result with no `cleanup` reads as unconfirmed, and unconfirmed holds the Ticket, whatever the `status`: it
  is Pending until a later Run confirms cleanup under the `containment` reported. A Harness that holds a job for an
  unconfirmed call gives the report a `closeJob`, as `exec.runShell` does, which gg calls before it releases the ticket
  lock.
- `failure`: for `failed`, `{ failureClass, retryAfterMs?, message? }` (`HarnessFailure`, `lib/visit.ts`), its class one of `auth`, `quota`, `budget`,
  `rate-limited`, `transient` or `unknown` (`record.md` lists every source's Failure Classes); otherwise `null`.

Every path of the Harness Result and of a failure:

```text paths:HarnessResult
status: "failed" | "completed" | "timed-out" | "killed" (runContext.HarnessResult)
sessionId: string | null (runContext.HarnessResult)
transcriptPath: string | null (runContext.HarnessResult)
usage: object (runContext.HarnessResult)
usage.cumulative: object
usage.cumulative.inputTokens: number | null (events.Usage)
usage.cumulative.cacheReadTokens: number | null (events.Usage)
usage.cumulative.cacheWriteTokens: number | null (events.Usage)
usage.cumulative.outputTokens: number | null (events.Usage)
usage.cumulative.reasoningTokens: number | null (events.Usage)
usage.cumulative.costUsd: number | null (events.Usage)
usage.cumulative.peakContextTokens: number | null (events.Usage)
usage.cumulative.turns: number | null (events.Usage)
usage.cumulative.toolCalls: number | null (events.Usage)
usage.cumulative.compactions: number | null (events.Usage)
usage.cumulative.costBasis?: "reported" | "priced" | null (events.Usage)
usage.delta: object
usage.delta.inputTokens: number | null (events.Usage)
usage.delta.cacheReadTokens: number | null (events.Usage)
usage.delta.cacheWriteTokens: number | null (events.Usage)
usage.delta.outputTokens: number | null (events.Usage)
usage.delta.reasoningTokens: number | null (events.Usage)
usage.delta.costUsd: number | null (events.Usage)
usage.delta.peakContextTokens: number | null (events.Usage)
usage.delta.turns: number | null (events.Usage)
usage.delta.toolCalls: number | null (events.Usage)
usage.delta.compactions: number | null (events.Usage)
usage.delta.costBasis?: "reported" | "priced" | null (events.Usage)
exitCode?: number | null (runContext.HarnessResult)
exitSignal?: string | null (runContext.HarnessResult)
finalEventSubtype?: string | null (runContext.HarnessResult)
sessionInit?: JsonValue (runContext.HarnessResult)
permissionDenials?: JsonValue (runContext.HarnessResult)
commandsRun?: JsonValue (runContext.HarnessResult)
cleanup?: object (runContext.HarnessResult)
cleanup.confirmed: boolean (commandCleanup.CallCleanup)
cleanup.survivors: list (commandCleanup.CallCleanup)
cleanup.survivors[]: object
cleanup.survivors[].error: string (commandCleanup.Survivor)
cleanup.survivors[].pid: number (commandCleanup.Survivor)
cleanup.survivors[].created: string | null (commandCleanup.Survivor)
cleanup.survivors[].commandLine: string | null (commandCleanup.Survivor)
cleanup.reason?: string | null (commandCleanup.CallCleanup)
cleanup.containment?: kind=job | kind=group | kind=none (commandCleanup.CallCleanup)
cleanup.containment<kind=job>.kind: "job"
cleanup.containment<kind=group>.kind: "group"
cleanup.containment<kind=group>.pgid: number
cleanup.containment<kind=none>.kind: "none"
repositoryDigest?: string | null (runContext.HarnessResult)
agentCliVersion?: string | null (runContext.HarnessResult)
effectiveModel?: string | null (runContext.HarnessResult)
effectiveEffort?: string | null (runContext.HarnessResult)
```

```text paths:HarnessFailure
failureClass: string (visit.HarnessFailure)
retryAfterMs?: number | null (visit.HarnessFailure)
message?: string (visit.HarnessFailure)
```

A Harness never throws or rejects for an expected failure; a rejection is an unexpected fault.

`schema` is a Structured Response schema inside gg's strict subset (`assertStrict`, `lib/briefs.ts`): `object` with
every property required and `additionalProperties: false`, `array` with `items`, `string`, `boolean`, `integer`, and
an `enum` of strings. Every Harness accepts every schema in the subset, so one schema serves an Agent on any Harness.
The subset is the common ground of the Harnesses' structured-output modes: Codex's `--output-schema` requires every
property and no extras. It is also narrow enough for gg's own validation and path typing (`validateResponse`,
`fieldType`). Whatever `structuredOutput` says, the orchestrator validates every `response` against the schema.

## `validate(agent)`

`gg doctor` and `gg run` preflight call `validate(agent)` at each Vertex whose Agent runs on the Harness. gg holds no
MCP server's token (ADR 0035): a token comes only from the CLI's own login or a command the server's definition runs to
resolve one, such as `op run`. So a Harness refuses each MCP server the Agent lists whose definition, where its CLI
keeps it, holds a literal value or forwards a variable from gg's environment, and names it in `refusedServers` by the
server and the key that holds or forwards the token, never the value. Only the Harness's adapter knows where its CLI
keeps a definition. gg reports each refused server as one `mcp-server-refused` Problem
`{ vertex, harness, server, key }` at the Vertex, and each of `errors` together as one `harness-preflight-failed`, a
`harness-preflight-covered` warning when a fallback covers the Harness (ADR 0037 point 6); `ok` is false when either
is non-empty.

```text paths:Validated
ok: boolean (runContext.Validated)
errors: list (runContext.Validated)
errors[]: string
refusedServers: list (runContext.Validated)
refusedServers[]: object
refusedServers[].server: string (runContext.RefusedServer)
refusedServers[].key: string (runContext.RefusedServer)
```

## `doctor({ probe, agents })`

`gg doctor` and `gg run` preflight call `doctor({ probe: false, agents })` once on each Harness the admitted Flows'
Agents use; `gg doctor --probe` passes `probe: true`, which adds the Harness's model probes (ADR 0028). Without
`probe` it starts no model call. `agents` holds each Agent the admitted Flows' Vertices run on that Harness, once, by
the name the Vertices use, as declared (`DoctorOptions`, `lib/run-context.ts`; ADR 0032), so a check can judge an
Agent, as Claude's warns of a listed plugin whose hook can rewrite a shell command. An inline Agent, or one that
differs from the Agent already under its name, is given by `<flow>.<vertex>` of the first Vertex that runs it, or by its next free `#<n>` when that key is taken. It resolves a `DoctorReport`: `ok` is false when a check whose `severity` is `error` failed, and each
check names itself, says whether it passed and what it saw. gg reports each failed check as one
`harness-doctor-failed` Problem `{ harness, check, reason }`, an error or a warning as its `severity` says; an error
check a fallback covers is a `harness-doctor-covered` warning instead, with the same params (ADR 0037 point 6). A Harness
that builds no `doctor` runs no checks.

```text paths:DoctorReport
ok: boolean (runContext.DoctorReport)
checks: list (runContext.DoctorReport)
checks[]: object
checks[].name: string (runContext.DoctorCheck)
checks[].ok: boolean (runContext.DoctorCheck)
checks[].severity: "error" | "warning" (runContext.DoctorCheck)
checks[].message: string (runContext.DoctorCheck)
```

## Usage

`USAGE_FIELDS`, the counts every Usage holds, in order:

```text list:USAGE_FIELDS
inputTokens
cacheReadTokens
cacheWriteTokens
outputTokens
reasoningTokens
costUsd
peakContextTokens
turns
toolCalls
compactions
```

`inputTokens` is uncached input only, `cacheReadTokens` is cache reads, `cacheWriteTokens` is cache creation. Every
field whose reporting Capability (`reasoningTokenReporting`, `costReporting`, `peakContextReporting`,
`turnCountReporting`, `toolCallReporting`) is declared absent is `null`, never `0`; `emptyUsage(capabilities)` builds
that shape. On resume `cumulative` is the Session's running total and `delta` is this Attempt's share. A Usage may also
name its `costBasis`, `reported` (the Harness's own figure) or `priced` (gg priced the tokens), or `null`; any other key
is refused (`events.Usage`, `events.md`).

## The fake harness

`test/support/fake-harness.ts` stands in for a Harness in every test: it never spawns anything, and a test scripts it.
Its scripting version is `FAKE_HARNESS_VERSION = 11`, and every scripting key below is frozen with it. Its
`launchProfile` is `null`, which a test replaces on the object it builds. Its result holds null for `repositoryDigest`,
`agentCliVersion`, `effectiveModel` and `effectiveEffort` unless a script gives one.

Beyond `HARNESS_METHODS`, the fake has only these test-only members: `calls`, every call it was given, and `cancel()`,
which resolves every hung call as `killed`, as an aborted `hooks.signal` does its own call.

```text list:fake-harness-test-only
calls
cancel
```

A test gives it `responses`, keyed `<vertex>/<visit>/<action>/<recovery>/<attempt>` (`keys.responseKey`): the call's
Vertex, Visit and Attempt, and the Action and Recovery Number its Action Marker names, so each recovery pass of an
Action has its own key though every pass's Phase is `recover`. Each is a `ScriptedResponse`: the files the Attempt
writes, its Structured Response, its result fields (`usage.delta` among them), a failure it reports (a
`HarnessFailure`, its class under `failureClass`), an error it throws, or `hang` until `cancel()` or the call's signal
aborts, and the cleanup its Command Cleanup
reports, confirmed unless the script says otherwise (`closeJob` is a function, as a real report's is; `throw` is any value
thrown, an `Error` among them). Every path a script may hold:

```text paths:ScriptedResponse
cleanup?: object (fakeHarness.ScriptedResponse)
cleanup.confirmed: boolean (commandCleanup.CleanupReport)
cleanup.survivors: list (commandCleanup.CleanupReport)
cleanup.survivors[]: object
cleanup.survivors[].error: string (commandCleanup.Survivor)
cleanup.survivors[].pid: number (commandCleanup.Survivor)
cleanup.survivors[].created: string | null (commandCleanup.Survivor)
cleanup.survivors[].commandLine: string | null (commandCleanup.Survivor)
cleanup.reason: string | null (commandCleanup.CleanupReport)
cleanup.containment: kind=job | kind=group | kind=none (commandCleanup.CleanupReport)
cleanup.containment<kind=job>.kind: "job"
cleanup.containment<kind=group>.kind: "group"
cleanup.containment<kind=group>.pgid: number
cleanup.containment<kind=none>.kind: "none"
cleanup.closeJob?: () => void (commandCleanup.CleanupReport)
files?: keyed (fakeHarness.ScriptedResponse)
files.*: string
response?: unknown (fakeHarness.ScriptedResponse)
result?: open object (fakeHarness.ScriptedResponse)
result.usage?: object
result.usage.delta?: object
result.usage.delta.inputTokens?: number | null
result.usage.delta.cacheReadTokens?: number | null
result.usage.delta.cacheWriteTokens?: number | null
result.usage.delta.outputTokens?: number | null
result.usage.delta.reasoningTokens?: number | null
result.usage.delta.costUsd?: number | null
result.usage.delta.peakContextTokens?: number | null
result.usage.delta.turns?: number | null
result.usage.delta.toolCalls?: number | null
result.usage.delta.compactions?: number | null
result.usage.delta.costBasis?: "reported" | "priced" | null
result.sessionInit?: object
result.*: unknown
failure?: object (fakeHarness.ScriptedResponse)
failure.failureClass: string (visit.HarnessFailure)
failure.retryAfterMs?: number | null (visit.HarnessFailure)
failure.message?: string (visit.HarnessFailure)
throw?: unknown (fakeHarness.ScriptedResponse)
hang?: boolean (fakeHarness.ScriptedResponse)
```

## Reserved

Shapes later tickets land without a version bump; the landing ticket moves each into the contract.

- **#128, a cgroup's identity (N1).** The started report gains the kind `cgroup` and an optional `identity` beside
  `kind`, the cgroup path gg saves with it (`record.md`).
- **#135, cost and quota reports (J13).** The Harness Result's `quota`: `null` or `{ plan, windows: [{ limit,
  windowMinutes, resetsAt, usedPercent: { first, last } }], credits: { balance, unit } | null }`, the snapshots the
  Harness saw during the Attempt; the Capability `quotaReporting` (`reported`, `partial` or `none`); and the fake
  harness's `quota` scripting key, which scripts it.
