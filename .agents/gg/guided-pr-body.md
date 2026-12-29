{{^inputs.checked}}
Closes #{{ticket.number}}

{{#guide.guide}}
**The reading guide below has not passed its check.** {{guide.diagnosis}}
{{#inputs.wrong}}

The last failed check printed:
```
{{inputs.wrong}}
```
{{/inputs.wrong}}

{{/guide.guide}}
{{/inputs.checked}}
{{#guide.guide}}
## Reading guide

{{guide.guide}}
{{/guide.guide}}
{{^guide.guide}}
**This PR has no reading guide**: the step that writes it gave none. {{guide.diagnosis}}
{{/guide.guide}}

Closes #{{ticket.number}}

<details><summary>Summary, definition of done, TDD evidence and QA instructions</summary>

## Summary
{{report.change}}

## Definition of done
{{#report.definitionOfDone}}
{{#outOfScope}}
- Out of scope: ~~{{item}}~~{{#evidence}} — {{evidence}}{{/evidence}}
{{/outOfScope}}
{{^outOfScope}}
- [{{#met}}x{{/met}}{{^met}} {{/met}}] {{item}}{{#evidence}} — {{evidence}}{{/evidence}}
{{/outOfScope}}
{{/report.definitionOfDone}}
{{#choices.length}}

## Choices the review found the change made
The owner may reverse any of these.
{{/choices.length}}
{{#choices}}
- {{id}} {{text}}
  Evidence: {{evidence}}
{{/choices}}
{{#qaChoices.length}}

## Choices QA found the change made
The owner may reverse any of these.
{{/qaChoices.length}}
{{#qaChoices}}
- {{id}} {{text}}
  Evidence: {{evidence}}
{{/qaChoices}}

## TDD evidence
{{#red}}
**Red** (`{{red.command}}`)
```
{{red.output}}
```
{{/red}}
{{^red}}
**Red**: no failing test was committed.
{{/red}}
{{#redReport}}
**The red Visit's report**: claim {{claim}}, reason {{reason}}.
```
{{notes}}
```
{{/redReport}}
{{#green}}
**Green** (`{{green.command}}`)
```
{{green.output}}
```
{{/green}}
{{^green}}
**Green**: the test command has no passing run.
{{/green}}

## QA instructions
**Setup:** {{report.qa.setup}}

{{#report.qa.steps}}
1. {{action}}
   - Expected: {{expected}}
{{/report.qa.steps}}

**Edge cases to try**
{{#report.qa.edgeCases}}
- {{.}}
{{/report.qa.edgeCases}}
{{^report.qa.edgeCases}}
_none_
{{/report.qa.edgeCases}}

**Covered by automated tests**
{{#report.qa.automated}}
- {{.}}
{{/report.qa.automated}}
{{^report.qa.automated}}
_none_
{{/report.qa.automated}}

**Needs human eyes**
{{#report.qa.manual}}
- {{.}}
{{/report.qa.manual}}
{{^report.qa.manual}}
_none_
{{/report.qa.manual}}

## Provenance
| Vertex | Harness | Model | Effort | Persona | Calls | Tokens in (cached) / out |
|---|---|---|---|---|---|---|
{{#provenance}}
| {{vertex}} | {{harness}} | {{model}} | {{effort}} | {{persona}}@{{personaHash}} | {{calls}} | {{inputTokens}} ({{cacheReadTokens}}) / {{outputTokens}} |
{{/provenance}}

</details>

{{marker}}
