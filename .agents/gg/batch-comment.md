### gg: decisions for the owner

The review and QA passed. These items are yours to decide before the PR is marked ready. Each has an id to answer by.
{{#inputs.findings.length}}

**Minor findings**
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.findings}}
{{#inputs.items.length}}

**Open questions**
{{/inputs.items.length}}
{{#inputs.items}}
- {{id}} {{kind}}: {{text}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.items}}
{{#inputs.choices.length}}

**Choices made, to keep or reverse**
{{/inputs.choices.length}}
{{#inputs.choices}}
- {{id}} choice: {{text}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.choices}}
{{#inputs.qaFindings.length}}

**Minor findings from QA**
{{/inputs.qaFindings.length}}
{{#inputs.qaFindings}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.qaFindings}}
{{#inputs.qaItems.length}}

**QA's questions for the owner**
{{/inputs.qaItems.length}}
{{#inputs.qaItems}}
- {{id}} {{kind}}: {{text}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.qaItems}}
{{#inputs.qaChoices.length}}

**Choices QA found the change made, to keep or reverse**
{{/inputs.qaChoices.length}}
{{#inputs.qaChoices}}
- {{id}} choice: {{text}}

  | | {{#options}}{{id}} | {{/options}}
  | --- | {{#options}}--- | {{/options}}
  | Why | {{#options}}{{why}} | {{/options}}
  | How | {{#options}}{{text}} | {{/options}}
  | Benefit | {{#options}}{{benefit}} | {{/options}}
  | Cost | {{#options}}{{cost}} | {{/options}}
  | Probe | {{#options}}{{probe}} | {{/options}}

  Recommended: {{recommendation}}

  Evidence: {{evidence}}
{{/inputs.qaChoices}}
{{#inputs.settled.length}}

**Settled since an earlier batch, with no answer needed**
{{/inputs.settled.length}}
{{#inputs.settled}}
- {{id}} {{state}}: {{text}} Why: {{why}}
{{/inputs.settled}}
{{#inputs.qaSettled.length}}

**Settled since an earlier batch by QA's check, with no answer needed**
{{/inputs.qaSettled.length}}
{{#inputs.qaSettled}}
- {{id}} {{state}}: {{text}} Why: {{why}}
{{/inputs.qaSettled}}

Reply in a comment below with one answer for each id, on this line: a finding takes fix or leave, a question your
answer, a choice keep or reverse.

`Reply:{{#inputs.findings}} {{id}} fix|leave;{{/inputs.findings}}{{#inputs.items}} {{id}} your answer;{{/inputs.items}}{{#inputs.choices}} {{id}} keep|reverse;{{/inputs.choices}}{{#inputs.qaFindings}} {{id}} fix|leave;{{/inputs.qaFindings}}{{#inputs.qaItems}} {{id}} your answer;{{/inputs.qaItems}}{{#inputs.qaChoices}} {{id}} keep|reverse;{{/inputs.qaChoices}}`

Answer with `apply`, to have the implementer apply your reply, or with `accept`, to publish as it is. With `apply`, a
reply that leaves out an id comes back to you.

{{marker}}
