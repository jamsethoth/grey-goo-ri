### gg review: **{{review.response.claim}}**
_{{agent.harness}} {{agent.model}} ({{agent.effort}}), persona {{agent.persona}}@{{agent.personaHash}}_

```
{{review.response.summary}}
```

- Definition of done met: {{#review.response.definitionOfDoneMet}}yes{{/review.response.definitionOfDoneMet}}{{^review.response.definitionOfDoneMet}}no{{/review.response.definitionOfDoneMet}}
- TDD evidence OK: {{#review.response.redGreenEvidenceOk}}yes{{/review.response.redGreenEvidenceOk}}{{^review.response.redGreenEvidenceOk}}no{{/review.response.redGreenEvidenceOk}}
{{#review.response.findings}}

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
{{/review.response.findings}}
{{^review.response.findings}}

_No findings._
{{/review.response.findings}}
{{#review.response.settled.length}}

**Settled since an earlier review**
{{/review.response.settled.length}}
{{#review.response.settled}}

**{{id}} {{state}}**
```
{{text}}
Why: {{why}}
```
{{/review.response.settled}}

Verdict: {{review.response.claim}}

{{marker}}
