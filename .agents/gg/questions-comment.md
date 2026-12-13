### gg: questions before red

{{inputs.questions.summary}}
{{#inputs.questions.questions}}

#### {{id}} - {{text}}

| | {{#options}}{{id}} | {{/options}}
| --- | {{#options}}--- | {{/options}}
| Why | {{#options}}{{why}} | {{/options}}
| How | {{#options}}{{text}} | {{/options}}
| Benefit | {{#options}}{{benefit}} | {{/options}}
| Cost | {{#options}}{{cost}} | {{/options}}
| Probe | {{#options}}{{probe}} | {{/options}}

Recommended: {{recommendation}}

Evidence: {{evidence}}

Alternatives searched: {{alternatives}}
{{/inputs.questions.questions}}
{{#inputs.questions.settled.length}}

Settled so far:
{{/inputs.questions.settled.length}}
{{#inputs.questions.settled}}
- {{id}} - {{question}}: {{choice}} (owner: "{{answer}}")
{{/inputs.questions.settled}}

Answer by question id (`Q1: A`) with `answered`, which takes your answers back to clarify, or with `replan`, to have
the Ticket rewritten.

{{marker}}
