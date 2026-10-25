# Handoff validation

Date: 25 October 2026. This records validation of the research and build package. It is not an adapter conformance report.

## Completed

- Loaded seven pinned source repositories. AdCP used a sparse checkout of relevant source/docs/schemas/tests; the small IAB inputs were initially downloaded as archives.
- Independently ran the delivered Python loader against all seven pins into fresh Git checkouts. All fetched HEAD values and origins matched the lock.
- Ran the loader in verify mode after the final lock update. All **37** reviewed source-file hashes and byte counts matched.
- Parsed **1,062** AdCP source-schema JSON files. This proves JSON syntax, not business conformance or complete `$ref` resolution.
- Parsed all **four** OpenProposal example YAML files.
- Ran OpenProposal's appendix checker: it reported **69 unique keys** with matching markers. Independently checked the handoff catalog has **71 field-table rows**. These are different counts for the reasons documented in the audit.
- Compiled the source loader as Python syntax, exercised its plan mode, rejected an unknown source ID and verified it refused to overwrite an unrelated non-Git directory.
- Checked the proposal and Claude prompt against an independent architecture review and an AdCP-specific review. Incorporated corrections for idempotency scope, exact payload equivalence, terms-only capability/version gates, error metadata, decline fencing, initial-request routing and independent evidence levels.
- Checked packaged JSON parsing and local Markdown file links during assembly.

The source loader was exercised in Linux with Python/Git. It uses portable Python/subprocess argument lists and handles Windows newline conversion explicitly, but Windows execution was not tested here.

## Not executed or established

- No adapter implementation was built in this task. The requested deliverable is the proposal and Claude CLI handoff.
- No upstream application dependency install, complete AdCP/IAB runtime test suite, live MCP/A2A session, seller reservation, media booking, campaign or spend was run.
- No end-to-end interoperability, production readiness, standards-body conformance/certification or official endorsement is established by this work.
- No measured adapter latency, reliability rate or cost result exists. Any engineering estimate or performance number in the proposal is explicitly a planning target.
- No exclusive first-to-market position was established. The prior-art review documents both the narrow search result and a broader existing vendor claim.

`validation-summary.json` provides the corresponding machine-readable summary. `SOURCE_INVENTORY.json` records initial materialization counts. The loader creates a fresh `reference_sources/SOURCE_VERIFICATION.json` on the implementation machine; it does not depend on the original research workstation.
