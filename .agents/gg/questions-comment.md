### gg: questions before red
{{#inputs.questions.replies.length}}

**What you asked, answered**
{{/inputs.questions.replies.length}}
{{#inputs.questions.replies}}

**{{item}}.** {{question}}

{{answer}}

Sources: {{sources}}
{{/inputs.questions.replies}}
{{#inputs.questions.questions}}

#### {{id}} - {{text}} Recommended: {{recommendation}}

**What goes wrong.** {{whatGoesWrong}}
**When it happens.** {{whenItHappens}}
**Why it matters.** {{whyItMatters}}
**How we know.** {{howWeKnow}}

| | {{#options}}{{id}} - {{name}} | {{/options}}
| --- | {{#options}}--- | {{/options}}
| How | {{#options}}{{how}} | {{/options}}
| Why | {{#options}}{{why}} | {{/options}}
| Benefit | {{#options}}{{benefit}} | {{/options}}
| Cost | {{#options}}{{cost}} | {{/options}}
| Probe | {{#options}}{{probe}} | {{/options}}

Strongest case against the recommendation: {{caseAgainst}}

<details>
<summary>Evidence for {{id}}</summary>

{{#options}}
**{{id}} - {{name}}**
- **How.** {{text}}
- **Why.** {{fullWhy}}
- **Benefit.** {{fullBenefit}}
- **Cost.** {{fullCost}}
- **Probe.** {{fullProbe}}

{{/options}}
Evidence: {{evidence}}

Alternatives searched: {{alternatives}}

</details>
{{/inputs.questions.questions}}
{{#inputs.questions.settled.length}}

**Already answered, and kept**
{{/inputs.questions.settled.length}}
{{#inputs.questions.settled}}
- {{id}} - {{question}}: "{{answer}}"
{{/inputs.questions.settled}}

<details>
<summary>What Clarify checked, and what each answer settled</summary>

{{inputs.questions.summary}}

{{#inputs.questions.settled}}
- {{id}}: {{choice}}
{{/inputs.questions.settled}}

</details>

Answer by question id (`Q1: A`) with `answered`, which takes your answers back to clarify. To ask something about one
first (`Q1: why not B?`), use `asked`: gg answers it here, keeps each answer the same reply gives, and asks again what
is still open. With `replan`, the Ticket is rewritten.{{^inputs.questions.questions}} No question is open now:
`answered` goes on.{{/inputs.questions.questions}}

{{marker}}
