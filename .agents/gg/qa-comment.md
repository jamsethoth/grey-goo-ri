### gg QA: **{{qa.response.claim}}**
_{{agent.harness}} {{agent.model}} ({{agent.effort}}), persona {{agent.persona}}@{{agent.personaHash}}_

```
{{qa.response.summary}}
```
{{#inputs.earlier}}
{{#inputs.size}}

**A later QA, sized by what changed since `{{inputs.lastRead}}`**: `{{inputs.size}}`. The QA before it answered `{{inputs.earlier.claim}}`. For `risky`, or after a `blocked` QA, it makes every check again. For any other class it checks what the change touched and its earlier findings, and copies its other results from the earlier QA.
{{/inputs.size}}
{{^inputs.size}}

**A later QA, not sized**: it makes every check again.
{{/inputs.size}}
{{/inputs.earlier}}

**Checks**
{{#qa.response.checks}}

```
{{item}}
Expected: {{expected}}
Observed: {{observed}}
Result: {{result}}
```
{{/qa.response.checks}}
{{^qa.response.checks}}

_No checks._
{{/qa.response.checks}}
{{#qa.response.findings}}

**{{id}} {{severity}}**
```
{{file}}
```
```
{{issue}}
```
Fix:
```
{{fix}}
```
{{#evidence}}
Evidence:
```
{{evidence}}
```
{{/evidence}}
{{/qa.response.findings}}
{{^qa.response.findings}}

_No findings._
{{/qa.response.findings}}
{{#qa.response.forOwner.length}}

**QA's questions for the owner**
{{/qa.response.forOwner.length}}
{{#qa.response.forOwner}}

```
{{id}} {{text}}
Evidence: {{evidence}}
```
{{/qa.response.forOwner}}
{{#qa.response.settled.length}}

**Settled since an earlier round**
{{/qa.response.settled.length}}
{{#qa.response.settled}}

**{{id}} {{state}}**
```
{{text}}
Why: {{why}}
```
{{/qa.response.settled}}

Verdict: {{qa.response.claim}}

{{marker}}
