# Architecture recommendation: a bounded, bidirectional proposal bridge

Prepared 2026-10-25. This document is a proposed design, not a description of an existing implementation or an adopted standard. Source facts and exact field names must be reconciled with the separate OpenProposal, AdCP and AAMP code audits before the build brief is finalized.

## 1. What the product can honestly promise

Build an independent bridge with two public entry points and a shared deterministic core:

1. An **AdCP-facing gateway** accepts the pinned AdCP proposal operations. It serves offers supplied as OpenProposal documents only when an explicitly configured seller connector can provide the missing operational authority.
2. A **Bridge Profile-facing gateway** accepts a documented, project-specific request envelope containing an OpenProposal document and explicit actions/selections. It calls a native AdCP seller and projects the seller's responses into that profile.

An OpenProposal object is not itself a transport or an endpoint. Therefore the second interface must be called a **Bridge Profile interface**, not “the OpenProposal API.” Both parties must opt into this profile. No extra endpoint, selection key, signature rule, option-price calculation or root envelope should be presented as IAB-defined unless the pinned upstream specification actually defines it.

Offer three separately measured capabilities:

| Capability | What it proves | What it does not prove |
|---|---|---|
| Document conversion | A declared subset of one representation can be projected into the other, with traceable provenance and loss reporting | A buyer can transact, inventory is available, either body endorses the mapping |
| Negotiation interoperability | Both interfaces can request, refine and retrieve authoritative seller responses under the bridge profile | The translated offer can be booked or held |
| Transaction interoperability | A particular connector preserves the required terms, hold and acceptance guarantees through an authoritative seller operation | Universal compatibility across all sellers, transport versions, commercial terms or AAMP implementations |

The product should report a compatibility result per **operation and connector**, never a single “compatible” badge for the entire document. A useful product description is “a bidirectional OpenProposal–AdCP bridge for a documented compatibility profile.” A universal translator is a long-term design aim, not a launch claim.

## 2. Recommended implementation boundary

Use a small deterministic TypeScript service and library, with a PostgreSQL event and mapping store. Select and lock the supported Node LTS and dependency versions during the build's source/dependency verification stage; this document does not assert a current release number. JSON Schema validation, decimal arithmetic and canonicalization should use established libraries pinned in the lockfile and validated against the chosen upstream test vectors.

Reasons for this recommendation: one language across a reusable conversion package, MCP-facing server and web-based inspection demo; explicit typed boundaries; no Python/TypeScript impedance in the translation core. If the intended operational team is Python-first, the same architecture can be implemented in Python. Do not keep two translation cores in different languages.

Suggested packages:

- `profile`: the project's versioned private schema, compatibility policy and capability documents.
- `core`: pure parsing, validation, field mapping, price normalization and loss/provenance reporting.
- `adcp-client`: a pinned AdCP client binding; no assumption that the current SDK already includes the beta operations.
- `adcp-server`: the AdCP-facing tool handlers and response/error serialization.
- `bridge-api`: the project-specific OpenProposal document/action interface, represented by OpenAPI and JSON Schema.
- `connectors`: authoritative seller interfaces, one fixture connector first, one native AdCP connector, then separately qualified AAMP/OpenDirect connectors.
- `store`: tenant-scoped identities, immutable source artifacts, snapshots, mappings, operation ledger and outbox.
- `worker`: durable dispatch and reconciliation.
- `inspector`: a local demo that shows the two representations, each field's provenance, capabilities, losses and the actual operation transcript.
- `conformance`: fixtures, contract tests and reproducible result reports.

No LLM belongs in the authoritative conversion, price calculation, state machine, field defaults or commitment path. An optional explanation layer may summarize a result, but it must not alter the validated payload or decide that a rejected mapping is safe. Free-text briefs remain data; they cannot change bridge policy.

Do not make the AAMP buyer/seller repositories dependencies of the pure core. Treat each as a separately versioned connector and test target. A repository that returns mocked booking responses is a demo target, not a transactional backend.

## 3. Contracts and data model

The core input is an immutable **source artifact**, plus an explicit interpretation context:

```text
tenant_id / buyer_principal / seller_principal
source_protocol / source_profile / source_version / source_commit
source_document_id / source_revision / source_hash
source_bytes / content_type / received_at
requested_operation / caller_request_id
connector_id / connector_capability_revision
```

Persist the original bytes independently of any parsed object. Preserve numerical lexical forms and signed payload bytes where they matter. A normalized document is a derived object and cannot be substituted into an upstream signature check. Document provenance is not seller authorization.

Use a bridge-owned internal representation only for the supported semantic intersection. It should include:

- Parties and their authoritative identifiers, each with namespace and issuer.
- Seller product and package references, each tied to its source namespace and revision.
- Currency, price basis, unit, quantity, budget and relevant delivery dates, with explicit absent/unknown/present distinctions.
- A typed commercial-terms representation plus the exact authoritative terms payload/hash.
- Permitted choices and limits only when the source explicitly provides them.
- Current bridge operation state, separately from each upstream status and its provenance.
- Upstream hold identity, scope, authority, expiry and semantics when a real hold exists.
- Acceptance/assent/commitment evidence with the actor, operation and upstream acknowledgement.
- Immutable links to the source artifact, projected artifact, predecessor and origin operation.
- The exact capability profile and mapping-policy version used.

Never turn “not specified” into zero, false, unlimited, allowed, empty targeting, globally available, no hold or consent granted. Missing required information produces a typed unresolved field or an unsupported result. Do not invent identifiers for seller-owned objects. Bridge-local IDs must carry a distinct namespace and must not masquerade as seller identifiers.

Each mapping returns a **compatibility report**:

```text
operation: quote | refine | finalize | accept | ... (internal vocabulary)
decision: supported | supported_with_declared_extension | unsupported
profile_id / profile_version / mapping_version
source_version / target_version / connector_revision
fields[]: source_pointer, target_pointer, classification, reason, provenance
guarantees_preserved[]
guarantees_missing[]
blocking_reasons[]
opaque_extensions_preserved[]
required_authoritative_calls[]
```

The internal operation vocabulary is not an assertion that either standard exposes methods with those exact names. Wire method names must come from the pinned schema and connector bindings.

Field classifications should distinguish `exact`, `derived`, `represented_with_extension`, `opaque_preserved`, `unsupported` and `forbidden`. A field preserved opaquely has not been understood or enforced. That distinction must be visible in the UI and machine report.

## 4. A narrow first profile

Start with one seller, one buyer, one line item/package, one explicit currency, a fixed explicit CPM price, a defined impression quantity and/or budget relationship, and explicit start/end dates. Require all references used in the conversion to be fully resolved under the profile. Require a connector that can answer the requested operation authoritatively.

Initially exclude compound bundles, multiple pricing models, implicit defaults, dynamic fees, option-price deltas, ambiguous choice selection, cross-field conditions not represented by the profile, undefined acceptance semantics, signed artifacts requiring unsupported verification, unknown taxes and charges, and currency conversion. Exclusion means the input is rejected for that operation with an actionable reason; the source artifact may still be retained and inspected.

The bridge profile may specify a single-line-item root envelope and a namespaced selections sidecar. It must clearly label those as bridge conventions. It must not silently inject them into an upstream document and call the result normative OpenProposal.

Distinguish capabilities such as:

```text
document_projection
quote_request
seller_authorized_revision
exact_terms_finalize
inventory_hold
terms_only_commitment
hold_extension
acceptance
operation_reconciliation
idempotent_dispatch
upstream_signature_verification
```

Capability advertising is conditional on the pinned source version, connector and runtime configuration. If an upstream changes terms, fails a required guarantee or loses a capability, withdraw that operation from the advertised profile until requalification. Do not silently fall back to a weaker mode after the caller selected a stronger one.

## 5. Direction A: AdCP client to an OpenProposal-backed seller

1. Authenticate and authorize the AdCP caller for its tenant, buyer identity and seller connector.
2. Validate the request against the pinned AdCP schema. Reject unsupported protocol versions rather than guessing.
3. Load the connector's capability revision and preflight the requested operation. The source document alone cannot prove operational support.
4. Ask the authoritative seller connector for a quote, or load an explicitly authorized standing offer. A buyer's uploaded document is not sufficient seller authority.
5. Parse and preserve the OpenProposal artifact. Validate the bridge profile, resolve references, and emit the compatibility report.
6. Return an AdCP proposal only if the needed commercial facts and guarantees can be represented. Persist the source-to-target identity mapping and immutable snapshot before returning it.
7. For refinement, map only the supported changes. If the source authorizes local option selection, apply the precisely defined profile rule; otherwise ask the seller for a new authoritative offer. A buyer edit cannot be promoted to seller acceptance.
8. For finalize or acceptance, prove that the connector can preserve the exact agreed commercial terms and the required hold/commitment semantics **before any mutating call**. Revalidate expiry, party scope, references and concurrency token.
9. Dispatch the one authoritative seller mutation using an upstream idempotency mechanism and expected-revision/terms precondition when required. Store the intent first; store the acknowledgement and evidence afterwards.
10. Produce the AdCP result from the authoritative response. A seller rejection, changed terms or ambiguous timeout must not be turned into a successful acceptance.

A connector with only static OpenProposal documents can support document inspection and possibly an authorized fixed quote. It cannot support actual holds, acceptance or booking without a seller operation that supplies those facts. Offer a read-only mode for that connector.

## 6. Direction B: Bridge Profile client to a native AdCP seller

1. Authenticate the caller to the bridge's private interface and declare the profile version.
2. Validate the document, the namespaced action/selection envelope, actor authority and target seller.
3. Map a supported quote or refinement request to the exact pinned AdCP request shape. Do not equate a discovery request with a negotiation request.
4. Invoke the native seller. Preserve the complete response and source identifiers, including its immutable proposal lineage and any required definition pins.
5. Project only explicit supported facts into the OpenProposal representation. Preserve AdCP-specific guarantees in a documented extension or provenance envelope; do not drop them silently.
6. Return the projection plus compatibility report and bridge action affordances. A fixed AdCP quote does not imply that the seller offers every value of a selectable dimension. Do not infer an option-price table from multiple unrelated quotes.
7. On a client action, look up the original AdCP snapshot and current authority. Use the mapped source ID rather than reconstructing a new transaction from the projected document alone.
8. Execute the exact source operation. Reflect its result as a new bridge revision with original source evidence. An OpenProposal history entry is a projection of that evidence, not a replacement for it.

This direction requires a Bridge Profile-aware client. A generic parser of the OpenProposal draft will understand some fields but cannot be assumed to know the private action interface.

## 7. Identity, state and concurrency

Keep four separate concepts:

1. Source protocol state, copied with provenance.
2. Target representation state, derived under a documented mapping.
3. Bridge dispatch state, which records what the service did.
4. Commercial authority/effect, which can only be established by the authoritative seller response or independently verifiable evidence.

Recommended bridge dispatch states:

`VALIDATED → READY → DISPATCH_PENDING → DISPATCHED → CONFIRMED`

Alternative terminal or reconciliation paths: `REJECTED_PRE_DISPATCH`, `REJECTED_BY_UPSTREAM`, `OUTCOME_UNKNOWN`, `RECONCILING`, `CONFIRMED_AFTER_RECONCILIATION`, `MANUAL_REVIEW_REQUIRED`.

Do not name an internal state `BOOKED` unless it is backed by the required source acknowledgement. A network timeout does not mean failure; a successful HTTP response does not necessarily mean commercial acceptance.

Store mappings under a compound tenant/seller/protocol namespace. Preserve the original source ID and revision separately from the bridge ID. Never key a cache or database lookup solely by a proposal ID received from a caller. Bind every state transition to the acting buyer/seller principal, expected version and capability revision.

Use optimistic concurrency for user changes and a per-negotiation lock for mutating dispatch. Reject stale parent revisions instead of silently applying a change to a newer quote. Concurrent accept/refine, accept/decline and extend/expire operations must have deterministic allowed outcomes.

Use a durable operation ledger and transactional outbox. Record the intended effect, payload hash, upstream idempotency key, expected commercial-terms digest, expected source revision and actor identity before network dispatch. For AdCP ingress follow its normative seller/tenant, authenticated-agent and resolved account/BrandKey scope. Tool name belongs in the fingerprint, not a separate key namespace: reuse on another tool is a conflict. Resolve proposal-bound identity before cache lookup. Use normative JCS equivalence and exclusions; stable replay returns the original stored result, including a submitted response after task completion. Read/task APIs expose current state. Derive downstream keys per provider/trust principal rather than forwarding raw buyer keys. Reuse with a different fingerprint returns a conflict.

## 8. Holds, acceptance and failure recovery

An inventory hold is a seller-owned resource. The bridge cannot create one by writing a database row. Record the authoritative hold ID, scope, expiry and seller acknowledgement. Do not map terms-only commitment into an inventory hold. Treat expiry as a hard boundary with measured clock skew and a configurable minimum remaining lifetime.

A discovery or availability response is not a reservation. A successful finalize path may carry terms-only semantics when the source contract explicitly provides that mode; the profile and client must see the distinction. If the target expects a hold and the source cannot supply one, reject before mutation.

Repricing must not occur inside a path that promises fixed commercial terms. Comparing after dispatch is too late if the call can already commit. The connector must support a precondition or otherwise have a demonstrable contract that enforces the agreed terms atomically. “We can cancel afterwards” is not an equivalent guarantee.

For an uncertain mutating response:

- Do not automatically repeat a non-idempotent booking call.
- Reconcile by the upstream operation/request ID or a documented authoritative lookup.
- If the upstream provides idempotent replay, reuse the exact key and exact payload.
- If reconciliation is unavailable, mark the outcome unknown and prevent further conflicting actions.
- Require a recorded operator resolution when the effect cannot be established automatically.

Do not promise exactly-once execution across arbitrary remote systems. Promise durable intent, idempotent replay where the upstream supports it, and explicit unknown outcomes elsewhere. Do not create two actual bookings, one in each system, to simulate a bridge. There should be one authoritative commercial effect and a faithful projection of it.

## 9. Monetary and semantic correctness

Use exact decimal arithmetic and explicit currency/price units. Preserve source numeric tokens when signatures or canonical digests depend on them. The source protocol's own canonicalization rules remain authoritative; an internal IR serializer is not a substitute.

Do not assume a CPM is gross or net, that fees are included, that quantity is guaranteed, that a budget can be derived from quantity, or that dates share a timezone. Each must be explicit in the chosen profile or unsupported. No automatic currency conversion belongs in the first profile.

Require deterministic rounding and price application order before supporting any option delta. Where the draft has not defined them, a bridge convention may be introduced only as an opt-in extension with published tests and seller agreement. A local calculator cannot be treated as the seller's pricing authority.

Separate raw identity from semantic equality. Two payloads can represent equivalent values but have different signed bytes. A proof that both serialize to the same bridge-normalized form does not establish that either upstream will accept the result.

Round-trip guarantees must be scoped: for an approved subset, `normalize(source) == normalize(reverse(forward(source)))`; for opaque originals, retain the exact bytes separately. Do not promise byte-for-byte round trips after semantic modification. Any unsupported field that affects an operation blocks that operation even if its raw value is preserved in an extension.

## 10. Security and operational controls that matter to this bridge

Authenticate each protocol surface using its supported mechanism. Keep bridge identity distinct from represented buyer/seller identity. Enforce operation scopes and delegated authority at the boundary and again before dispatch. Do not forward one service's bearer token to another audience. Store secret references, not credentials, in proposal artifacts and audit logs.

All source document URLs, manifests, definition references and callbacks are untrusted. Use explicit origin allowlists or approved connector policies, TLS verification, bounded redirects, DNS/IP checks against local and metadata ranges, response size limits and content-type checks. Do not fetch arbitrary URLs merely because a proposal contains them.

Apply payload size, nesting, array length, numeric range and execution-time limits. Do not execute supplied code, schema hooks or free-text instructions. Extension data is data, not a plugin. Use strict tenant-scoped access checks for caches, mappings, event logs and downloadable artifacts.

Log redacted event metadata, mapping decisions, latency and outcome categories. Full documents may contain commercial terms and personal data; encrypt retained artifacts, define retention and restrict access. Observability should expose unsupported reasons and unknown outcomes, not silently normalize them into success.

Production transaction dispatch starts disabled. A connector is enabled only after its conformance report and authority model are approved by its operator. The local demo uses synthetic inventory and zero real spend. This is a functional deployment boundary, not a claim that a sandbox result proves live adoption.

## 11. Demonstration and test plan

The demo should use two truly different protocol surfaces around the same deterministic core:

- An AdCP test client talks to the bridge's AdCP server and a fixture OpenProposal seller connector.
- A Bridge Profile test client talks to the bridge API and a native AdCP test seller.

Show the request and response on each side, projected document, source snapshot, field-level mapping report, seller authority and final operation outcome. Label fixture sellers and synthetic inventory conspicuously. Do not show an animation of a document moving and call it end-to-end interoperability.

Required tests:

| Test class | Required evidence |
|---|---|
| Golden mappings | Source fixture, target fixture, exact profile and expected loss/provenance report |
| Property tests | Supported-subset round-trip normalization; no unauthorized field creation; stable monetary precision |
| Protocol contracts | Actual tool discovery/call/result envelopes; pinned schemas; declared versions; target error serialization |
| Stateful negotiation | Authoritative seller revisions, stale parents, unsupported buyer edits, lost capabilities |
| Money | CPM units, zero/negative/bounds, fractional values, currency mismatch, unsupported fee/tax, missing price basis |
| Holds | Real vs terms-only, expiry, clock skew, failed extension, scope mismatch, release failure |
| Mutation safety | Preflight rejection causes zero upstream mutation calls; changed terms are not accepted; unsupported pins block dispatch |
| Idempotency | Same-key same-payload replay, same-key changed-payload conflict, concurrent duplicate request |
| Recovery | Crash before dispatch, crash after send, response loss, upstream timeout, reconciliation and unreconcilable outcome |
| Authority | Buyer cannot invent seller assent; signed bytes retained; signatures not reissued by bridge; wrong actor rejected |
| Isolation | Same source IDs in different tenants/sellers cannot cross; cache and audit read controls |
| Input handling | Unknown extensions, oversized nested data, hostile reference URLs, malicious free text, malformed dates/numbers |

Use mocks for fault injection and deterministic fixtures, plus at least one genuine native AdCP protocol implementation for wire-level qualification. Keep test reports separate: a pure converter test, a synthetic seller integration, a real partner sandbox and production spend are different achievements.

CI should run formatting/type checks, schema validation, unit/property/contract tests, migration tests and the synthetic two-direction demo. Pin upstream fixtures and record their licenses. Produce machine-readable conformance results with commit SHA, source SHA, profile version, test count, excluded features and artifact hashes. A scheduled upstream drift job may report changes but must not automatically widen compatibility or replace source pins.

## 12. Delivery gates and practical sequencing

**Gate 0: source and contract lock.** Resolve immutable upstream commits, licenses, SDK support, operation schemas, the exact first profile and every unresolved semantic question. Produce a mapping matrix before coding conversion.

**Gate 1: read-only converter.** Implement source preservation, parsing, one strict profile, exact mapping reports and reverse projection. Pass fixtures and negative tests. No booking capability advertised.

**Gate 2: two-direction quote demo.** Implement the AdCP-facing tools and private Bridge Profile API. Integrate fixture seller authority and a native AdCP test seller. Demonstrate real requests on both interfaces.

**Gate 3: controlled transactional path.** Add durable state, holds, exact-terms preconditions, idempotency and reconciliation for a connector proven capable. Demonstrate zero duplicate effects and correct unknown outcomes under failure injection.

**Gate 4: independent partner sandbox.** Run a partner's actual client/seller implementation without patching it into agreement with the bridge. Record all profile-specific configuration and exclusions. Obtain permission to name the result.

**Gate 5: limited live use.** Enable a narrowly scoped production connector only after the operator authorizes spend/inventory actions and the audit/recovery process is ready. Report an actual live transaction only after authoritative evidence, not when the deployment starts.

**Gate 6: expand the profile.** Add option deltas, additional price models, multiple line items and further transports one at a time, each with explicit semantics and negative tests. Requalify after upstream revisions.

The root proposal should give effort ranges as planning estimates, conditional on staffing and partner access. Neither an LLM coding session nor a successful build guarantees a production-quality adapter.

## 13. Review questions the CLI must answer before committing a mapping

1. Which party owns this fact, and is the fact present or inferred?
2. Which exact source version defines it?
3. Is the target representation semantically equivalent, an explicit extension or a lossy projection?
4. Can the requested operation preserve the guarantee before a side effect occurs?
5. Does the configured connector actually enforce it, or only describe it?
6. What happens if the response is lost after the seller acts?
7. Can the operation be replayed safely, and how is that proven?
8. Can another tenant, seller, source revision or actor reuse the identifier incorrectly?
9. What must be visible to the buyer rather than hidden in a log?
10. What precise public claim does the resulting test justify?

If any answer is missing, the implementation should narrow its advertised profile and produce a concrete blocker. It should not fabricate an upstream rule to keep the happy path moving.
