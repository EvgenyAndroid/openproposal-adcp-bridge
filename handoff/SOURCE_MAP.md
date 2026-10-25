# Source reading map

The loader places repositories under `reference_sources/<id>`. Paths in the authored audits sometimes name the research workstation's `adapter_work/` folders; use the equivalent checkout below on your machine. No absolute research-workstation path is required to build.

## 1. OpenProposal object model

Repository ID: `openproposal`, commit `44dfaaf618736219426c311ec997b6d37e94b950`.

Read:

- `LICENSE`, `LICENSE-CODE`, `README.md`
- `spec/openproposal-3.0.md`
- `schema/README.md`
- `examples/proposal.yaml`, `examples/line-item-display.yaml`, `examples/line-item-ctv.yaml`, `examples/line-item-audio.yaml`
- `docs/open-questions.md`, `docs/comment-process.md`, `docs/disposition-log.md`
- `scripts/check_appendix.py`, `.github/workflows/validate.yml`

The field catalog in this handoff has 71 field-table rows. It is not a complete JSON Schema. The appendix checker reports 69 unique keys because of grouped/duplicate entries. Four parseable YAML examples are not an executable complete payload.

## 2. AdCP application semantics and transport

Repository ID: `adcp`, commit `83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc`.

Read schemas:

- `static/schemas/source/core/canonical-proposal.json`
- `static/schemas/source/media-buy/commercial-terms.json`
- `static/schemas/source/media-buy/product-purchase.json`
- `static/schemas/source/media-buy/proposal-refinement.json`
- All request/response schemas for request/refine/accept/list/decline proposals.
- `static/schemas/source/core/definition-pin.json`, `hold-policy.json`, `error.json`, `version-envelope.json`
- `static/schemas/source/protocol/get-adcp-capabilities-response.json`
- Every transitive `$ref` needed by those schemas, kept at the same source commit.

Read behavioral rules:

- `docs/media-buy/product-discovery/proposal-negotiation.mdx`
- `docs/media-buy/task-reference/request_proposals.mdx`
- `docs/media-buy/task-reference/refine_proposals.mdx`
- `docs/media-buy/task-reference/accept_proposal.mdx`
- `docs/media-buy/task-reference/list_proposals.mdx`
- `docs/media-buy/task-reference/decline_proposals.mdx`
- `docs/media-buy/specification.mdx`
- `docs/protocol/calling-an-agent.mdx`, `docs/protocol/get_adcp_capabilities.mdx`
- `docs/building/by-layer/L1/security.mdx`
- `docs/building/by-layer/L3/error-handling.mdx`
- Applicable MCP/auth/account guides under `docs/building` and `docs/accounts`.

Read source and tests:

- `server/src/training-agent/proposal-negotiation-profiles.ts`
- `server/src/training-agent/tenants/router.ts`
- `server/tests/unit/proposal-negotiation-profiles.test.ts`
- `tests/proposal-negotiation-guide.test.cjs`
- `tests/definition-pin-vectors.test.cjs`, `tests/hold-policy.test.cjs`, `tests/hold-policy-vectors.test.cjs`
- Relevant `static/compliance/source` vectors and scenarios.
- Root package and lockfiles, `server/vitest.config.ts` and import dependencies before running tests.

The sparse checkout is a reading/test-input subset, not a guarantee that the whole upstream server builds without expanding paths. The guide test also reads learning docs; expand `docs/learning` at the same pin if needed. Use the loader lock and source review to record additions. Do not update to a different commit just to make a missing import disappear.

## 3. Existing IAB SDK compatibility

Repository IDs: `buyer-agent`, `seller-agent`, `iab-agentic-primitives`.

Seller:

- `src/ad_seller/interfaces/api/routers/products.py`
- `src/ad_seller/interfaces/api/routers/quotes.py`
- `src/ad_seller/interfaces/api/routers/negotiation.py`
- `src/ad_seller/interfaces/api/routers/deals.py`
- Service/mapping/storage modules imported by these routes.
- `src/ad_seller/interfaces/mcp_server.py`
- `docs/api/a2a.md`, registry agent-card router, checked-in OpenAPI.

Buyer:

- `src/ad_buyer/clients/deals_client.py`
- `src/ad_buyer/negotiation/client.py`
- `src/ad_buyer/clients/opendirect_client.py`
- `src/ad_buyer/clients/unified_client.py`
- Booking orchestration and tests for quote/price correlation.

Primitives:

- Normative schemas under `spec/`, types under `src/iab_agentic_primitives`.
- `CONFORMANCE.md`, reconciliation documents, version/changelog and licenses.

Inspect actual serializers and validators when descriptions disagree. Explicitly test integer-micros precision through service mappers. A source object's optional field may be silently omitted by a reference service; a bridge cannot advertise that field as enforced without testing it.

## 4. Reference only

- `agentic-direct/server/src/mcp/mcp-server.ts`: mocked tool responses.
- `agentic-direct/server/src/a2a/*`: separate demonstration transport, not the seller SDK's inbound A2A implementation.
- `aamp/README.md`: framework scope and links.

These are not transaction authorities for the first release.

## 5. Ongoing source monitoring

Before implementation/release, check current releases and OpenProposal dispositions, but compare them with the lock instead of silently adopting changes. Review #113 for binding, #22 for choice representation, #31 for object shape, #67 for assent/commitment, #117 for calculator discussion and #121 for schema ambiguity. Open issues/PRs are proposals unless merged or formally adopted. Do not treat a comment close date as a schema release date.
