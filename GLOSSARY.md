# grey-goo-ri

The language of gg: a tool that takes GitHub tickets to reviewed pull requests by sending persona agents through a
bounded workflow graph, with every decision to advance backed by deterministic evidence.

How to read the avoid lists: they prohibit competing names for the defined concept, not the word everywhere. An
external identifier, a historical configuration key, a quotation, and the ordinary technical sense of a word (a git
index, an OS signal, a Codex thread, a GitHub timeline) stay as they are. Where documents disagree, the request
document decides behaviour, an ADR decides why, and this glossary decides what things are called.

## Language

### Work

**Epic**:
A GitHub issue that groups Tickets under one Plan. An Epic has an Epic Record and Decisions; it has no Execution.
_Avoid_: feature, milestone

**Ticket**:
A GitHub issue that is one unit of implementation, carried through a Flow in its own git worktree.
_Avoid_: issue (when a ticket is meant), story

**Work Item**:
A Ticket or an Epic as something gg manages, lists, resumes or resets.
_Avoid_: job

**Execution**:
One Ticket's complete passage through the ticket section of its Flow, from first entry to an end state, across any
number of Runs.
_Avoid_: journey, ticket run

**Run**:
One invocation of `gg run` over a target. One Run may admit several Executions, and a later Run resumes them.
_Avoid_: session (reserved for agents)

**Flow**:
A named, authored bounded workflow graph, run per Ticket by `gg run`. A planning Flow is one run at Epic level by `gg plan`.
_Avoid_: pipeline, DAG, workflow (as the noun for a specific flow)

**Plan**:
The Epic-level artefact a planner produces, from which Tickets are published.
_Avoid_: spec, roadmap

### Graph

**Agent**:
A reusable declaration of agent work: harness, model, effort, Persona, tools, Permission Intents and Quality Gates.
The running work is an Attempt in a Session; lowercase "agent" in its ordinary sense is fine.
_Avoid_: stage, role, node (for the declaration)

**Vertex**:
A placement in a Flow that an Execution can occupy, running one Procedure. Vertices have no kinds (ADR 0014): a
Vertex whose Procedure has no agent Action is described as a gate, and one whose Procedure ends in an
`await-approval` Action asks for a Decision.
_Avoid_: step, state, node (for the placement); Persona Vertex, Gate Vertex, Approval Vertex (there are no kinds)

**Visit**:
One entry of a Vertex during an Execution.
_Avoid_: round, iteration

**Vertex input**:
A named value a Vertex reads from an Action output of an earlier Visit, declared `from` one reference
`<vertex>.<action id>.<output>` or a list of them, where the latest Visit that produced any wins. It is resolved and
snapshotted at Visit entry with the Vertex, Visit and Action that produced it; an `optional` input none produced is
absent, a `once` input is absent once its Vertex, or a Vertex the value's Vertex reads, has had a Visit since the
value, an input with `until` is absent once an Action it names has made an output since the value, and `pick` projects a
list of objects to one field. Everything one Vertex hands another passes this way.
_Avoid_: parameter, dependency, upstream output

**Edge**:
A route from a Vertex to a Vertex or an end state, selected by an Outcome. Every cycle contains an Edge or Vertex
with a Bound.
_Avoid_: transition, link

**Bound**:
The limit on traversals of an Edge or Visits of a Vertex, with the target to go to when it is exhausted. Both are
written `max` and `exhausted`.
_Avoid_: limit, max

**Action Cap**:
The limit on Attempts in one Execution, a Flow's required `actionCap`. Every Attempt of a Flow Action counts, recovery
passes and retries included. An Attempt past the cap never runs: the Execution ends at needs-human, before any Bound
applies. The Terminal's own reporting does not count and still runs, so a restart after the cap resumes only that.
_Avoid_: step cap, ticket cap

**End state**:
Where an Execution ends: ready-for-qa, needs-human or needs-replan, each the State Label it sets. A route names one as
`end: <name>`; a hold or fault ends at needs-human, as an abandonment does under the human's label. The set is fixed,
since each value is a contract with an outside reader. `done` is not one: only a human sets it, with `gg work done`,
as when they have merged the PR of a ready-for-qa Ticket.
_Avoid_: replan, sink

**Terminal**:
What gg does at an end state, never a Vertex: the end comment (a stop token's comment instead, when the Execution
stopped on one, and the same comment on the Epic at needs-replan), the State Label, and the ticket end event.
_Avoid_: end Vertex

**Terminal Reason**:
Why an Execution reached its end state, recorded for every Terminal, successful or not: the Action that decided it (or
the named hold or the human that stopped the Execution, with the Visit it cut off when there is one), its Outcome and
rule, and one sentence for a human.
_Avoid_: rationale, cause, end reason

**Escalation**:
Routing to a Vertex with a stronger Agent after a Bound is exhausted. It is automatic; needs-human is not. Not a
Fallback, which gives the next Attempt to another Agent in the same Visit.
_Avoid_: hand-off

**Fallback**:
An Agent's ordered list of `{ use, when }` entries (`fallback`, ADR 0037): before every Attempt, the first entry whose
`when`, a Rule Table condition, holds gives the Attempt to the Agent it names, whose own list is read in turn. A
failure is caught when, in that walk after it, an entry's `when` holds and the walk ends at an Agent other than the one
that failed: that Agent takes the next Attempt in the same Visit, in place of the failure's fixed row in the Transition
Table; an Integrity Violation and `cleanup-unconfirmed` are never caught. Not Escalation: no Edge is taken
and no Bound is spent.
_Avoid_: backup agent, failover

**Run Field**:
A boolean a Fallback's `when` reads about the Harness of the Agent whose list is read, false at each `gg run`'s start
and lasting that `gg run`: `run.quota`, true once that Harness gave a `quota` failure earlier in the Run, and
`run.unavailable`, true when it failed preflight.
_Avoid_: run state, harness status

### Procedure

**Procedure**:
A named sequence of Actions a Vertex runs, declared in a Source: its agent Action, Checks, effects, Claim tokens, tables and
recovery. The interpreter runs each Action by its kind and names no Procedure; a Visit pins the Procedure's name and
its hash, the sha256 of its canonical JSON as declared.
_Avoid_: recipe, script, playbook

**Phase**:
The name a Harness is given for an agent Action's call: the Action's id, such as red, green, fix or review. A recovery
pass's call is the Phase recover.
_Avoid_: step, turn

**pass**:
One run of a Procedure's agent Action and the Checks after it within a Visit, numbered from 1: the Recovery Number + 1.
After a pass in which a Check the claimed token requires failed in a way its kind can recover from, while the
Procedure's `recover: { max, brief }` has passes left, the agent's Session resumes with the recovery Brief, and every
Check runs again. An Attempt of such a pass that starts a fresh Session gets the Vertex's Brief, then the recovery
Brief. One a crash cut off is retried from the worktree it started with, so the pass before's files stay; an Attempt of
the first pass is retried from the Visit's start. A rule may match `pass`.
_Avoid_: round, retry, recovery Phase

**Action**:
The smallest logical unit of a Procedure: an agent call, a Check, a commit, a push, a pull request write, a comment
or a label.
_Avoid_: step, task, operation

**Publishing Action**:
An Action that makes work final for an outside reader: `pr-ready`, later merge. It runs in a Vertex that requires a
Check, only if that Check's recorded tree is the tree of the commit being published, the worktree is clean at that
commit and the pull request's head is that commit; otherwise the Ticket is held.
_Avoid_: release, ship

**Action id**:
An Action's name, unique within its Procedure, with no `:` and no whitespace, such as `green`, `test` or `commit`. A
Terminal's reporting Actions have the ids `<report>-<effect>`: `<report>` is `end`, `hold`, `fault`, `abandon` or `resolve` (`gg work
done`'s), and `<effect>` is `comment`, `epic-comment`, `label` or `close`.
_Avoid_: step id

**Action identity**:
An Action's Execution, Vertex, Visit, Action id and Recovery Number. An Attempt adds its Run and Attempt number; the
Action Marker carries all seven. A Terminal is not entered as a Vertex is, so the Visit of its reporting Actions, `gg
work done`'s among them, counts stops instead: 1, and one more for each `gg work resume` of the Execution before it.
_Avoid_: step identity

**Recovery Number**:
How many recovery passes have run in this Visit; 0 before the first. The Actions of a pass, and those after it, carry its
number; a Terminal's reporting Actions carry 0.
_Avoid_: retry number

**Attempt**:
One try of an Action within one Run. Retries of the same Action are further Attempts; a transport retry inside a
harness is not.
_Avoid_: try, iteration

**Action Marker**:
The identity of an Attempt, carried into the side effects it produces so recovery can recognise them.
_Avoid_: correlation id, tag

**Effect**:
A kind of write outside the Execution Record that an Action makes (commit, push, comment, label, close,
pr-upsert, pr-ready, rescue, reset), with its payload, how it is made, and how it is found again at resume.
_Avoid_: side-effect type, effect handler

**Interrupted Attempt**:
An agent Attempt whose intent is open at resume because gg died during it. It is rescued, reset to its baseline and
retried once (ADR 0011).
_Avoid_: crashed call, orphan

**Rescue Ref**:
The git ref under `refs/gg/rescue/` that keeps everything a failure routed to another Vertex, or an Interrupted Attempt,
left in the worktree before the reset: tracked and untracked files, and the ignored Protected Files and test files.
_Avoid_: backup, stash

**Rescue Ref output**:
What a Vertex whose failure was rescued leaves for later Vertices: `<vertex>.rescue`, `{ ref, diffStat, output }`, with
the ref, the rescued work's line counts and the failing Check's output (W3). A rescue with nothing to rescue leaves none,
so it cannot alone meet a required input.
_Avoid_: rescue result

**Brief**:
The task text given to an agent for one Phase.
_Avoid_: instructions, task

**Persona**:
The text an Agent supplies as the system prompt of its Sessions, defining how they behave.
_Avoid_: role, character

**History**:
What gg keeps in the Execution Record to tell Agents in later Briefs: the Ticket's comments taken at the start, what
happened to the worktree, and why the Ticket stopped before each resume, with its Resume Note.
_Avoid_: memory

**Declared Command**:
A named command a repository publishes in its own Source's `gg.json`, such as test or lint, that Checks run and
agents may run. The user's Source may not set one. Agents may also use gg's built-in read-only allowlist, such as read-only git and
file reads, which is not a Declared Command.
_Avoid_: script, task, allowed command

**Containment**:
A Windows job object holding a shell command and everything it starts, so Command Cleanup ends them all. A process
Windows starts outside it, as it does a packaged app's, is adopted when the watcher links it: into the job, else into a
new kill-on-close job gg holds, which Command Cleanup ends and closes with it, else it is ended. On POSIX,
or when the job cannot be set up, the command runs uncontained (`containment: 'none'`), and a timeout kills the tree
its watcher saw on POSIX, or the tree taskkill finds on Windows.
_Avoid_: Confinement (which limits what an agent may touch)

**Command Cleanup**:
What gg does with the processes a shell command leaves, whether it timed out or finished on its own: it ends them. It
terminates the Containment's job, then ends each process the job's watcher linked outside it and confirms it gone; on
POSIX it kills the process group and the tree the watcher saw, and confirms the group is empty; on an uncontained
Windows command that timed out it runs taskkill, and one that finished it leaves as it is, since a Windows parent pid
cannot prove a process its child. A process it cannot tie to the command is left alone, and each one it could not end or
confirm gone is named as a survivor. A command that finishes has what it left named as leftovers. Agent Actions and
command and tests-fail Checks record the result as their `cleanup` output,
`{ confirmed, survivors, reason, containment }`: when `confirmed` is false no further Action touches the worktree and
the Ticket holds. An uncontained Windows command is never confirmed, since its orphans cannot be found, and a cleanup
after a process seen outside the job that it cannot confirm reports `none`. The accepted residual risk is ADR 0030
decision 8's: on Windows, a process outside the job that no poll saw before its parent ended or gg died, or one a poll
saw whose call's `none` save had not committed when gg died, or that gg failed to end after that save failed; and one a
service, WMI or the task scheduler starts; on Linux without a cgroup, one that leaves the process group and closes its
stdio.
_Avoid_: cleanup (alone, which also names removing a ticket's worktree), teardown, reaping

**Permission Intent**:
What an Agent asks for in the abstract, such as read-only or workspace-write access and network, which each Harness
translates into its own mechanisms.
_Avoid_: permissions (the translated rules), allowlist

**Scratch directory**:
A copy of the Ticket's worktree, outside the repository, that gg makes for one Visit of a Procedure that sets
`scratch`, sends to each of its Attempts and removes when the Visit ends.
_Avoid_: scratch copy, sandbox

**Protected File**:
A path an agent may never change because the next Action could consume it: agent and tool configuration,
repository instructions, and CI workflow definitions, which gg's push would run.
_Avoid_: locked file, reserved path

### Evidence

**Check**:
A deterministic verification the orchestrator performs itself, whose result feeds an Outcome. Named kinds include
the Red Check, the Green Check, Quality Gates, Integrity Assertions, the Findings Hash comparison and the Approval
Admission Check. A Procedure declares its Checks as Actions, each with an id, a Check kind (`command`, `tests-fail`,
`response`, `repeat`, `items-kept` or `change-class`) and that kind's parameters; its result is the Check signal.
_Avoid_: gate (alone), test (when a check is meant), validation (reserved for configuration)

**Red Check**:
The `tests-fail` Check that the tests an agent wrote fail before implementation: a file under `testPaths` changed since
the Visit's baseline, the runner failed on its own, and a test the agent named is reported failing where the runner
reports per test, or present in the output where it does not.
_Avoid_: red gate, red verification

**Green Check**:
The `command` Check that the test Declared Command passes after implementation.
_Avoid_: green gate, test gate

**Quality Gate**:
A Check an Agent declares over a Declared Command, such as lint, format or coverage, that must pass before the
Agent's output is accepted. An Agent acceptance check, not a graph placement.
_Avoid_: gate (alone), persona gate

**Integrity Assertion**:
A Check over the checked surfaces only: the worktree's HEAD, index and tree, other idle worktrees, Protected Files
and committed tests.
_Avoid_: ownership check, tamper check

**Integrity Violation**:
A failed Integrity Assertion. It always stops the Execution.
_Avoid_: tampering, breach

**Test Immutability**:
The rule that committed tests do not change between the red commit and the Green Check, except through a fix Visit
that says so.
_Avoid_: tamper check, test protection

**Approval Admission Check**:
The Check that a stored Decision still covers what is about to run, performed before a Work Item is admitted.
_Avoid_: approval gate, plan gate

**Evidence**:
Captured material that establishes a fact for later readers. Check Evidence establishes a Check's result; Effect
Evidence establishes that an Action's side effect happened.
_Avoid_: proof

### Outcome

**Structured Response**:
The whole machine-readable answer an agent returns for a Phase, validated against the Phase's schema.
_Avoid_: output (alone), payload

**Claim**:
The one field of a Structured Response in which the agent names what it reports: exactly one enum token.
_Avoid_: status, result, response (for this field)

**Claim token**:
One value a Procedure lets its Claim take, declared under its `claimTokens` as `{ requires: [<check ids>] }` or
`{ stop: true }`. A token with
`requires` is held to those Checks: when every one passed, the `passed` table decides the Outcome, else the `failed`
table after recovery. A stop token still runs its pass's Checks, then the `stopped` table decides, else the token. A
Vertex with no agent Action has the implicit token ok, which requires every Check it declares.
_Avoid_: stop claim, advance claim

**Verdict**:
A reviewer's Claim about the change: ok, changes or blocked. The derived repeat, from a repeated Findings Hash,
and class-repeat, from a Finding's class that came back, route in place of changes and are never claimed. Every Claim
and Outcome token is lowercase.
_Avoid_: review result, judgement

**Finding**:
One item a reviewer reports: a severity, a file, an issue, a fix and a class. Its class is the reviewer's short name for
the rule it breaks or the kind of gap it shows, the same for each Finding of that kind; it is not a Failure Class.
_Avoid_: comment, issue (for this)

**Findings Hash**:
The normalised fingerprint of a review's Findings, used to recognise a repeated review. It matches whole lists; a
`repeat` Check's `match` compares single Findings instead.
_Avoid_: review hash, signature

**Harness Result**:
How an agent process ended: completed, failed with a Failure Class, timed out or killed.
_Avoid_: exit status, return value

**Failure Class**:
The typed category of a failure gg can act on, of a failed Harness Result or of a failed remote Action (a gh or git
call): auth, quota, budget, rate-limited, transient, permission, rejected, invalid or unknown. One table says what each
class does, whichever source reports it: without a Fallback that catches a Harness's failure, transient and
rate-limited are retried; auth, quota and budget stop the Run; permission, rejected, invalid and unknown end only their
own Ticket.
_Avoid_: error type, error code

**Signal**:
One input to resolving an Outcome: a Claim, a Harness Result or a Check signal. The Check signal is a Check's result,
`{ id, kind, state, tree }`: its Action id, its Check kind, `passed` or `failed`, and the worktree tree it checked, or
none for a Check that reads only the response. On an Action Event a failed Check's signal also carries its output,
as diagnosis, never as Evidence; a later Vertex may read it too, as `<vertex>.<check>.output`. Not an OS signal.
_Avoid_: hint, flag

**Outcome**:
The value the interpreter derives for a Vertex that selects its Edge: from its Procedure's Claim and Checks, or from
the Decision an `await-approval` Action asked for. A required Check that fails with no recovery left gives the engine
Outcome `failed`, routable like any other, as is `nothing-to-publish`, which a `push` or `pr-upsert` gives when the
branch has no commit its base lacks.
_Avoid_: result, status, decision (reserved for humans), verdict (reserved for reviewers)

**Direction**:
The kind of an Outcome: advance, retry or stop.
_Avoid_: category, severity

**Rule Table**:
A Procedure's ordered rows, each a condition on enum, boolean and integer fields and an Outcome; the first matching
row decides. Admission rejects a row that can never fire and warns where an earlier row overlaps a later one.
_Avoid_: decision table, rule set, hit policy (for the table itself)

**Transition Table**:
gg's fixed rows, run before a Procedure's Rule Tables, that every harness obeys (request 3.4). It decides a resolution;
it routes nothing, which Edges do. "Transition" is on Edge's avoid list, but this term names a different concept.

**Resolution Policy**:
An Agent's retry budgets (`resolutionPolicy`): how many times its Attempts may retry a transient, rate-limited, timed-out
or unparsable call, and hand off past its context budget, each a whole number 0 or more, a budget it leaves out keeping
its shipped value. Which Outcome a Visit takes among the legitimate ones is its Procedure's (ADR 0014).
_Avoid_: priority, precedence, conflict rule

### Harness

**Harness**:
The module that drives one Agent CLI as an Agent declares and returns a Harness Result with normalised Usage.
_Avoid_: adapter, provider, backend

**Agent CLI**:
The external agent program a Harness drives: Claude Code or Codex.
_Avoid_: model (for the program), harness (for the program)

**Capability**:
What a Harness declares it supports and how: exact, hint or unsupported for an Agent field, and the presence or
absence of a measurement or behaviour.
_Avoid_: feature, support level

**Launch Profile**:
The way a Harness starts sessions: the fixed flags and environment that give every session the same isolation,
plus the per-call additions an Agent requires.
_Avoid_: isolation mode, bare mode (one specific profile)

**Confinement**:
The declared mechanism that restricts what an agent's commands may touch: a sandbox, or Trusted-Command Mode where
none exists.
_Avoid_: isolation, sandboxing (alone)

**Trusted-Command Mode**:
The Confinement on Claude, on every platform until it adopts Claude's sandbox (ADR 0025): Declared Commands run
without a sandbox, Integrity Assertions detect changes to the checked surfaces, and writes elsewhere or network
effects of commands are neither prevented nor observed.
_Avoid_: unsandboxed mode, Windows mode

**Session**:
One agent conversation with an Agent CLI, which later Phases may resume.
_Avoid_: thread (except for Codex's own term), conversation

**Hand-off**:
How an Agent with a `contextBudget` ends an Attempt once its context passes that budget: it returns the Claim token
`handed-off` with a note of what remains, in its `handoff` field, and the next Attempt of the same Action starts a fresh
Session whose Brief carries the note. The handed-off Session stays on the Execution Record for `gg ask-session`. Not
Escalation or a Fallback: no other Vertex or Agent takes the work.
_Avoid_: handover, context reset

**Session Lineage**:
Which Phase's Session a later Phase resumes.
_Avoid_: resume chain

**Usage**:
Normalised consumption of one Attempt or one Session: token counts by kind, cost, and peak context, kept both
cumulative per Session and as the Attempt's delta.
_Avoid_: tokens (alone), cost (alone)

### State and approval

**Execution Record**:
The persisted state of one Execution, from which it resumes. It names its repository by GitHub `owner/name`, its
Flow by qualified name, which carries the Flow's source (`default`, `user:strict`), and the issue that owns it, its
`owner`: a Ticket, or an Epic for a planning Execution (X3).
_Avoid_: journal, checkpoint, state file

**Epic Record**:
The persisted state of an Epic: its plan Decision and Epic-level pending state.
_Avoid_: plan record

**Write-ahead Log**:
The Execution Record's list of side-effect steps, `intent`, `evidence` and `complete`, keyed by Action Marker, from
which Reconciliation tells which effects landed. It covers agent calls too, whose intent carries the Attempt's baseline.
An open **intent** is one with no `complete`; not a Permission Intent.
_Avoid_: journal

**Activity**:
A worktree's busy flag and generation. gg marks the worktree busy around every process it launches there (an agent, a
Check, git), so other worktrees' Integrity Assertions snapshot it only while idle.

**State Database**:
The per-repository `node:sqlite` file `<git common dir>/gg/gg.db` that holds every Execution Record, Epic Record,
Event and Pinned Configuration as rows. Only `gg init` creates it (ADR 0023). Locks are not in it: each lock is a separate SQLite database file that gg
only holds open in an exclusive transaction, so SQLite and the OS own exclusivity and release (ADR 0008).
_Avoid_: store, state file, db (alone)

**Reconciliation**:
The comparison of an Execution Record with GitHub and git at resume, to decide whether and where an Execution
continues.
_Avoid_: sync, repair

**Pending**:
An Execution waiting for a Decision at a Vertex whose Procedure ends in an `await-approval` Action, or for a cleanup
confirmation (L11, J6). Its Run ended for the Ticket and its record stays active. Healthy, not Stuck.
_Avoid_: blocked, paused, waiting

**Held**:
An Execution gg stopped for a human because it could not decide safely; its State Label is needs-human.
_Avoid_: blocked (reserved for a Claim), stuck

**Stuck**:
A Ticket whose State Label says in progress while no recoverable Execution Record is behind it.
_Avoid_: hung, orphaned

**Abandoned**:
An Execution Record retired, either because human action on GitHub superseded it or because a human abandoned it
with the work command. One abandoned with the command is kept beside the Ticket's current record, under its Execution
id, until `gg work restore` makes it current again (#818).
_Avoid_: discarded, cancelled

**State Label**:
A GitHub label gg writes to mirror an Execution's state. Its form is `gg:state:<name>`; a name with a further
colon, such as `gg:state:on:hold`, is not a State Label, and gg ignores it.
_Avoid_: status label, lifecycle label

**Await Label**:
A GitHub label gg writes to ask for a Decision, from an `await-approval` Action, or to say a Ticket waits for a cleanup
confirmation (`gg:await:cleanup`).
_Avoid_: request label, pending label

**Decide Label**:
A GitHub label a human writes to give a Decision.
_Avoid_: approval label, outcome label

**Decision**:
A human's answer to an Approval Request, or their question back where the Flow takes one (`asked`), read from the
issue's event timeline; its value becomes the Vertex's Outcome.
It carries its actor and a reply: the actor's non-blank comments on the Ticket after the request's comment, which a later
Vertex reads as an input.
_Avoid_: sign-off

**Approval Request**:
gg's ask for a Decision: a Pending Instance, an Approval Digest, an Await Label and an explanatory comment.
"Approval" alone names the whole protocol of request, Decision and admission.
_Avoid_: pause, prompt

**Pending Instance**:
The unique identity of one Approval Request.
_Avoid_: request id, approval id

**Approval Digest**:
The fingerprint of what a Decision covers; when it changes the Decision is stale.
_Avoid_: digest (alone), checksum

**Approver**:
An actor whose Decision gg accepts.
_Avoid_: reviewer (reserved for the review Agent), owner

**Resume Note**:
A person's words to the Agents of a Ticket they hand back with `gg work resume`: the text of `--reply` or
`--reply-file`, or else the resumer's non-blank comments after the stop's comment, read as a Decision's reply is. The
given text wins over the comments. It is kept on the resume's `ticket_resumed` Event (#675).
_Avoid_: direction (an Outcome's kind), instruction, guidance

### Configuration and trace

**Agent Library**:
The shared set of named Agents that Vertices use or override.
_Avoid_: node library, agent registry, catalog

**Source**:
One of the two places gg reads configuration from, each a `gg.json` with the files it names beside it: the
repository's `.agents/gg/` and the user's `GG_HOME` (default `~/.agents/gg/`). Each is read whole and nothing merges
between them. Either declares Flows, Procedures and Agents, and a Flow resolves them only in its own Source; a user
Flow is named `user:<name>`. The repository contract (Declared Commands, test paths, approvers, `approverComments`,
label prefix and base branch) is the repository's alone, and the machine settings (`maxParallel`, `worktreeRoot`) the
user's.
_Avoid_: Layer, tier, override file

**Resolved Flow**:
A Flow after Agent expansion and validation, as a Run actually uses it: each Vertex's Agent, effective
Procedure, access, `tests`, Outcomes and inputs.
_Avoid_: compiled flow, effective flow

**Configuration Snapshot**:
The resolved configuration a Visit entered with, Persona contents, the Procedure's name and hash, and the bytes and hash
of every file the Procedure names included, which holds for the whole Visit: every Brief, schema and template the
Visit reads comes from it. A resumed Visit whose Procedure has changed since is held.
_Avoid_: pinned config, frozen config

**Config Hash**:
The fingerprint of the pinned configuration an Execution runs under. It excludes live repository content, which has
its own Repository Content Digest.
_Avoid_: config id, variant id

**Reference Path**:
A dotted path, such as a rule field, Check parameter, `with`, or input `from` or `pick`, that the validator types
against a schema-shaped scope and gg reads at run time. Each kind starts from its own scope.
_Avoid_: ref (a git ref)

**Pinned Configuration**:
The resolved configuration a Config Hash fingerprints: Resolved Flow, the bytes and hash of every file it uses
(Personas, Briefs, templates and schemas, by the name its Source gives each, never its Source), harness settings, Launch
Profile, Declared Commands, test paths and approvers, stored by hash in the State Database so two hashes can be diffed.
_Avoid_: config snapshot (reserved for a Visit), config blob

**Repository Content Digest**:
The fingerprint of repository-owned agent content that a Launch Profile may expose, recorded per Attempt because it
can change mid-Visit.
_Avoid_: digest (alone), content hash

**Event**:
One recorded fact about a Run or an Execution. An Action Event records one Attempt and belongs to its Execution; a
failed Action's carries its Failure Class and error, null on any other, and an Execution's run stop is the first of its
Action Events whose Failure Class stops the Run. A Lifecycle Event records a Run, Execution or Visit starting or ending,
or the Config Hash of a resumed Execution changing at a Vertex entry (`config_change`).
_Avoid_: log line, entry

**Trace**:
The ordered Events of one Execution, exportable as a Trajectory.
_Avoid_: log, timeline (except GitHub's own)

**Trajectory**:
The interchange-format export of a Trace, one per Execution, with one subagent trajectory per agent Attempt.
_Avoid_: export (alone), transcript (the raw Agent CLI file it is built from)

**Registry**:
The user-level list of repositories gg has run in, which the work listing reads.
_Avoid_: index (except git's), catalog
