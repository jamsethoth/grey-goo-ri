### gg: decisions for the owner

The review and QA passed. These items are yours to decide before the PR is marked ready. Each has an id to answer by.
{{#inputs.findings.length}}

**Minor findings**
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}
  Proposed fix: {{fix}}
{{/inputs.findings}}
{{#inputs.items.length}}

**Open questions**
{{/inputs.items.length}}
{{#inputs.items}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.items}}
{{#inputs.choices.length}}

**Choices made, to keep or reverse**
{{/inputs.choices.length}}
{{#inputs.choices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
{{/inputs.choices}}
{{#inputs.qaFindings.length}}

**Minor findings from QA**
{{/inputs.qaFindings.length}}
{{#inputs.qaFindings}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}
  Proposed fix: {{fix}}
{{/inputs.qaFindings}}
{{#inputs.qaItems.length}}

**QA's questions for the owner**
{{/inputs.qaItems.length}}
{{#inputs.qaItems}}
- {{id}} {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.qaItems}}
{{#inputs.qaChoices.length}}

**Choices QA found the change made, to keep or reverse**
{{/inputs.qaChoices.length}}
{{#inputs.qaChoices}}
- {{id}} choice: {{text}}
  Evidence: {{evidence}}
{{/inputs.qaChoices}}

Reply in a comment below with one answer for each id, on this line: a finding takes fix or leave, a question your
answer, a choice keep or reverse.

`Reply:{{#inputs.findings}} {{id}} fix|leave;{{/inputs.findings}}{{#inputs.items}} {{id}} your answer;{{/inputs.items}}{{#inputs.choices}} {{id}} keep|reverse;{{/inputs.choices}}{{#inputs.qaFindings}} {{id}} fix|leave;{{/inputs.qaFindings}}{{#inputs.qaItems}} {{id}} your answer;{{/inputs.qaItems}}{{#inputs.qaChoices}} {{id}} keep|reverse;{{/inputs.qaChoices}}`

Then add a Decide Label as gg's request below says: apply to have the implementer apply your reply, accept to publish
as it is. With apply, a reply that names an id this batch lacks, or leaves one out, comes back to you.

{{marker}}
