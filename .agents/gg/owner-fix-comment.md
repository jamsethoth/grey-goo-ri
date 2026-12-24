### gg: a fix that is yours to choose

A check of the change found a fault whose fix is yours to choose, so gg builds nothing until you answer. The questions
and choices already open are here too. Each has an id to answer by.

**Findings whose fix is yours** (a minor one is asked later, before the PR is marked ready)

{{#inputs.findings}}
{{#ownerDecides}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}
{{/ownerDecides}}
{{/inputs.findings}}
{{#inputs.qaFindings}}
{{#ownerDecides}}
- {{id}} {{severity}} in `{{file}}`: {{issue}}
{{/ownerDecides}}
{{/inputs.qaFindings}}
{{#inputs.items.length}}

**Open questions**
{{/inputs.items.length}}
{{#inputs.items}}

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

</details>
{{/inputs.items}}
{{#inputs.choices.length}}

**Choices made, to keep or reverse**
{{/inputs.choices.length}}
{{#inputs.choices}}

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

</details>
{{/inputs.choices}}
{{#inputs.qaItems.length}}

**QA's questions for the owner**
{{/inputs.qaItems.length}}
{{#inputs.qaItems}}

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

</details>
{{/inputs.qaItems}}
{{#inputs.qaChoices.length}}

**Choices QA found the change made, to keep or reverse**
{{/inputs.qaChoices.length}}
{{#inputs.qaChoices}}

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

</details>
{{/inputs.qaChoices}}

Reply in a comment below with one answer for each id, on this line: a question takes your answer, a choice keep or
reverse.

`Reply:{{#inputs.items}} {{id}} your answer;{{/inputs.items}}{{#inputs.choices}} {{id}} keep|reverse;{{/inputs.choices}}{{#inputs.qaItems}} {{id}} your answer;{{/inputs.qaItems}}{{#inputs.qaChoices}} {{id}} keep|reverse;{{/inputs.qaChoices}}`

Answer with `apply`: the implementer builds your answer and, in the same round, fixes the other blocker and major
findings and each small minor one that needs no decision. Then the change is reviewed again. A reply that leaves out an id comes back to you.

{{marker}}
