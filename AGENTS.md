# grey-goo-ri

Node CLI (`gg`) that carries GitHub tickets through a configurable bounded workflow graph whose Vertices run
persona Agents on agentic harnesses (Claude Code, Codex) to reviewed pull requests.

## Documents and their authority

- `docs/requests/node-harness-dag.md` decides behaviour. Read it before any ticket.
- `docs/adr/` records why the hard-to-reverse decisions were made. Do not reverse one without a new ADR.
- `GLOSSARY.md` decides what things are called, in code, tickets, records, events and labels. Its avoid lists ban
  competing names for a defined concept, not words in their ordinary technical sense.
- Behaviours marked "ported" in the request document have their source in `C:\dev\projects\feature-flow` at
  commit 89e1d67, with line references in `C:\dev\ff-review-work\design-vetting-code.md` section 1. A port ticket
  names its source lines; "port unchanged" without a source is not a complete ticket. A ported file may rename
  identifiers and feature-flow strings; its case names and assertions otherwise stay.

## Frozen interfaces

Request slices 2 to 7 build on these, frozen at #23. `test/unit/freeze.test.ts` holds each document to the code.

- `docs/interfaces/harness.md`: the Harness contract, `run(call)`'s argument and result, and the fake harness's
  scripting keys (`FAKE_HARNESS_VERSION`).
- `docs/interfaces/record.md`: the Execution Record, the Epic Record and the State Database (`RECORD_SCHEMA_VERSION`,
  `stateDatabase.SCHEMA_VERSION`).
- `docs/interfaces/events.md`: the Action Event and each Lifecycle Event (`EVENT_SCHEMA_VERSION`).

Changing what any of these three specifies, outside their Reserved sections, needs a new ADR under `docs/adr/`. It
also needs a version bump of the constant it names when a shape, or what a field means, changes. Correcting a
description to match what the code already does needs neither; the PR says so. A Reserved shape lands in the ticket its
entry names, inside the field it names.

- `docs/interfaces/problems.md`: the validator's Problem codes, under the promise it states instead: a code keeps its
  meaning; adding one needs no ADR; renaming or removing one, or changing what it means, needs a new ADR.

## Architecture

New and changed code moves gg toward deep modules: a lot of behaviour behind a small interface, so callers get
leverage and a change lands in one place (locality).

- One domain concept, one module. What gg knows about a GLOSSARY.md concept (its types, its rules, how it is made, read
  and resumed) lives in the module named for it, so adding a kind or changing a rule is a one-module edit. A list of
  names that other modules match against means the concept is scattered, as the Effects were before #355 gathered each
  into one module in `lib/effects/`, ending `REMOTE_ACTIONS` and an `if (effect === …)` chain.
- The interface is the test surface (`docs/testing.md` rule 2). When reaching one rule takes a golden Flow, the rule
  sits behind the wrong interface.
- The deletion test: a module whose deletion would only move its code into one caller is a pass-through, so fold it in.
  A module whose deletion would copy its code into several callers earns its place.
- The lint caps (400 lines a file, 60 a function) split a module along a seam inside it, into a module only it imports,
  so the concept keeps one owner.
- A check that judges a value gives its typed value; nothing judges it again. A second judgment that restates a check,
  such as a type guard over what a check accepted, has no behaviour of its own to test, so its coverage never closes
  (#391).

## Conventions

- TypeScript ESM on Node 26 LTS (26.13 or later, where `node:sqlite` loads without a warning; ADR 0020), must run on
  stock Node on native Windows. npm dependencies are allowed when they earn their place; prefer node
  built-ins. Never adopt an agentic workflow framework (ADR 0001).
- Node's type stripping runs the sources, with no build step (ADR 0018): every code file is `.ts`, and
  `test/unit/layout.test.ts` fails on any other. The one JavaScript file is `eslint.config.mjs`, since ESLint 10.14
  loads a `.ts` config only through the optional `jiti` package or an unstable flag. Erasable syntax only (no enums,
  namespaces or parameter properties). The strict ESLint rules apply to every file.
- Must work on native Windows: spawn real executables without a shell, forward-slash-safe paths.
- Red flag: code that reads another program's command language (a shell command, say) to decide what is safe. Ask the
  owner before writing it; the options include what that program already checks itself, shown by a run (#735).
- Tests must not call the real `claude`, `codex` or `gh`, or touch GitHub. Which tests run on a fake and which on real
  git is `docs/testing.md`'s (Test doubles, and the `test/e2e/` row of Layout and stages).
- Codex output schemas are strict: every property required, `additionalProperties: false`.
- Comments only for the non-obvious why. A comment that carries a spec code starts with a plain-language clause and
  puts the code after it: `// A Hold needs an Await Label (R11f)`. Codes resolve in `docs/requests/node-harness-dag.md`
  and in `docs/research/user-defined-procedures-decisions.md` and its siblings.
- Names: a domain concept takes its full GLOSSARY.md term in camelCase (`executionRecord`, not `rec`; `actionIdentity`,
  not `at`). Single letters only within about 10 lines of scope, except `t`, `node:test`'s test context, in tests only.
  Abbreviations only from `id`, `url`, `sha`, `err`,
  `gh`, `pr`, `json` and `ms`: spell out `ctx`, `opts`, `cfg`, `res`, `out`, `dir` and the like. Types are PascalCase,
  other identifiers camelCase (module constants may be CONSTANT_CASE), exports named, never default (ESLint); a file is
  lowercase words joined by hyphens, named for the concept it owns or its job, never `utils` or `helpers` (`test/unit/layout.test.ts`).
- A thrown class ends its name in `Error` and sets `name` to it (`name = 'CrashError';`). ESLint's `gg/thrown-class`
  checks both.
- `null` means deliberately empty in anything persisted or emitted; `undefined` means not given. Use `== null` only to
  test for either. In a configuration file, `null` is never a value: the validator reports it (`null-value`). A missing
  key is optional or `required-key-missing`: each source is read whole, and nothing is inherited (ADR 0022).
- Saved data is JSON by type and at run time: the Execution and Epic Record rows, the Pinned Configuration, an Event and
  the Run directory's `flow.json` serialize through `jsonValue.text` (`lib/json-value.ts`), never `JSON.stringify`. A
  saved field is typed by what gg builds, or as `JsonValue` when it was parsed (configuration, a Structured Response, a
  Harness's output); `unknown` there fails tsc at the save (#342).
- Seams: the deps (`gh`, `git`, `exec`, `locks`, `database`, `clock`, and `integrity` built from git and locks) are
  built once in `bin/gg.ts` and passed down as one `deps` key typed `Deps` (ADR 0019): `run.runTarget` takes it and
  passes it on to `interpreter.runExecution`. `database` is every read and write a Run makes to the State Database
  (#367): the record rows with their write-ahead log, the Event append and reads, Pinned Configurations, Check results,
  and the other Tickets' Activity the Integrity Assertions read, which their caller passes them. New code takes what it
  needs from its caller as a parameter; ESLint fails a module-level `let` or an exported `set*` function. A new key in
  `Deps` needs a second adapter beside the real one: the double `docs/testing.md` (Test doubles) lists for it, held to
  the real module by a contract suite where the boundary allows one.

## Layout

The table in [docs/layout.md](docs/layout.md) gives each module and its responsibility. Every file under `lib/` needs a
row there, its own or that of a directory above it (`test/unit/layout.test.ts`).

## Misleading areas

- The stubs marked in `docs/layout.md`: `plan`, `publish`, `trace` and `stats` print "not implemented", as do the
  `gg work` verbs other than `abandon`, `approve`, `done`, `restore`, `resume` and `withdraw`.
- `gg init` writes `test/fixtures/example/`, the example the tests run, so the fixture is shipped content: a change to it
  changes what a new repository gets. `test/fixtures/shipped-flow/` keeps the Flow the defaults shipped until #121 for
  the golden traces; gg ships no Flow now.
- `.agents/feature-flow/` belongs to feature-flow until #97; it is not gg's configuration.
- `git.ts`, `locks.ts` and `lib/state-database/index.ts` also export the functions of their real instance, for callers
  that take no seam (`gg doctor`, `gg init`, `gg work abandon`, `gg work restore`, `gg ask-session`, contract suites,
  helper processes); `record.ts` and `event-read.ts` re-export its record and Event reads and writes for them. Code on
  a Run's path uses the deps it was passed instead, which `test/unit/state-database.test.ts` holds.

## Examples to copy

- A new module: `lib/paths.ts` (one concept, a why-comment per rule) and `scripts/run-suite.ts` (a closed set of
  inputs, a usage error that prints the usage).
- A module split along a seam inside it: `lib/rules.ts` with `lib/rule-domain.ts`, which only it imports.
- Options objects in place of positional flags: `sideEffect.sideEffect` (`lib/effects/side-effect.ts`), `attempt.run` and `attempt.effectAction` (`lib/attempt.ts`).
- A long function cut into named steps: `lib/interpreter.ts`, with `lib/visit-runner.ts`.
- A new unit test: `test/unit/record.test.ts` and `test/unit/interpreter.retry.test.ts` (one behaviour per case,
  named for it, state asserted, the inputs that matter visible in the case).
- A contract suite and its fake: `test/contract/git/git.test.ts` and `test/support/fake-git.ts`.
- A fake typed against the interface it stands in for: `test/support/fake-git.ts` (lib/git.ts's `Git`) and
  `test/support/fake-gh.ts` (lib/github.ts's transport).

## Tests

Test design (rules, doubles, sizes, layout and stages) follows `docs/testing.md`; the conventions below cover files.

- Every test lives in the layout of `docs/testing.md` for its size: `test/unit/` (small: one process, no child
  process, no real git, no timers), `test/contract/<boundary>/` (one suite per external boundary) or `test/e2e/` (the
  full runs and the real-git wiring). `test/unit/layout.test.ts` checks `test/unit/`.
- A module's tests of one size go in `<directory>/<module>.test.ts`. A large module may also have area files
  `<directory>/<module>.<area>.test.ts`; new tests for it still go in `<directory>/<module>.test.ts`. node runs files in
  parallel but a file's tests serially, so once a file's serial time passes about 3 minutes, move tests out of it to an
  area file.
- Tests import modules as namespaces (`import * as record from '../../lib/record.ts'`) and call `record.fn()`, so each
  call names its module, and in a focused `node --test` run, which strips types unchecked, a missing export fails inside
  the case. ESLint enforces it, for a test file's type imports too.
- A test for a module that does not exist yet imports a stub module: its exports with their final signatures, each
  returning a wrong value.
- Ported test files follow the port rule above and rewrite static named imports to namespace imports.
- A fake's contract suite lives under `test/contract/<boundary>/` and runs its cases against the real module and the fake;
  `lib/git.ts`'s is `test/contract/git/`.
- Fixtures live under `test/fixtures/` as JSON or text.
- Shared helpers live under `test/support/`, one helper per job, each file named for that job and never for the lib
  module it serves (`test/unit/layout.test.ts`). A fixture builder says whether it runs the Execution:
  `golden.fixture`, `greenFixture`, `reviewFixture` and the run fixture build one; `runFirstVisit` and
  `runReviewFlow` run it. A case asks for real git by name (`git: 'real'`); real integrity alone runs over the fake
  git.
- Spawn `process.execPath` directly, never a shell.

## Commands

- setup: `npm ci`
- test: `node scripts/run-suite.ts` (`npm test` is the same)
- fast stage: `node scripts/run-suite.ts fast [boundary ...]` runs `test/unit/` and the named `test/contract/` suites
- test-changed: `node scripts/run-suite.ts changed` (the changed stage) runs `test/unit/` and each test file the branch changed since its merge base with `origin/<baseBranch>`
- test-file: `node --test --test-timeout=180000`, followed by file paths, runs those test files and no check before them
- check stage: `node scripts/run-suite.ts check` runs the format check, lint and the type check, and no tests
- coverage stage: `node scripts/run-suite.ts coverage` holds unit coverage at or above the fixed floor `COVERAGE_FLOOR` in `scripts/run-suite.ts`
- ci: `node scripts/ci-gate.ts --workflow ci --dispatch-after 5 --find-cap 20 --poll 1 --unstable-wait 20 --deadline 28` is the CI gate, which gg runs before QA, at publish and once the PR is ready
- guide-links: `node scripts/guide-links.ts list` prints the Markdown lines that make the changed files the PR's reading guide names links, which gg runs before its writer
- lint: `node node_modules/eslint/bin/eslint.js .`
- typecheck: `node node_modules/typescript/bin/tsc -p tsconfig.json`
- format: `node node_modules/prettier/bin/prettier.cjs --check .` (`--write` in place of `--check` fixes the format)

Run `npm ci` once in a new checkout or worktree: every stage runs the format check, lint and the type check before its
tests, and stops at the first failure.

gg reads Declared Commands from `.agents/gg/gg.json` (ADR 0013). This section stays, equal to it, for feature-flow
until the cutover (grey-goo-ri issue #97).
