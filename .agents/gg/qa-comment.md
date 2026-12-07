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

**{{severity}}**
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
{{/qa.response.findings}}
{{^qa.response.findings}}

_No findings._
{{/qa.response.findings}}
{{#qa.response.forOwner.length}}

**Definition of done lines QA could not check**
{{/qa.response.forOwner.length}}
{{#qa.response.forOwner}}

```
{{text}}
Evidence: {{evidence}}
```
{{/qa.response.forOwner}}

Verdict: {{qa.response.claim}}

{{marker}}
