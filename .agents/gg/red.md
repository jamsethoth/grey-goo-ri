RED VISIT for GitHub issue #{{ticket.number}}: {{ticket.title}}

You are on branch {{ticket.branch}}, created from {{baseBranch}}. Work only here.

## Ticket
{{ticket.body}}

## Declared Commands
{{#commands}}
- {{name}}: `{{command}}`
{{/commands}}
{{^commands}}
- (none declared)
{{/commands}}

## Rules
- Do not run git add, git commit, git push or gh: the orchestrator runs the tests, commits and handles GitHub.
- Run Declared Commands plainly, without command substitution or heredocs: they are permission-checked.
- Stay inside the ticket's scope.
{{#inputs.answers.settled.length}}

## Decided before red
The owner answered these questions about the ticket, in their words. Build on them; they override the ticket where
the two differ.
{{/inputs.answers.settled.length}}
{{#inputs.answers.settled}}
- {{id}} - {{question}}: {{choice}} (owner: "{{answer}}")
{{/inputs.answers.settled}}
{{#inputs.settled.length}}

## What the owner settled in a batch
Each finding or item of the review or QA that the owner decided, with the option they picked, if any, and their words;
`""` is a minor their reply left as it is. Build on them; they override the ticket where the two differ.
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{item}} (owner: "{{answer}}")
{{/inputs.settled}}
{{#history}}
{{#first}}

## Previous attempts on this branch (newest last)
{{/first}}
{{^first}}

{{/first}}
### Attempt {{attemptNumber}}: {{kind}}
{{text}}
{{/history}}
{{#inputs.findings.length}}

## Review findings
The reviewer asked for a test. Its findings:
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in {{file}}: {{issue}}
  Fix: {{fix}}
  `ownerDecides`: {{ownerDecides}}
  Evidence: {{evidence}}
{{/inputs.findings}}
{{#inputs.previous.diagnosis}}

## Why the implementing agent stopped
It stopped with reason {{inputs.previous.reason}}:

```
{{inputs.previous.diagnosis}}
```

If it is right, rewrite the test so that it tests what the ticket asks. If it is not, keep the test and say why in
"notes".
{{/inputs.previous.diagnosis}}

Write the failing tests that prove this ticket's definition of done (start from "Tests to write first").
Do NOT write any implementation code. Run the test command and confirm the new tests fail for the right reason.
Load the code under test inside each test, not at the top of the file, so each test fails by its own name.
{{#inputs.findings.length}}
Test the behaviour the findings above ask for too. Green then fixes each minor finding whose `ownerDecides` is `false`:
write a test for one only when its fix changes behaviour. Write none for a finding whose `ownerDecides` is `true` and
that the owner has not answered.
{{/inputs.findings.length}}
Return the Structured Response: claim ok with reason none; in "tests", the exact names of the failing tests you
wrote, as the test runner prints them; in "notes", why they fail.
If the ticket changes nothing a test can observe, claim blocked with reason no-test-needed and say why in "notes" and
"diagnosis"; the reviewer judges that claim.
If you cannot write the tests, claim blocked and say why in "diagnosis", with reason misscoped when the ticket itself
is wrong or contradictory, or needs-input or environment when something outside the ticket is missing.
