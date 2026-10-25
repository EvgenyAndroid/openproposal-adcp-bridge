# OpenProposal–AdCP Bridge

## Product and engineering proposal

**Prepared for Evgeny Popov / No Fluff Advisory · 25 October 2026**  
**Status: source-reviewed design and build brief. No adapter has been implemented by this work.**

“HDP” in the request is interpreted as **AdCP**. The scope is OpenProposal, the AAMP 3.0 object-model draft, and AdCP's typed proposal operations. Existing IAB buyer/seller agents are a separate integration target. They are not an OpenProposal implementation.

This package contains the proposal, a detailed architecture, three source audits, a prior-art review, a 71-row field inventory, immutable source pins, a source loader and a staged Claude CLI prompt. Source facts are linked in the audits. All product choices, schedules, success thresholds and API names introduced below are proposals, not upstream standards.

## 1. Recommendation

**Build a bounded, bidirectional bridge. Do not launch it as a universal translator or claim first to market yet.**

The product is feasible because both systems describe commercial offers and changes to those offers. The hard part is preserving what a response means. A price, an inventory forecast, a reservation and an accepted order are different facts. A converter that makes valid JSON but changes one into another is not interoperable.

The first release should let a developer:

1. Import either representation and see which fields can translate.
2. Trace each translated value to its source, including any explicit bridge convention.
3. Request and revise a supported offer through either interface.
4. Finalize and accept only through a connector that can enforce the required terms and authority.
5. See a precise rejection when a guarantee cannot be preserved.

Use **OpenProposal–AdCP Bridge** as a descriptive working name. Trademark/domain checks have not been performed. The core should be useful as an embedded library and as a small gateway service. A local inspector makes its behavior reviewable. It should not need an LLM to translate, calculate prices, select a state or approve a transaction.

The near-term market opportunity is a tested boundary between stacks. The differentiator is evidence: explicit mappings, honest limits, replayable traces and rejection before an unsafe transaction. A broad “universal” claim would weaken that position.

## 2. What the source review established

| Finding | Product implication | Evidence |
|---|---|---|
| OpenProposal draft-1 defines an object model, but does not publish a complete JSON Schema or operational binding. | The bridge needs its own named, versioned profile and action interface. | [OpenProposal audit](audits/openproposal-audit.md), including the official spec, schema README and issue #113. |
| The combined root shape, choice-selection representation and several pricing rules remain unsettled. | Do not fill gaps invisibly. Put choices in a bridge-owned envelope and record every deviation. | OpenProposal audit, all 71 field-table rows and issues #22/#31/#117/#121. |
| AdCP beta proposals are immutable seller-authored snapshots with commercial digests, lineage and lifecycle rules. | A translation must preserve authority, terms, references and operation semantics, not just field names. | [AdCP audit](audits/adcp-audit.md), pinned schemas and normative guide. |
| AdCP has real training-agent handlers and negotiation tests. | Use those as an independent test target where runnable; distinguish it from a fixture written with our mapper. | AdCP audit, training-agent code paths. |
| IAB buyer/seller agents expose their own REST contract and shared primitives. They have no OpenProposal integration in the inspected source. | Support for those agents requires a third connector/facade. Do not describe object translation alone as AAMP SDK interoperability. | [AAMP code audit](audits/aamp-code-audit.md). |
| The inspected seller has no implemented inbound A2A interface; Agentic Direct returns mock tool results. | Use verified REST seams for the SDK connector. Keep Agentic Direct out of transaction authority. | AAMP code audit, pinned route implementation and A2A documentation. |
| Later buyer/seller main commits contain fixes missing from v2.4.2 tags. | Pin audited fixes, not just the newest release label. Requalify each update. | AAMP code audit. |
| A company already publicly claims an AdCP–AAMP bridge. | Do not claim the first general bridge between these ecosystems. | [Prior-art review](audits/prior-art.md), The Nexus Engine's own company page. |

### Source baselines

The machine-readable source of truth is [sources.lock.json](sources.lock.json). The loader checks out exact commits rather than moving branches.

| Input | Build/reference baseline | Role |
|---|---|---|
| AdCP | `v3.3.0-beta.0`, `83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc` | Schema and behavior baseline; beta, not a production stability promise. |
| OpenProposal | `44dfaaf618736219426c311ec997b6d37e94b950` | Current licensed draft-1 source. The tagged commit is retained in the audit for comparison. |
| IAB buyer-agent | `47ac319c9b5e8dd230eab7ae4a3c7406bf101d55` | Optional SDK compatibility target with later fixes. |
| IAB seller-agent | `ba54aac199e2df42c7dd1bb6b91b291fe2859cf5` | Optional SDK compatibility target with later fixes. |
| IAB agentic primitives | `v0.5.1`, `ee9ea3c1c612b1be6ae00b75e0ab1b81435f62cc` | Shared REST types and schemas. |
| IAB Agentic Direct | `915bda98f4de986aa0bbafe1d64df52fae974e62` | Reference/demo only; mocked effects. |
| AAMP hub | `0f3eaff7a979df835f6bee5290333c8e3666c95d` | Scope and documentation context. |

The AdCP repository was loaded as a sparse checkout containing the relevant schemas, docs, source and tests. The small IAB repositories were downloaded as source snapshots. This was source inspection, not a production integration test. The package does not contain installed dependencies or a completed adapter. Its loader recreates the source inputs on the Claude CLI machine without running upstream install scripts.

## 3. Define interoperability as three separate levels

| Level | Release claim permitted after tests | Required evidence |
|---|---|---|
| L1: document projection | Converts a documented subset in both directions and reports unsupported fields. | Golden fixtures, field coverage, normalized round trips, preserved originals and deterministic reports. |
| L2: negotiation | Supports specific request/revise/read operations across the bridge profile. | Real protocol envelopes, authoritative seller replies, stable IDs, retries, error handling and transcripts. |
| L3: transaction | Preserves specified finalize/hold/accept guarantees through a named connector. | Atomic source preconditions, real seller authority, fault injection, reconciliation and an independent endpoint test. |

Add a separate **evidence environment** to every result: `fixture`, `upstream_local`, `partner_sandbox`, or `production`. A transaction-shaped fixture response is not live spend. L3 in a local fixture proves the implementation's test contract, not production adoption.

Publish support by profile, operation, direction and connector version. Do not use a single green “compatible” badge for a whole proposal. A document can be readable while acceptance is blocked.

## 4. Who the first product serves

These are proposed customer segments, not claims of confirmed demand:

- Buyer-agent builders that want to reach sellers using a different proposal representation.
- SSP/publisher teams that want one controlled commercial backend behind multiple interfaces.
- Agencies testing agent procurement without rebuilding every connection.
- Standards contributors that need executable examples of ambiguous or conflicting semantics.

The first design partner should provide an authenticated sandbox, fixed-price inventory, a stable catalog, a way to reconcile operations and an engineer who owns the seller's commercial behavior. A company with only a static OpenProposal file can be a document-conversion partner, but cannot prove transaction interoperability.

The first commercial offer could be an implementation service plus a maintained gateway. An open core and public conformance suite would make the interoperability claim easier to assess. Hosted operations, connector maintenance, support and deployment can be commercial. These are business-model options, not tested pricing assumptions. Validate willingness to pay before building a marketplace, registry or billing platform.

## 5. Scope of the first executable profile

Working identifier: `nfa-op-adcp/fixed-cpm-v0.1`. This is **our compatibility profile**, not an IAB or AAO version.

Require one authenticated seller, one authorized buyer/account, one line item/purchase, one explicit currency, one fixed positive CPM rate, explicit flight instants and seller-issued product/pricing identities. Choose display inventory for the first certified fixture set. Keep the core currency-aware; qualify the optional IAB connector only for the currency and inventory semantics its code actually supports.

Use a spend-commitment profile first; qualify a guaranteed-impressions profile separately. The other quantity must be authoritative or a labelled estimate. Do not treat a simple CPM arithmetic result as a new delivery guarantee. No currency conversion, guessed gross/net treatment or invented fees.

For choices, support only a concrete seller-approved configuration or a seller-declared default in the initial executable profile. Never use a bridge or LLM guess as a default. Broader source options may be preserved for inspection. A later profile may allow explicit selections and price deltas after defining requiredness, identifiers, selection rules, arithmetic order, rounding, cross-field constraints and seller authority.

### Included first

- Full source artifact ingestion and provenance.
- Exact supported field projections in both directions.
- Required identity and catalog mapping configuration.
- `request_proposals`, one-proposal `refine_proposals`, `list_proposals` and terminal decline handling where the connector supports them.
- Finalize and accept behind a separately qualified connector capability.
- Fixed terms-only and actual inventory-hold modes as distinct cases.
- Durable idempotency, concurrency control, timeout handling and operation reconciliation.
- A private Bridge Profile API and AdCP MCP gateway.
- Local inspection UI, both directional demos and a machine-readable test report.

### Deferred or rejected in v0.1

Multi-line atomic transactions; multi-seller execution; amendments and cancellations; ranked holds; hold extensions; scalable budgets; option-price deltas; multi-currency offers; dynamic auctions; CPC/CPA/flat pricing; ambiguous fees/taxes; cross-channel bundles; creative upload/approval; audience transfer; production delivery/reporting normalization; generic legal-language interpretation; native A2A support; legacy AdCP 3.2 negotiation fallback; and live spend.

“Deferred” is not “silently drop.” If a deferred feature affects commercial obligations, the requested operation must fail before dispatch. Descriptive unsupported content can remain in the original artifact and report.

## 6. The two directions, plus the optional IAB SDK interface

```mermaid
flowchart TD
    A["AdCP buyer client"] --> B["AdCP MCP gateway"]
    C["Bridge Profile client with OpenProposal data"] --> D["Private profile API"]
    B --> E["Validated mapping and policy core"]
    D --> E
    E --> F["Durable operation and evidence store"]
    E --> G["Authorized seller connector"]
    G --> H["OpenProposal-backed seller service"]
    G --> I["Native AdCP seller"]
    G --> J["Optional IAB REST seller connector"]
```

### Direction A: AdCP buyer to OpenProposal-backed seller

An AdCP client calls the bridge. The bridge obtains an authorized seller offer expressed in OpenProposal data plus the explicit private profile. It resolves identities and supported terms, then returns an AdCP proposal. For a change, it asks the seller backend or acts under documented seller delegation. On finalize/accept it uses the same authoritative backend to enforce the promised effect.

A static JSON/YAML file alone is insufficient. The seller connector must supply the missing operations and operational authority. If it cannot, advertise inspection or quote support only. Do not create a local row called “hold” and treat that as an inventory reservation.

### Direction B: Bridge Profile client to native AdCP seller

A client sends an OpenProposal-based envelope and a private profile command. The bridge invokes the native AdCP seller, retains its original snapshot and projects the response back. Future commands resolve to that original source ID and terms digest. The projected document never becomes the sole authority for an AdCP transaction.

This is a new client binding. It does not imply that any generic OpenProposal parser already knows how to call the bridge. Publish the schema, OpenAPI description and sample client under the bridge's own namespace.

### Optional Direction C: unchanged IAB buyer SDK to an AdCP seller

Implement an **IAB REST facade** matching the audited primitives and routes, then call the same core. Its `/products`, quote, negotiation and deal interfaces are distinct from the private OpenProposal binding. Verify the source client's actual serialization, auth and response handling. Do not replace a typed call with natural-language instructions through an LLM.

Likewise an AdCP-facing bridge may use an IAB seller REST connector, but only for guarantees that the audited backend can enforce. Current reference demo deals do not prove real inventory reservation or delivery. This optional connector is a later milestone, not a dependency of the pure mapping library.

## 7. Operation crosswalk

All names in the Bridge action column are proposed private API names. The AdCP column names the inspected beta operations.

| Bridge action | AdCP side | OpenProposal side / required authority |
|---|---|---|
| `inspect` / `project` | Validate a source snapshot; no remote mutation. | Parse proposal and line-item excerpts plus profile context. No implied offer acceptance. |
| `request` | `request_proposals` with `brief`, optional `criteria`, required identity/idempotency fields. | Seller supplies an offer through configured binding; `brief_ref` alone is not the full brief. |
| `revise` | `refine_proposals` with typed constraints and/or `ask`. | Explicit seller-authorized choices or a seller response. No assumed `selected` key in upstream draft. |
| `finalize` | `refine_proposals`, `action: finalize`. | Backend must preserve exact terms and produce the requested commitment/hold semantics. |
| `accept` | `accept_proposal` with original proposal ID and required terms digest. | Explicit, attributable acceptance path under this profile; no invented WS1 assent or signature. |
| `list` | `list_proposals`. | Read stored authorized proposals and authoritative source state. |
| `decline` | `decline_proposals`. | Record actor-authorized terminal feedback; preserve immutable source history. |
| `reconcile` | Supported task/read/status interface for the actual source operation. | Backend-specific authoritative lookup. A timeout is not a rejection. |

Do not implement invented AdCP `finalize_proposal` or `get_proposal` methods. Do not call `create_media_buy` after `accept_proposal`. That can create a second commercial effect. Do not map missing operational semantics to successful no-ops.

Decline must fence subsequent refine/accept/related execution, not merely add a feedback record. A one-refinement preview deliberately supports less than the full native batch surface and must disclose that limit rather than claim full AdCP conformance. Normalize wire versions using the upstream envelope rules; a package tag is not automatically the correct `adcp_version` value.

## 8. Semantic rules that determine correctness

The complete field inventory is in [openproposal-field-catalog.json](openproposal-field-catalog.json) and the [71-row audit table](audits/openproposal-audit.md). Each row needs a machine-readable mapping decision before the first executable connector ships. Expand nested obligations inside grouped/mixed rows too; row count is not leaf-field coverage. Required AdCP target fields need a separate coverage report; covering all OpenProposal rows does not prove target completeness.

| Subject | Required bridge rule |
|---|---|
| Identities | Namespace every source ID by tenant, protocol, endpoint, seller and revision. Registry presence is not spending authority. Configure seller/product/account/brand mappings; do not invent source-owned IDs. |
| State | Keep source workflow state, projected state, dispatch state and commercial effects separately. OpenProposal `agreed` is not a synonym for every AdCP `accepted` or `committed` state. |
| Revisions | Preserve OpenProposal's source history and AdCP's immutable parent chain. A projection creates a bridge revision; it must not rewrite old authoritative bytes. |
| Money | Exact decimal/micros handling; explicit currency, unit, rate and fee treatment. Reject lossy numerical conversion. Do not use binary floating-point arithmetic to calculate obligations. |
| Commercial digest | Use AdCP's specified canonicalization over `commercial_terms`. An envelope hash, an OpenProposal signature and the terms digest are different values. |
| Finalize | Preserve the entire committed commercial envelope. Prove support before dispatch; checking a reprice after an irreversible call is too late. |
| Holds | Distinguish no hold, terms-only commitment and actual seller inventory reservation. Record authority, scope, expiry and acknowledgement. Reject unsupported ranked/extend semantics. |
| Definitions | Resolve and verify the covered AdCP definition pins. Preserve OpenProposal catalog references and resolved values separately. A reference version is not automatically a valid pin. |
| Dates | Offer validity and campaign flight are different windows. Retain timezone/instant semantics and test boundary/clock-skew behavior. |
| Quantities | Reach, forecasts and guaranteed impressions cannot substitute for each other. Reject an unknown commitment basis. |
| Choices | A single quote does not define a seller-approved option space. Preserve source option data but do not infer new ranges or deltas. |
| Signatures | Preserve source bytes and evidence. Do not re-sign a changed representation on behalf of a party. Unsupported proof requirements block execution. |
| Extensions | Opaque preservation is not enforcement. A required commercial extension that is not understood blocks the operation. |

A compatibility report must include direction, profile version, connector version, source commits, operation, field paths, mapping classifications, missing guarantees, required calls and `dispatched: false` on a preflight rejection. Project-local errors such as `PRE_MUTATION_UNSUPPORTED` must remain in the bridge report. Serialize AdCP wire errors only through schema-valid upstream error shapes.

Apply normative producer rules beyond schema validation: required recovery metadata, validation pointers and legacy field paths, and truthful mutation outcomes. A timeout cannot be labelled `not_applied` merely because no local success row exists. Terms-only output needs native experimental capability declarations and caller-version gates; absent those declarations, default hold semantics must not be weakened. Section 10 of the AdCP audit specifies the exact mechanisms.

Recommended field classifications: `exact`, `derived_by_profile`, `extension`, `opaque_preserved`, `unsupported`, `forbidden`. State clearly when a value comes from seller evidence, caller input, configuration or a bridge rule.

## 9. Proposed service and API

Use TypeScript on Node 24 for the new service. That aligns with the inspected AdCP runtime baseline; it is a design choice for this project. Use npm workspaces and exact lockfiles to reduce toolchain friction. Suggested components are Fastify, Ajv with the appropriate JSON Schema dialect, an exact decimal library, a conforming JCS implementation, PostgreSQL and a structured logger. Claude must verify compatible dependency versions before locking them; this document does not invent package release numbers.

Keep one mapping core. Do not write parallel Python and TypeScript translators. Call the Python IAB services across their typed REST boundary. Avoid Redis, a message broker or a microservice fleet until a measured need appears. A PostgreSQL outbox and worker are enough for the initial dispatch model.

Proposed workspaces:

| Package | Responsibility |
|---|---|
| `packages/profile` | Private envelope, compatibility rules, capability schema and versioning. |
| `packages/core` | Pure parsing, mappings, validation, decimal conversion and reports. |
| `packages/adcp-binding` | Exact beta request/result types, MCP client/server bindings and error serialization. |
| `packages/connectors` | Fixture, native AdCP, delegated OpenProposal backend and later IAB REST connectors. |
| `packages/store` | SQL migrations, tenant-scoped IDs, operation ledger and outbox. |
| `apps/gateway` | Authenticated private API and AdCP MCP service. |
| `apps/worker` | Dispatch, retries where safe, reconciliation and expiry work. |
| `apps/inspector` | Local side-by-side document and trace inspector. |
| `tests/conformance` | Golden fixtures, wire transcripts, properties and fault injection. |

Suggested private endpoints:

- `GET /bridge/v1/capabilities`
- `POST /bridge/v1/artifacts` to ingest and hash an artifact.
- `POST /bridge/v1/projections` for pure conversion/inspection.
- `POST /bridge/v1/proposals` for a first seller request, before a bridge proposal ID exists.
- `POST /bridge/v1/proposals/{bridge_id}/commands` for explicit actions with expected revision and idempotency key.
- `GET /bridge/v1/operations/{operation_id}` for durable outcomes.
- `GET /bridge/v1/proposals/{bridge_id}` for an authorized projection and provenance.

These are not IAB endpoints. The proposed wrapper has `profile`, `proposal`, `line_items`, `selections`, `identity_context` and source artifact references. Every wrapper/selection field must be marked as a bridge convention. Public responses must not leak private catalog IDs, floor prices, tokens or another tenant's data.

The [architecture appendix](audits/architecture.md) specifies both flows, the internal contracts, capability checks, state, security and tests in more detail.

## 10. Persistence, authority and failure handling

Minimum tables: `tenants`, `principals`, `connector_configs`, `capability_revisions`, `source_artifacts`, `proposal_mappings`, `proposal_revisions`, `definition_resolutions`, `operations`, `operation_attempts`, `outbox`, `hold_evidence`, `acceptance_evidence`, and `audit_events`. All ownership paths include tenant and counterparty scope. Immutable artifacts and revisions are append-only; state pointers use optimistic concurrency.

For every mutation, persist intent, actor, expected revision, commercial digest, connector capability revision, payload hash and downstream idempotency key before dispatch. Use an outbox to send. Retain the authoritative acknowledgement before returning confirmed success.

Recommended dispatch states: `VALIDATED`, `READY`, `DISPATCH_PENDING`, `DISPATCHED`, `CONFIRMED`, `REJECTED_PRE_DISPATCH`, `REJECTED_BY_UPSTREAM`, `OUTCOME_UNKNOWN`, `RECONCILING`, and `MANUAL_REVIEW_REQUIRED`. None alone proves a hold or booking; that requires linked evidence.

For AdCP ingress, use its normative idempotency scope and equivalence rules. The key is scoped to seller/tenant, authenticated agent and resolved account/BrandKey. The tool name belongs in the request fingerprint, not in a separate namespace: the same key on a different tool is a conflict. Resolve proposal-bound account/brand identity before cache lookup for refine/decline. Use the specified JCS comparison and closed exclusion list, not a fuzzy notion of equivalent intent. Preserve the original submitted response on replay; task/read APIs supply later state. Derive stable downstream keys per provider/trust principal instead of forwarding the buyer's raw key. A non-idempotent booking call must not be retried blindly. Do not promise distributed exactly-once execution across arbitrary systems.

The bridge is not automatically a neutral observer. When it issues seller-authored proposals, it is acting as an authorized seller agent. That delegation must be configured and tested. A buyer-uploaded seller document does not grant it. Tokens for one service must never be forwarded to another audience. Separate tenant admin, buyer, seller and operator roles.

Reference URLs, creative URLs, callbacks and free text are untrusted. Apply permitted-origin policies, bounded fetches, TLS checks, redirect/DNS/IP controls and payload limits. Do not let a document trigger arbitrary network requests or change a connector's authority. Keep commercial payload retention and redaction explicit. These controls are part of interoperability because malicious or ambiguous input must not change the agreed terms or destination.

## 11. Demo and validation plan

Build a local inspector with two lanes. The left shows source bytes and parsed fields; the right shows the projection. A third pane shows the mapping report and actual wire transcript. Highlight exact, derived, unsupported and opaque fields. Show party authority, source commit, profile, connector and evidence environment.

The default demo uses synthetic display inventory and zero real spend. Include:

1. AdCP client requests a fixed CPM offer from the bridge's OpenProposal-backed fixture seller.
2. Buyer requests a supported budget/flight revision; seller issues an authoritative successor.
3. Finalize preserves terms; terms-only and inventory-hold cases are shown separately.
4. Acceptance returns the fixture backend's acknowledgement once; duplicate requests replay it.
5. Reverse flow uses a Bridge Profile client against a separately implemented native AdCP test seller.
6. A missing price-option mapping, expired hold and unsupported price delta each reject before any seller mutation.
7. Simulated response loss leads to `OUTCOME_UNKNOWN`, then reconciliation, without a second booking.

The reverse test seller must not simply call the same mapper in reverse. Use separately authored protocol fixtures and, where feasible, the upstream training implementation as a separate test oracle. A separately authored fixture remains fixture evidence. External interoperability claims require an upstream implementation or an outside party's endpoint. One code path talking to itself is weak evidence.

### Acceptance criteria

| Area | Gate |
|---|---|
| Field coverage | All 71 OpenProposal rows classified; all required AdCP fields assigned a source/authority or an explicit blocker. |
| Determinism | Identical source/context/profile yields identical canonical projection/report, excluding explicitly isolated timestamps/IDs. |
| Wire validity | Every success/error result validates against the chosen profile and pinned upstream schemas. Resolve refs locally. |
| Commercial terms | Fixed-term finalize preserves exact canonical commercial digest and required reference guarantees. |
| Mutation safety | Unsupported operations make zero downstream mutating calls. |
| Idempotency | Parallel duplicate commands produce one authoritative effect when the backend contract supports it. |
| Recovery | Crash/timeout tests show no false success, no blind retry and a durable reconciliation path. |
| Authority | No buyer-created seller assent, reservation, approval or signature. Wrong tenant/principal blocked. |
| Round trips | Declared supported semantics survive both directions; original bytes stay available separately. |
| Independent testing | At least one upstream implementation or outside party's endpoint passes before external interoperability claims. A second project fixture does not meet this gate. |

Use unit, property, schema, integration, state-machine, concurrency and fault-injection tests. Include zero/negative/large monetary values, currency mismatch, decimal precision, timezone boundaries, duplicate/out-of-order callbacks, reference drift, stale snapshots, hidden fees and unknown extensions. Do not use test count alone as a quality claim.

Proposed performance target for the pure core: p95 under 25 ms for a 100 KB single-proposal fixture on a named local test machine. This is a target, not measured performance. Report CPU, memory, payload size and concurrency; exclude network and seller latency. Correctness gates take precedence over speed.

## 12. Delivery phases and effort assumptions

Estimates below assume one strong TypeScript/backend engineer, access to a second reviewer and stable source snapshots. They are planning ranges, not delivery promises. Partner availability and unresolved upstream semantics can dominate elapsed time.

| Phase | Deliverable | Indicative effort | Exit gate |
|---|---|---|---|
| 0: source and decisions | Reproduce pins, dependency audit, 71-row coverage, missing-rule decision log. | 2–4 engineer-days | No unlabelled invented semantics. |
| 1: pure profile/core | Private schema, supported projections, provenance, money and loss reports. | 4–7 days | Both directions validated; unsupported inputs block. |
| 2: local protocol demo | AdCP MCP gateway, Bridge API, fixture backend and inspector. | 5–8 days | Real wire flows in both directions; no external spend. |
| 3: reliable transactions | Durable state, seller authority, holds/acceptance, recovery and independent test target. | 7–12 days | All transaction and fault gates pass. |
| 4: IAB SDK compatibility | Optional REST facade/connector pinned to audited primitives and agents. | 5–10 days | Independent SDK contract tests; no false production claims. |
| 5: partner qualification | One publisher/SSP and one buyer implementation, deployment review, bounded sandbox pilot. | 2–4 elapsed weeks after access | Jointly reviewable transcripts and explicit operational limits. |

A credible public developer preview covering Phases 0–3 is roughly a 4–7 week effort for one engineer with review. This excludes the optional IAB connector and partner qualification. A verified partner pilot is likely longer. Two engineers can parallelize the UI/connector work, but cannot remove semantic decisions or partner dependencies. Use a 20–30% planning contingency for draft changes and integration discoveries. These estimates should be replaced after Phase 0.

Do not build A2A, every channel and a hosted commercial service in the first milestone. A second transport is valuable only after the commercial semantics are correct. Revisit OpenProposal after the announced November 10 comment close and check the actual dispositions; do not assume that date implies a finalized draft or schema.

## 13. Public claim and launch strategy

The primary-source search found **no released OpenProposal-specific bidirectional adapter** within the searched sources as of this review. That is not proof none exists. The Nexus Engine's own company description already claims an open-source AdCP–AAMP bridge. Its exact OpenProposal coverage and a released working bridge were not verified. The claim's publication date was not stated. See the full search log and limitations in the prior-art appendix.

Before a prototype exists, say: **“We are building a bidirectional OpenProposal–AdCP bridge with a published compatibility profile.”**

After a reproducible release passes L1/L2 gates, say: **“An open-source OpenProposal–AdCP adapter, with tested mappings, both directional demos and explicit limits.”** Add the version/profile and link the evidence. Do not call a demo production adoption.

A narrower priority statement might eventually be supportable: **“The first publicly reproducible implementation we have found of [exact profile and operations], as of [date].”** Use it only after a fresh search, a public dated release, independent reproduction and a precise comparison with prior projects. “First to market” implies availability and an adequately defined market; this research does not establish it. A company could have a private implementation.

Launch evidence should include immutable code tag, license/NOTICE, source lock, support matrix, one-command local demo, test results with transcripts, known limitations, threat/authority model, independent tester notes and a migration policy. Keep visual branding neutral and make clear there is no standards-body endorsement. Do not use a standards body's logo as a certification badge.

Potential outreach to Hypermindz, the relevant working groups and prior bridge implementers is a proposed next step. No contact has been made or authorized by this package. Lead with concrete test failures and mapping decisions, not a claim to own the interop layer.

## 14. Licensing, maintenance and open decisions

Preserve upstream copyright and license notices. OpenProposal's published tag still has a placeholder saying no license is granted. The selected later main commit contains the specification's CC BY 3.0 license and a separate Apache-2.0 code license. The spec is not uniformly Apache-2.0. Keep attribution and mark derivative schema/profile choices. AdCP and other code inputs need their own notices. Agentic Direct has an inconsistent package-level license declaration noted in the audit; avoid copying its code for this bridge. These are observed repository facts; resolve distribution terms before publishing derivative material.

Suggested bridge code license: Apache-2.0, subject to ownership and release review. Keep third-party spec attribution separate from the bridge's own license. Neither an open-source license nor successful tests grants endorsement or certification.

Version four things independently: source specification commit, source transport/SDK, bridge profile and implementation release. A change in any one triggers the relevant conformance suite. Save supported old profiles until a documented deprecation; never silently reinterpret an accepted offer using a new mapping.

Open decisions to resolve during Phase 0:

- Which organization is the authorized seller in Direction A?
- Which partner can enforce exact price and reconcile an uncertain acceptance?
- Which first format/product and commitment basis are in scope?
- Which assumptions on fees, tax and delivery guarantees are explicit seller terms?
- What is the exact Bridge Profile schema and selection representation?
- Which SDK features work at the pinned beta, and which require a thin direct binding?
- Can a terms-only acceptance be supported by the actual backend, or only by the fixture?
- Which source ambiguities should be proposed upstream before broadening support?

These decisions do not block a local L1/L2 fixture prototype. They do block claims about independent transaction interoperability or live spend.

## 15. How to use this package with Claude CLI

Start with [README.md](README.md). Run the source loader in plan mode, then fetch the pinned references into a new `reference_sources` directory. Read [CLAUDE_BUILD_PROMPT.md](CLAUDE_BUILD_PROMPT.md) into Claude's session. It directs Claude to build a new isolated project, verify the source facts, implement in gates, maintain evidence and stop transaction capability where source authority is missing.

This handoff is intentionally specific about what not to infer. The useful adapter is the one that knows when two offers mean the same thing, and can demonstrate when they do not.
