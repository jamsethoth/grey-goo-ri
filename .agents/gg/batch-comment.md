### gg: decisions for the owner

The review and QA passed. These items are yours to decide before the PR is marked ready.
{{#inputs.findings.length}}

**Minor findings**
{{/inputs.findings.length}}
{{#inputs.findings}}
- {{severity}} in `{{file}}`: {{issue}}
  Proposed fix: {{fix}}
{{/inputs.findings}}
{{#inputs.items.length}}

**Choices made and open questions**
{{/inputs.items.length}}
{{#inputs.items}}
- {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.items}}
{{#inputs.qaFindings.length}}

**Minor findings from QA**
{{/inputs.qaFindings.length}}
{{#inputs.qaFindings}}
- {{severity}} in `{{file}}`: {{issue}}
  Proposed fix: {{fix}}
{{/inputs.qaFindings}}
{{#inputs.qaItems.length}}

**Definition of done lines QA could not check**
{{/inputs.qaItems.length}}
{{#inputs.qaItems}}
- {{kind}}: {{text}}
  Evidence: {{evidence}}
{{/inputs.qaItems}}

Say in a comment below what to change, then add a Decide Label as gg's request below says: apply to have the
implementer apply your reply, accept to publish as it is.

{{marker}}
