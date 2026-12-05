### gg: questions before red

{{inputs.questions.summary}}
{{#inputs.questions.questions}}

#### {{id}} - {{text}}
{{#options}}
- **{{id}}**: {{text}}
{{/options}}

Recommended: {{recommendation}}

Evidence: {{evidence}}
{{/inputs.questions.questions}}
{{#inputs.questions.settled.length}}

Settled so far:
{{/inputs.questions.settled.length}}
{{#inputs.questions.settled}}
- {{id}}: {{answer}}
{{/inputs.questions.settled}}

Answer in a comment below, by question id (`Q1: A`), then add a Decide Label as gg's request below says.

{{marker}}
