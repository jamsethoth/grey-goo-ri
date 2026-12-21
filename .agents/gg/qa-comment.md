### gg QA: **{{qa.response.claim}}**
_{{agent.harness}} {{agent.model}} ({{agent.effort}}), persona {{agent.persona}}@{{agent.personaHash}}_

```
{{qa.response.summary}}
```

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
