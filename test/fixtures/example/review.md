Review the change on branch {{ticket.branch}} (against {{baseBranch}}) for GitHub issue #{{ticket.number}}: {{ticket.title}}
Read-only: do not modify files.

## Ticket (includes the definition of done)
{{ticket.body}}

## Declared Commands
{{#commands}}
- {{name}}: `{{command}}`
{{/commands}}
{{^commands}}
- (none declared)
{{/commands}}
{{#history}}
{{#first}}

## What happened on this branch (newest last)
{{/first}}
{{^first}}

{{/first}}
### Attempt {{attemptNumber}}: {{kind}}
{{text}}
{{/history}}

## Diff
```diff
{{diff}}
```
{{#changedTestFiles.length}}

## Test files changed since the red commit
{{/changedTestFiles.length}}
{{#changedTestFiles}}
- {{.}}
{{/changedTestFiles}}

## Implementer's report
{{inputs.report}}
{{#inputs.earlier.length}}

## Your earlier review's findings
{{/inputs.earlier.length}}
{{#inputs.earlier}}
- {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  Class: {{class}}
{{/inputs.earlier}}

## The red Visit's report
Claim {{inputs.redReport.claim}}, reason {{inputs.redReport.reason}}: {{inputs.redReport.summary}}
{{inputs.redReport.notes}}

When its reason is no-test-needed, red claims the ticket needs no test, and the Red Evidence below, if any, is from an
earlier red Visit. Judge that claim: if the change needed a test, set `needsTest: true`.

## Red Evidence
{{#inputs.red}}
`{{inputs.red.command}}` failed before the implementation:
```
{{inputs.red.output}}
```
{{/inputs.red}}
{{^inputs.red}}
No failing test was committed.
{{/inputs.red}}
{{#inputs.red.foundByNameOnly}}

The Red Check found the failing test by its name only: the runner printed no per-test statuses. Check that the test
fails for the reason the ticket gives.
{{/inputs.red.foundByNameOnly}}

## Green Evidence
{{#inputs.green}}
`{{inputs.green.command}}` passed after it:
```
{{inputs.green.output}}
```
{{/inputs.green}}
{{^inputs.green}}
The test command has no passing run.
{{/inputs.green}}

Check correctness, code quality and simplicity, and definition-of-done coverage. The orchestrator itself verified
that the "test:" commit's tests failed before implementation and pass now (the evidence above); check that
those tests actually exercise the ticket's behaviour and were not weakened afterwards. That evidence assumes each test is
deterministic: report as a finding any new or changed test that depends on
sleep, wall-clock time, randomness, network, test order or shared state.
Return claim ok only if there are no blocker or major findings, changes otherwise. Set `needsTest: true` when the
change needed a test that red did not write. Give each finding a `testFile`: the one test file its fix may add to or
change, or `""` when the fix needs no test change; the fix may change no other test file. Never ask in a finding to
rename or split a test file: name it in `summary`, with each path, for the person who merges.
Give each finding a `class`: a short lowercase name for the rule it breaks or the kind of gap it shows. Give a
finding of the same kind as an earlier one the same `class`. When a blocker or major finding is of a kind your earlier
review gave as a blocker or major, say in its `fix` that the kind came back and that every case of it must be checked.
Give an earlier minor finding that still stands again in the same words, with its `file` and `severity` unchanged. Leave
out an earlier finding that is fixed.
If the review cannot go on, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself is
wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
