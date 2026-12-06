# Testing

How gg's tests are designed: the rules a test follows, which test doubles it may use, what size it is, and where
it lives and runs. AGENTS.md's Tests section holds the file conventions; this document holds the design. A ticket
that adds or changes tests follows both.

Owner decisions of 2026-10-24 and 2026-10-25, from the suite-speed work behind grey-goo-ri PR #141 and the research
under [Sources](#sources), and the owner's decisions D1-D5 on the #145 audit
([grey-goo-ri issue #145, comment of 2026-10-25](https://github.com/jamsethoth/grey-goo-ri/issues/145#issuecomment-6406602493)).
The test seams in `lib/` for the clock, failure injection and fs are grey-goo-ri issue #153, passed down from the
entry point since #199 (ADR 0019).

## Rules for a test

1. **Tests are deterministic.** The same tree and command give the same result
   (`docs/research/user-defined-procedures-decisions.md`, J1-J3). A failure that does not reproduce is a defect in
   the test or the environment, diagnosed and fixed at its root, never re-run past. A failing run, local or in CI, is
   classified before anything else: caused by the change and fixed, a defect elsewhere and ticketed with its log, or the
   environment, with the evidence. A re-run gathers evidence, and its pass does not clear the failure (#285). A test
   waits on the event it
   asserts on (a PID file written, a lock taken, a run settled), never on a fixed duration; a wait may be bounded
   only by the case timeout (#143, #600). Time-dependent logic takes the injected clock (`{ now, sleep }`), not the
   wall clock. Five cases measure real time, recorded as exceptions because their subject is real time across
   processes, or in two a regular expression's own running time, which no injected clock reaches. None compares one
   process's clock with another's: two processes' `Date.now()` can disagree by a millisecond on Windows, so an order
   between processes is shown causally, by what one saw of the other's writes (#260):
   - `test/contract/sqlite/record.test.ts`, `a save waits out another process that holds the write lock for longer
     than 5 s`: a save waiting past the 5 s busy timeout ADR 0015 replaced is the behaviour. Its clock starts before
     the holder is spawned, so the holder's whole 8 s lock falls inside it however late the case sees the lock taken.
   - `test/contract/exec/exec.job.test.ts`, `runShell: when the job cannot be set up, a slow taskkill still takes down
     the process tree`: its taskkill takes 31 s, longer than the 30 s ceiling `runShell` once had, to show no ceiling
     is left.
   - `test/contract/exec/exec.timeout.test.ts`, `runShell timeout kills an orphan its watcher listed, however slowly ps
     answers`: its `ps` answers after 2 s and then 5 s, past the 1.5 s listing budget and the 2 s start-time
     tolerance `runShell` once had (POSIX only).
   - `test/unit/cli-recording.test.ts`, `a one-letter username's many occurrences with no address after them are
     redacted at once`: a synchronous regular expression blocks the timer a test timeout runs on, so the case bounds
     the redaction at 1 s after it returns (measured worst under 1 ms), and a return of the backtracking #480 fixed
     fails it by name in seconds instead of hanging the file.
   - `test/unit/codex-skills.test.ts`, `a long commented policy block is read at once`: the same bound on the regular
     expression that reads whether a skill is request-only, over 22 comment lines (measured under 2 ms at 20), so a
     return of the overlapping form #481 F24 replaced fails it by name in about 11 s.
2. **Test behaviour through the public interface.** Call a module's exports (the namespace import of AGENTS.md
   Tests), not its private helpers or internal shapes. A refactor that keeps behaviour must not break a test.
3. **Assert state, not interactions.** Check the result (the record, the events, the worktree, the labels), not
   which calls were made in which order. Assert on a call only when the call is the behaviour, such as a GitHub
   write that must happen exactly once.
4. **One behaviour per case, named for it.** The name says what happens and what follows: `a failed save ends the
   record`, not `test saveRetry`. Several asserts are fine when they state one behaviour.
5. **Straight-line test code.** No loops, branches or computed expectations in a case; write the expected value
   out. DAMP over DRY, with the line drawn here: the inputs and expected values that make a case different stay in
   the case; setup unrelated to the case's subject (fixtures, record seeding, transport wrappers) lives in
   `test/support/`, and a setup block that appears in three or more cases moves there. A shared helper sets up or
   checks one conceptual thing.
6. **Clear failures.** A failing assert says what was expected, what happened, and the inputs that matter.
7. **Tests change only when behaviour does.** A test edited by a refactor is a sign it tested implementation
   detail; fix the test's coupling, not just its expectation.
8. **Each case cleans up after itself.** It ends every run it started and removes its temp directories. A fake reaches
   a run only through the options the case passes (the seams below), so no fake outlives its case. On Windows the
   [census](#the-census) fails a stage that leaves a process behind, and on every platform the
   [temp census](#the-temp-census) fails one that leaves anything in its temp directory.
9. **No duplicated coverage.** A behaviour is asserted at the lowest size that can show it. A larger test covers
   what only it can show (the wiring, the real system), not the same branch again.

## Test doubles

Prefer, in this order:

1. **The real implementation**, when it is fast, deterministic and has simple dependencies: pure modules, value
   types, in-process code.
2. **A fake**: a small working model of a collaborator, with its own state. Tests assert the state it ends in.
3. **A stub** returning fixed answers, for a single case's edge (a failure, an odd response).
4. **An interaction mock** that checks calls, only when the call is the behaviour (rule 3). No mocking framework
   and no module replacement (`jest.mock`-style): they tie tests to which file imports what.

Rules for fakes:

- **Double only interfaces gg owns.** An external system (git, `gh`, `claude`, `codex`, SQLite, the OS process
  table) is reached through one gg module, and a double replaces that module, never the external tool's command
  lines or output formats ("only mock types you own").
- **A fake is owned beside the module it replaces** and changes with it.
- **A fake passes the same contract suite as the real module**, so it cannot drift. A behaviour the fake cannot
  model faithfully is not faked; its callers' tests stay on the real module.

gg's doubles:

| Double | Replaces | Contract |
| --- | --- | --- |
| `test/support/fake-harness.ts` | the Claude Code and Codex harnesses | `test/contract/harness/` |
| `fakeGh` (`test/support/fake-gh.ts`), passed as `github.createGh(fake.gh)` | the `gh` transport | none: gh is never run in tests |
| `addSuite` (`test/support/add-suite.ts`), the `runShell` the fixtures pass, returning red or green output | running the suite | none: `test/contract/exec/` covers the real `runShell` |
| the injected clock and `crashAt` points | time and crashes | not needed: no external system |
| fake integrity (#140), `test/support/fake-integrity.ts` | integrity snapshots; its untracked files and Test Immutability are lib's own over the fake git | `test/contract/integrity/` (#218) |
| fake git (#144), `test/support/fake-git.ts` | `lib/git.ts` | `test/contract/git/` (#144) |

#144 kept both integrities: the fake one for tests whose subject is not git behaviour, because it is faster, and
the real one over real git for tests whose subject is git behaviour, because it is what they check. The third option,
the real integrity over the fake git, was measured slower (221 s against 181 s) and failed three cases on ignored
Protected Files, which the fake git's ignore model does not cover (grey-goo-ri PR #152). It still serves a case that
needs the real integrity (its busy flags, generations, repo lock waits or Test Immutability) but not git, with no
ignored Protected File: the concurrent Runs of `test/e2e/run.concurrency.test.ts`, the queued writes of
`test/e2e/interpreter.retry.test.ts` and the moved immutability baselines of `test/e2e/interpreter.fix.test.ts` use
it, since over real git their snapshots' git processes took them up to 444 s under a full suite run (#187).

The seams `lib/` offers a test (#153), in place of fixed waits, patched built-in modules and SQL triggers. Each is a
dependency `bin/gg.ts` builds once and passes down in one `deps` key, which `run.runTarget` takes and passes on to
`interpreter.runExecution` (ADR 0019), or a factory option of the module that owns it; a test passes its own in the
options it builds, so none outlives the case:

| Seam | What a test does with it |
| --- | --- |
| the `clock` option (`{ now, sleep, every }`; `golden.fixture`'s `clock.beat()`) | moves time, records backoffs, fires a heartbeat |
| the `gh` option, `github.createGh(transport)` | answers and records every gh call (`fakeGh`), or fails a chosen one (`ghThrough`) |
| `bin/gg.ts`'s `main(argv, gh)`, which `test/support/gg-over-fake-gh.ts` runs | spawns the gg CLI over the fake gh, so a command that reads GitHub runs no real gh (#372) |
| the `git` option; `git.createGit({ sleep })` | runs over the fake git; records runGit's index.lock waits |
| the `locks` option, `locks.createLocks({ clock, wrapAttempt })` | times every lock wait, the 60 s default and the 600 s repo-lock waits included; sees a lock attempt, or contends it (`contendRepoLock`) |
| the `database` option, `stateDatabase.createStateDatabase({ beforeSave, beforeAppend })` (`caseDatabase(t)`, with `onSave`, `failSaves` and `failAppends`, in `test/support/case-database.ts`), or the database spread with one read replaced | sees or fails a chosen save or Event insert, or substitutes a read |
| the `integrity` option; `integrity.createIntegrity(git, fs, locks)` (`crashFs`, `test/support/crash-fs.ts`) | runs the fake integrity; crashes a restore's write |
| the `exec` option | answers the suite's command with red or green output; says whether a held call's processes are gone (`cleanupConfirmed`) |
| `exec.runShell`'s `testHooks` option: `timers`, `onWatch`, `signal` and the rest | moves the timeout clock; sees which descendants the POSIX watcher has listed |
| `exec.launch`'s `testHooks` option: `clock` (`{ now, setTimeout, clearTimeout }`) and `signal` | moves the stall and wall clocks, so a stall rule is checked with no real-time margin (#531 D2 B); holds them until the process the case checks has started |
| `exec.createExec({ kernel32 })` | runs Windows commands with no `node:ffi` (`null`) or with kernel32 calls that fail |

## Test sizes

A test's size is set by what it touches, not by what it is called (Google's test sizes):

| Size | May | gg examples |
| --- | --- | --- |
| **Small** (unit) | run in one process; no child processes, no real git, no sleeping or wall-clock timers; read checked-in repository files; write only in a temp directory the case creates and removes, the State Database included | Flow validation, rule tables, routing, retries, bounds, records over fakes, a Run over the fake git |
| **Medium** (contract, integration) | spawn processes and use the local disk and localhost | real git in temp repositories, `runShell` process trees, lock contention between processes |
| **Large** (end-to-end) | the whole of gg against real systems | a full `gg run` over real git and the fakes of remote services |

A small test may use the disk because gg's State Database and worktrees live there and an in-memory replacement would be
new `lib/` code for no change in what the test shows (#145, D1). What makes a test slow or flaky is a child process,
real git or a timer, and those are what small excludes.

Tests must not call the real `claude`, `codex` or `gh`, or touch GitHub (AGENTS.md Conventions), so gg has no test
that leaves the machine. Aim for most tests small; a medium test exists to show a boundary or the wiring, not logic.

## Layout and stages

| Directory | Holds | Size |
| --- | --- | --- |
| `test/unit/` | logic over fakes | small |
| `test/contract/<boundary>/` | one narrow suite per external boundary (`git`, `harness`, `integrity`, `sqlite`, `exec`), run against the real module and its fake, or against the real system where there is no fake | medium |
| `test/e2e/` | the full runs and the git-behaviour wiring: the golden traces that run on real git (those over the fakes are in `test/unit/`), and the interpreter, Run and Reconciliation cases whose subject is real git (integrity rollback, admission's dirty, conflict and branch checks, crash and resume, the repo lock), the Runs over the fake git that the real integrity or a lock-holding process makes medium (`run.concurrency`'s attribution and repo-lock Runs, `interpreter.retry`'s queued writes, `interpreter.fix`'s moved baselines), and the `gg` CLI | medium or large |
| `test/support/`, `test/fixtures/` | helpers, fakes and data | |

`test/contract/harness/` spawns nothing, so by what it touches it is small, yet it stays a contract suite (#212). It is
the fake harness's contract (see Test doubles): the cases every Harness must pass, which the fake runs today and the
Claude Code and Codex Harnesses run once they are built. Kept with the other boundaries, the fake and the modules it
stands in for are checked in one place, and `fast harness` selects it after a change to either.

A file is named `<module>.test.ts` in the directory its size puts it in, with area files `<module>.<area>.test.ts`
as before. A module whose cases have different sizes has a file in each directory under the same name: the small cases
of `run.branches` are in `test/unit/run.branches.test.ts` and its real-git cases in `test/e2e/run.branches.test.ts`.
`test/unit/layout.test.ts` checks that no file under `test/unit/` imports `node:child_process`, `lib/exec.ts` or
`lib/git.ts`, asks for real git, uses a timer, or calls a support helper that spawns.

That check reads source text, so it misses a spawn it has no pattern for: a support helper imported and called bare
(`sh(...)` rather than `gitShell.sh(...)`), a new support helper that spawns, or a lib function reached without its fake.
A slip costs speed, not coverage: the full stage still runs the case, and the fast stage's wall time shows the
regression. A new support helper that spawns is added to the check's list in the same change.

Five stages, ordered by speed:

| Stage | Runs | When |
| --- | --- | --- |
| **Check** | `prettier --check`, ESLint and `tsc` (ADR 0018), and no tests: `node scripts/run-suite.ts check` (ADR 0016) | in CI as its own `check` job beside the suite jobs, so a format, lint or type error shows on its own |
| **Fast** | `prettier --check`, ESLint and `tsc` (ADR 0018), then `test/unit/`, plus the contract suite of each boundary whose module, fake or cases changed: `node scripts/run-suite.ts fast [boundary ...]` (ADR 0016) | every change: the inner loop for people and agents' fix rounds |
| **Changed** | `prettier --check`, ESLint and `tsc`, then `test/unit/`, plus each test file under `test/unit/`, `test/contract/` or `test/e2e/` the branch changed since its merge base with `origin/<baseBranch>` (`baseBranch` from `.agents/gg/gg.json`, else `main`), committed, staged, unstaged or untracked, and not deleted: `node scripts/run-suite.ts changed` (ADR 0016, amended) | a Flow's test Checks, which run the tests a step changed and leave the rest to CI at publish |
| **Full** | `prettier --check`, ESLint and `tsc`, then every test: `node scripts/run-suite.ts` | before a PR is marked ready, and in CI on every PR |
| **Coverage** | `test/unit/` with coverage of the unit-testable `lib/`, held at or above a fixed floor: `node scripts/run-suite.ts coverage` (ADR 0016, amended) | in CI as its own `coverage (<os>)` job on each platform, beside the suite jobs |

The coverage stage runs in one process (`--test-isolation=none`), so its figures do not depend on the order node reads
coverage files in, and a test that ends the process fails the stage; the other stages keep a process per file (ADR 0016,
amended). Like the full, fast and changed stages, it takes the [temp census](#the-temp-census). The
coverage stage fails when the line or function coverage of `lib/` under `test/unit/` is below the fixed floor
`COVERAGE_FLOOR` in `scripts/run-suite.ts`, the same on every platform. The floor is raised by hand, in a PR of its own
when the measured figures have moved well above it; nothing is recorded per change, so open PRs do not conflict on it.
Coverage can fall between the measured figure and the floor without failing. The
measured set is what a small test can reach: `lib/`
without `lib/exec.ts`, `lib/command-shim.ts`, `lib/launch-clock.ts`, `lib/containment-probe.ts`, `lib/git.ts`, `lib/git-temp-index.ts`, `lib/git-default-branch.ts`, `lib/process-tree.ts`, `lib/containment.ts`, `lib/process-list.ts` and `lib/containment-gate.ts`, whose contract suites cover
them, and without the `bin/gg.ts` entry point that wires them. Command Cleanup's decisions, which processes a command
left and what is done with each, are measured: they live in `lib/command-cleanup.ts`, not in `lib/process-tree.ts` or
`lib/containment.ts`. A module no unit test loads still counts, at zero. The spec reporter prints each file's lines,
branches and functions, so the uncovered line numbers are in the stage's output.

The full stage always runs every contract suite, even when no boundary file changed. A contract also depends on
things outside the repository, such as the installed git, Node, Windows behaviour or the CI image, and the
end-to-end tests check the wiring between real modules, which no single contract shows. grey-goo-ri issue #136
(`database is locked` under load) was this kind of failure. When the environment changes (a new git, Node or
runner image), run the full stage.

### Git config

The launcher runs every stage with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`, in place of any the caller
set, so a test's real git reads no global or system config file (#300). Git still reads its default `ignore` and
`attributes` files under `$XDG_CONFIG_HOME/git/` (`~/.config/git/`), which take no config to find. Before, a
developer's global `commit.gpgsign=true` with no key to sign with failed 46 cases of `fast git`, each on a commit, and a
global `core.fsmonitor=true` started git's daemon in each repository a test ran `git status` in. That daemon ends when
its repository is removed, so only one that outlives its case reaches the census, as in #290's probe. Git for Windows'
system config is no neutral default either: it sets `core.autocrlf=true`, so the same test would see CRLF on one machine
and LF on another.
With no global identity to fall back on, a helper that commits sets `user.name` and `user.email` in its own repository.
`gg` itself still reads the user's config: the two variables are the launcher's alone. Git for Windows reads `/dev/null`
as its null device and refuses node's `os.devNull`.

A focused `node --test` run is not a stage, so its git reads the developer's config; set the two variables to run it as a
stage does.

### Priority

The launcher lowers its priority before any step starts, and every step it spawns inherits it: Windows' idle class
(`PRIORITY_LOW`), nice 10 elsewhere (`PRIORITY_BELOW_NORMAL`). It never raises a stage's steps, so a launcher started
lower runs them there, and one the system refuses runs them at its caller's priority and says so. Its census alone runs
at normal priority, whatever the launcher started at (The census, below). `test/e2e/run-suite.test.ts` checks the
class on Windows alone: elsewhere a case cannot raise itself back to normal to start the launcher from there.

At normal priority a stage's test processes, up to twelve, ran as background work, and on the machine a WPR trace
recorded (a hybrid i7-12700K on Windows 11) Windows kept them on the efficient cores: they filled those cores while the
performance cores sat idle, and another app's background thread at priority 4, which the desktop compositor was waiting
on, sat ready for seconds behind them, freezing the whole screen until Windows' starvation boost ran it. Which cores
background work gets depends on the power plan and QoS, so another machine may not show it. A normal thread of the idle
class has base priority 4, the same, so a stage's threads take turns with such threads; below-normal would give them
base priority 6, still ahead, and leave the freeze. That evidence is Windows' alone, so elsewhere the launcher takes the
milder nice 10: on Linux a nice-10 thread gets about a tenth of a core it shares with a nice-0 thread, where nice 19
would give it under 2%.

The idle class alone did not end the freezes. With up to twelve files at once, a full stage beside a check left 170 to
230 threads ready on that machine's four efficient cores, and freezes of 0.6 to 2.3 s came back: taking turns at
priority 4 behind that queue still kept the compositor's thread waiting, and the starvation boost lifts only a few
starved threads each pass. So off CI a stage runs at most four test files at once (`CI` unset); CI keeps up to twelve,
one fewer than its cores. Four at once cost the full suite about 100 s on a 20-core machine, 440 s against 339 s at
twelve (grey-goo-ri issue #143).

The cost is time on a busy machine. At the idle class a stage's thread runs only when no thread at normal priority wants
its core, or once Windows' starvation boost runs it after about 4 s of waiting. Two fixed 5 s clocks no longer depend on
prompt scheduling (#594): the launch stall clock's cases move their own clock, and the census settles at normal
priority. The other real-time cases rule 1 lists still can.

The suite must survive normal-priority work on up to three quarters of the cores while it runs at the idle class, and
every case takes the one 15-minute case timeout, `CASE_TIMEOUT_MS` in `test/support/case-timeout.ts`, which every suite
stage that runs tests passes to node as `--test-timeout` (#600). Lint fails a `timeout` written in the call of a case
or hook named test, it, describe, suite, before, after, beforeEach or afterEach, or `t.test`, `.skip`, `.todo`, `.only`;
a limit held in a variable, a spread or a built key, or a case function imported under another name, passes lint and
is left to review. A run the suite command does not start, such as a direct `node --test`, CI's diagnostic exec re-run
or a `node --test` a test starts itself, gives its cases no timeout. With 15 normal-priority busy loops on a 20-core
Windows 11 machine and six of the slowest contract files run at once at the idle class, none of the 15 cases measured
was cancelled, among them the Harness tests that start a process per call and the cases that wait on another process's
lock: the slowest took 30 s (19 s in an earlier run), a thirtieth of the limit, where the Harness tests take 2 to 7 s
idle. The limit stays under Windows CI's 30-minute suite job, so CI names a hung case there; the Linux suite job ends at
10 minutes, before the case timeout, so a hang that shows only on Linux ends that job without naming the test.

With every core busy, or all but one, the wait is not bounded, likely since each process a case starts or ends waits on
the starvation boost: 19 busy loops of 20 cancelled all 8 Harness tests measured at 15 minutes, one of them a case of
2.4 s idle run alone, and with 20 one concurrent save took 739 s. So a suite run beside work that fills every core can
cancel such cases without a hang. 16 to 18 busy loops, a whole stage (up to twelve files at once) at 15, and other core
counts are unmeasured.

### The census

A case passing does not show its processes ended, and a leftover that holds no pipe delays nothing, so a mistake in a
case's cleanup shows only if someone goes looking (#290). So the launcher runs the full, fast and changed stages inside a job
object it holds around itself (ADR 0016, amended), and when the tests end it looks in that job. A process still there has
5 s to go, since one a file's exit ended takes a moment to leave the listing. For those 5 s the launcher raises itself
and each process it lists to normal priority (node's `os.setPriority`, a refusal ignored): at the idle class, beside
normal-priority work, an ending process waited 56 s for the CPU its exit needs (#594). What remains is named with its command line
and ended, and the stage fails. A clean stage prints `census: no process left`. A stage with no job, on macOS and on
Linux until #289, or where `node:ffi` or the job is refused, prints `census did not run: <why>` and stands on its tests.

Only what this run started is in the job, so what another suite on the machine leaves behind cannot be reported here.
A process started while the names are being read is ended but not named; whatever started it is.

#285's two accepted gaps, a late detached process on the no-job path and a child that has not yet published its pid, get
no exception (owner, 2026-11-06). Forced, each reaches a census, and an exception by command line also hid a real leak. A
stage they fail is classified under rule 1 like any other.

Coverage has no process census. Its one process runs `test/unit/`, which may not reach process boundaries, so it has nothing to
find. The check stage runs no tests.

What it sees, on Windows (probes on #290):

- **A process a case started detached, and whatever descends from it:** seen. So are the descendants of a command on the
  no-job path, since `cmd.exe` is outside any job of its own there.
- **An attached child, and a job's members, `runShell`'s included:** not seen, because they do not outlive their test
  file. libuv holds each attached child in a kill-on-close job of the node process that spawned it, and a command's job
  nests inside that one. A job `runShell` keeps for a refused termination ends the same way. While they run they can
  hold their file open: the file then ends only when they do, up to `LIVES_MS`, and shows only as a slow file.
- **A child that asks to break away:** fails to start, since the launcher's job allows no breakaway (ADR 0030).
- **A packaged app's process:** not seen, since Windows creates it outside the caller's job (ADR 0030). It stays the
  case's own to end.
- **A process created through `Win32_Process.Create`, or started by a service on a test's behalf:** not seen, since
  neither joins the job ([Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)). Nothing
  in the suite was seen starting a process that way.
- **A detached process holding the test file's stdout:** not seen, because the runner waits for the pipe, so it has ended
  by the time the census looks. It too shows only as a slow file.
- **A console host:** never named, since it ends with the last process attached to it. A gated root's own is put in the
  job with it (#285, #564), and whatever keeps it alive is named.

The stages do not take `--test-force-exit`. It does not make a held file report anything on Windows: libuv's job ends
what held it when the file exits, so the census finds nothing there either. It takes the slow file away, which is the
only sign of that leak, and off Windows, where no census runs yet, it would leave those processes running with no sign at
all. #289 can look again, since an attached child outlives its parent on Linux.

### The temp census

A case that leaves a temp directory behind passes, and nothing else shows it: 327 `node-coverage-*` directories, one per
full run, built up in `%TEMP%` before anyone noticed (#377). So the full, fast, changed and coverage stages run every step with
`TEMP`, `TMP` and `TMPDIR` set to a directory of the launcher's own, `gg-stage-*` in the caller's temp directory, and
once the steps and the process census are done the launcher looks in it (#380). Whatever is there is named, the
directory is removed, and the stage fails. A clean stage prints `temp census: nothing left`. node's compile cache,
`node-compile-cache/`, is not counted: Prettier, ESLint and tsc keep it there on purpose. The coverage stage still holds
its figures after a failed temp census, since a test that ends its process early leaves node's own `node-coverage-*`
directory, and `coverage measured no lines` says why.

To inspect a failed case's temp directory, replace the `rmSync` in `test/support/temp-directory.ts` with a print of the
path for one focused `node --test` run of its file, outside a stage, whose temp census would remove it, then undo it.

The check stage runs no tests and takes no temp census.

It sees only what lands in the temp directory a step's node reads. A case that writes elsewhere, or a process that
outlives the stage and writes later, is not seen.

## Considered and deferred

- **Selecting tests by the import graph** (run only the medium tests whose imports reach a changed module).
  Deferred: Google and Meta select tests because they have millions; gg has under 100 test files, and after #140 and
  #144 the full stage is expected to take minutes. Revisit if the full stage stays slow after #145; CI still runs
  everything.
- **A runtime guard for `test/unit/`**: the launcher would `--import` a checked-in guard that makes every
  `node:child_process` function throw when the test file is under `test/unit/` (prototyped for PR #154). It would close
  the text check's gap above, but it adds launcher surface, an ADR 0016 amendment and a rules change for a gap that
  costs only fast-stage speed. Revisit if the fast stage slows down because a medium case got into `test/unit/`.
- **A naming rule alone** (`*.int.test.ts` beside unit files) for an early fast stage. Folded into #145, so files
  move once into the target layout instead of being renamed and then moved.
- **An npm git library** instead of the git CLI. Rejected (#144): no speed gain, or a second implementation of git
  that behaves differently from the git agents and humans use.
- **Staged Checks for repo owners' own Procedures** (a fast Check during fix rounds, the full suite before ready).
  A Procedures decision, not part of gg's own tests.

## Sources

- Google, *Software Engineering at Google*:
  [ch. 11 Testing Overview](https://abseil.io/resources/swe-book/html/ch11.html) (test sizes, the mix of sizes), [ch. 12 Unit Testing](https://abseil.io/resources/swe-book/html/ch12.html)
  (public APIs, state over interactions, behaviours, names, no logic, DAMP, unchanging tests),
  [ch. 13 Test Doubles](https://abseil.io/resources/swe-book/html/ch13.html) (real, then fakes, then stubs; contract
  tests for fakes), [ch. 23 Continuous Integration](https://abseil.io/resources/swe-book/html/ch23.html) (fast,
  reliable tests at presubmit, selection by dependency).
- Martin Fowler, [The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html) (stages
  by speed and scope, contract tests) and [IntegrationTest](https://martinfowler.com/bliki/IntegrationTest.html)
  (narrow over broad); [Mocks Aren't Stubs](https://martinfowler.com/articles/mocksArentStubs.html) (state versus
  interaction verification).
- Jez Humble, [Continuous Delivery patterns](https://continuousdelivery.com/implementing/patterns/) (a commit stage of
  a few minutes, broader tests after).
- Spotify, [Testing of Microservices](https://engineering.atspotify.com/2018/01/testing-of-microservices) (the
  honeycomb: integration tests over integrated tests).
- Steve Freeman and Nat Pryce, *Growing Object-Oriented Software, Guided by Tests* ("only mock types you own").
- Meta, [Predictive test selection](https://engineering.fb.com/developer-tools/predictive-test-selection/) and the
  [ICSE 2019 paper](https://arxiv.org/abs/1810.05286) (selection at scale, as an optimisation over a full run).
