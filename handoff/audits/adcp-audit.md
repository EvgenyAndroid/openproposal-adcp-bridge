# AdCP adapter audit

Audit date: 25 October 2026. This is an engineering assessment, not a claim that an adapter has been built or certified. Read-only inspection of pinned upstream source, JSON Schemas, documentation and tests was performed. No seller inventory was reserved or booked.

The pinned sparse checkout is present at `adapter_work/adcp_checkout`. Its five central request/contract schemas were parsed locally as JSON and their required keys matched the inspection above. This is a structural inspection, not execution or conformance validation. The source checkout was left unmodified.

## 1. Finding

A bidirectional bridge is technically plausible for an explicitly bounded commercial profile. It cannot be a universal, lossless converter merely by renaming fields. AdCP has seller-authored commercial snapshots, authenticated account scope, operation semantics, asynchronous work, idempotency, and reservation/acceptance boundaries. A bridge must either preserve these guarantees through a genuine backend or reject an operation before dispatch.

The product should have three distinct capabilities:

1. **Read-only projection:** render an AdCP proposal as an OpenProposal view, and inspect an OpenProposal object as a candidate AdCP mapping. This proves document compatibility only.
2. **AdCP-facing seller adapter:** expose AdCP operations over an authorized OpenProposal backend plus an explicitly implemented binding and reservation/booking connector. This makes the adapter responsible for the AdCP guarantees it advertises.
3. **OpenProposal-facing adapter:** accept a project-defined OpenProposal action envelope and call a real AdCP seller. Until Tech Lab adopts a binding, this is this project's binding, not an official OpenProposal wire protocol.

Do not conflate document projection, simulated execution, upstream sandbox execution, independent endpoint interoperability, and live spend. Each needs a separate evidence label.

## 2. Verified baseline

| Item | Verified value | Source |
|---|---|---|
| AdCP integration baseline | `v3.3.0-beta.0` | [Release](https://github.com/adcontextprotocol/adcp/releases/tag/v3.3.0-beta.0), published 22 Oct 2026 12:36:56 UTC |
| Immutable commit | `83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc` | [Commit](https://github.com/adcontextprotocol/adcp/commit/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc), 22 Oct 2026 08:30:31 UTC |
| Release scope | Development/staging, not production; protocol-first | Release quote: “SDK support follows this cut.” |
| Latest stable at inspection | `v3.2.7`, published 24 Oct 2026 19:47:51 UTC | [Release](https://github.com/adcontextprotocol/adcp/releases/tag/v3.2.7) |
| Observed main | `b581a505631830e1ae714fcaf68b47b48c23e665`, 25 Oct 2026 18:10:29 UTC | [Commit](https://github.com/adcontextprotocol/adcp/commit/b581a505631830e1ae714fcaf68b47b48c23e665); creative approval startup policy. This is not the beta baseline. |
| Repository runtime requirements | Node `>=24 <25`, package manager `npm@10.9.4`; dependencies include `@adcp/sdk` `16.2.0`, MCP SDK `1.32.1` | [package.json](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/package.json), last modified 22 Oct 2026 |

The package's SDK dependency does not establish support for every beta 3.3 feature. Check feature support against the exact SDK package and schemas before using its generated types or handlers. Treat protocol version, SDK package version, and adapter mapping-profile version as separate dimensions.

## 3. Exact operation surface

All paths below are under the immutable AdCP commit above. `static/schemas/source` is the authoring schema tree; build or consume the corresponding resolved bundle rather than assuming references resolve from an arbitrary current online URL.

| Adapter intent | AdCP operation and authoritative schema | Important boundary |
|---|---|---|
| Discover endpoint support | `get_adcp_capabilities`, plus MCP `tools/list` or A2A Agent Card | A capability document does not itself give seller-account authority. Use live tool names and declared feature support. |
| Produce initial seller proposals | `request_proposals`, `media-buy/request-proposals-request.json` | Required `idempotency_key` and `brief`; `criteria` is optional. No initial `ask` or `constraints` field. `account`/`brand` obey the schema's union rules. |
| Change a proposal | `refine_proposals`, `media-buy/refine-proposals-request.json` and `proposal-refinement.json` | `refinements[]` has 1–25 entries, unique source proposal IDs, ordered results. Revisions create new immutable IDs and preserve parent linkage. |
| Commit seller terms / obtain reservation | `refine_proposals` with `action: "finalize"` | A separate operation from buyer acceptance. All-finalize batches are all-or-none. Do not issue a committed snapshot before its required backend state exists. |
| Extend a hold | `refine_proposals` with `action: "extend_hold"` | Experimental and capability-gated. Same commercial terms; successor inherits original hold start time. Not a new finalize or a reset clock. |
| Accept / book | `accept_proposal`, `media-buy/accept-proposal-request.json` | Required `idempotency_key`, `account`, `proposal_id`, `proposal_terms_digest`. Accept exactly the committed snapshot after preflight. |
| Read proposals | `list_proposals` | Use the seller's supported read surface rather than inventing `get_proposal`. IDs must remain tenant/seller scoped. |
| Stop pursuing proposals | `decline_proposals` | Terminal feedback is not an in-place mutation of the original canonical proposal. Keep lifecycle feedback separately. |
| Legacy discovery / compatibility | `get_products` | Do not make this the preferred new 3.3 negotiation API. Its 3.x compatibility arms have different guarantees. |
| Legacy booking | `create_media_buy` | Do not call it after accepting a proposal. Avoid double booking. A legacy connector needs its own explicit compatibility contract. |

**Concrete revision fields:** `proposal_id`, `action`, `change_kind`, `constraints`, `product_changes`, `alternatives`, `ask`, `criteria`, `remove_media_buy_frequency_cap`. The constraints supported by the inspected schema are `total_budget`, `cpm`, `impressions`, and `flight`. A general arbitrary OpenProposal field mutation is not automatically an AdCP typed constraint.

**Constraint evaluation targets:**

- `total_budget` checks a present aggregate `commercial_terms.total_budget`, exact currency, and inclusive bounds.
- `cpm` requires every purchase to carry fixed CPM/vCPM pricing in the specified currency at or below the ceiling. An auction price or missing price does not satisfy it.
- `impressions` requires contracted impression counts on every purchase, with the sum at or above the requested minimum.
- `flight` checks concrete start/end instants. An `asap` start cannot prove a deadline.
- Alternative proposals require distinct commercial terms and digests, not just different display names.

This is a useful initial mapping profile. Unsupported OpenProposal fields should remain preserved in an opaque source record and be rejected for executable translation if they alter obligations.

## 4. Canonical commercial model: fields the bridge cannot invent

| AdCP object / field | Verified shape / meaning | Design consequence |
|---|---|---|
| `CanonicalProposal` | Required: `proposal_id`, `proposal_kind`, `proposal_status`, `name`, `commercial_terms`, `terms_digest` | A source OpenProposal identifier is not automatically a valid seller-authored AdCP identity. Maintain an explicit ID map. |
| `proposal_kind` | `new_media_buy`, `media_buy_update`, `media_buy_cancellation` | Start with new buys. Amendment/cancellation require original MediaBuy linkage and revision control. |
| `proposal_status` | `draft`, `committed`, `accepted` | Do not translate every OpenProposal state to one of these by spelling similarity. Preserve independent workflow state. |
| `parent_proposal_id` | Immediate predecessor for each refinement result | Materialize new snapshots from an event log, never overwrite an earlier accepted or committed object. |
| `commercial_terms` | Required `brand`, `purchases`, `start_time`, `end_time` | Missing identity, resolved flight, or purchases is an executable-mapping blocker. |
| Each purchase in terms | Required `product_id`, `pricing_option_id`, resolved `pricing`, `start_time`, `end_time` | The seller/connector must supply real product and price-option identities. A generated UUID cannot stand in for authorized catalog identity. |
| `terms_digest` | `sha256:` plus base64url SHA-256 over RFC 8785 JCS serialization of `commercial_terms` | Recompute exactly over typed terms. Never reuse an OpenProposal signature or whole-document hash here. |
| `definition_pins[]` | Entries contain `ref_kind`, `reference`, `content_digest`; optional source version | Preserve seller authorship and verify covered external definitions. This is separate from the commercial digest. |
| `forecast` / narrative | Outside the commercial envelope | Do not turn forecast volumes or sales prose into contracted delivery. Keep measured/forecast/guaranteed values distinct. |
| `accepted_at`, `media_buy_id`, purchase bindings | Actual seller execution result | Never fabricate them at translation time. A successful JSON conversion is not booking acceptance. |

Prices require exact currency, units, rate model, fee inclusion, precision, and volume semantics. The initial profile should choose one explicit rate type and one purchase shape. Do not automatically convert currency or round a price to fit another model.

AdCP's schema permits execution-time `total_budget` for scalable proposals and `daily_budget_cap` / timezone at acceptance. This does not authorize repricing. A bridge must distinguish fixed commitments from budget-scalable offers and define which profile it supports.

## 5. Non-equivalent guarantees and mandatory rejection cases

### Seller authority and local composition

An OpenProposal buyer may select values inside a declared offer. That selection does not authorize the bridge to forge an AdCP seller's successor snapshot. One of two things must happen: the bridge is an authorized seller agent with deterministic, enforceable authority to issue that successor; or it calls the AdCP seller to obtain one. A buyer-side view of selectable terms cannot silently become seller commitment.

In the reverse direction, a single AdCP snapshot does not prove that nearby prices or targeting choices form an authorized selectable option space. Export the known snapshot as a restricted offer. Advertise selection only from explicit seller-authorized rules or enumerated options. Never use an LLM to infer legal price ranges from prose, sample prices, or a few previous quotes.

### Finalize and holds

Normative compact finalize preserves the entire `commercial_terms` object. The inspected guide's legacy-compatibility section expressly requires adapters to guarantee this before dispatch. The known contradictory overview wording is not a license to reprice.

The implementation must track three different reservation states:

1. No reservation: draft.
2. Terms-only commitment: `hold_semantics: "terms_only"` or `hold_policy.available: false`; this is a 3.3-aware path and still has an acceptance deadline.
3. Inventory reservation: confirmed backend hold, potentially ranked if explicitly supported.

The bridge must not claim an inventory hold where the backend only records terms. A reserved term must not be downgraded to a best-effort offer. Ranked holds are not equivalent to guaranteed first-position holds. An asynchronous pending finalize has not yet reserved inventory.

MVP recommendation: use one seller and one proposal per mutating request. Either build a genuine atomic reserve/commit backend, or expose a clearly gated terms-only profile where the counterpart supports it. Reject multi-seller transactional batches rather than claiming distributed atomicity that the protocol does not provide.

### Definition pins

Pins apply to covered third-party references in new-buy and amendment terms for callers negotiating 3.3+, not every identifier in a proposal. They are seller-authored and cannot be supplied by a buyer request. Cancellation proposals carry none. Finalize and acceptance resolve them again. Changed definitions and unavailable definitions are different outcomes.

If the OpenProposal backend cannot identify and reproduce the required reference definition, the executable translation fails. Retaining an opaque pin in adapter storage does not verify it.

### Legacy API rejection

The inspected AdCP guide contains an unusually relevant adapter rule: proposal-level budget constraints cannot be projected onto legacy product-discovery budget filters. Similar JSON syntax does not imply equal semantics.

Reuse the pattern of a project-local **pre-dispatch result** with `dispatched: false`, every incompatible RFC 6901 field path, lost-guarantee identifiers, and recovery choices. The AdCP example's `PRE_MUTATION_UNSUPPORTED` is expressly not an AdCP wire error code. Keep the adapter's diagnostic envelope separate from valid upstream errors.

## 6. Transport, authorization and retries

AdCP supports both MCP and A2A, but protocol/task semantics remain above transport. For an MVP, implement one transport thoroughly, preferably MCP, and keep transport-neutral handler inputs. Add the A2A profile later without reinterpreting business states.

The inspected calling guide specifies MCP `tools/call` and typed `structuredContent`. The A2A 1.0 profile uses extension `https://adcontextprotocol.org/extensions/adcp/v3` and one invocation DataPart `{skill, input}`. A2A transport task completion may still carry AdCP `status: "submitted"`. Poll the AdCP task, not the completed transport task.

Design requirements:

- Authenticate each edge separately. Never forward ambient bearer tokens to another host.
- Bind a logical tenant, authenticated principal, seller account, source endpoint, and authorized brand before executing a mutation.
- Keep source-account identity distinct from adapter-internal identity. Do not merge `AccountRef` union variants.
- Preserve the exact logical operation's idempotency scope and canonical payload fingerprint. Changed payload means a new key; retry of the same ambiguous operation means the same key.
- Persist source command, downstream key, state transitions, and response before acknowledging completion. Use a transactional outbox and reconciliation worker.
- After timeout, classify the outcome as unknown until reconciled. Never fall back from `accept_proposal` to `create_media_buy` to “ensure” a booking.
- Treat caller prose such as `ask` as untrusted input, never as spending permission or executable mapping instructions.
- A terms digest is integrity evidence, not authentication, delegation, or a transferable reservation.

## 7. Concrete code and tests that exist upstream

These files were read at the pinned beta commit:

| File | What it contributes |
|---|---|
| `server/src/training-agent/proposal-negotiation-profiles.ts` | Deterministic ask-only, typed, constrained, and hold-failure behavior; SDK-assisted successor creation. This is a sandbox policy implementation, not a production reservation system. |
| `server/tests/unit/proposal-negotiation-profiles.test.ts` | Capability distinctions, three-to-two alternative counteroffer, duplicate-term detection, budget/currency failures, finalize, acceptance, amendment and cancellation scenarios. |
| `server/src/training-agent/index.ts` | Tenant MCP routes and bearer/request-signing arrangements. Full server has broad unrelated dependencies; do not copy it wholesale into a small adapter. |
| `server/src/training-agent/tenants/router.ts:1452` | Exact profile route declarations. The profile registry is wired into tenant MCP handlers later in this file. |
| `tests/proposal-negotiation-guide.test.cjs` | Documentation contract/example checks, including canonical terms digests. |
| `tests/definition-pin-vectors.test.cjs`, `tests/hold-policy.test.cjs`, `tests/hold-policy-vectors.test.cjs` | Relevant test paths declared in the package's schema suite; inspect and reuse their test intent before relying on them. Existence via package reference is not proof these tests pass. |

The guide advertises routes `/sales/profiles/typed-negotiation/mcp`, `/sales/profiles/constrained-seller/mcp`, and `/sales/profiles/finalization-failure/mcp` on `test-agent.adcontextprotocol.org`. Availability/auth should be probed during the build; no live call or execution was performed in this audit. The corresponding route test says profiles can be dark by default in production. Do not make an external sandbox a required unit-test dependency.

Candidate local test command after clean, pinned dependency installation:

```sh
npx vitest run --config server/vitest.config.ts server/tests/unit/proposal-negotiation-profiles.test.ts
```

This command is proposed from the repository's test layout, not reported as executed. The adapter should have its own small deterministic fixture suite and optionally run the upstream scenario as a separate conformance job.

## 8. Test requirements for the bridge

Minimum success cases: one fixed-rate purchase; exact currency/units; initial proposal; one typed revision; frozen-term finalize; acceptance; exact retry; unknown-outcome reconciliation; immutable parent chain; source-preserving export and reimport.

Minimum negative cases: unknown product, absent price-option mapping, unsupported selectable field, cross-field-invalid combination, hidden fee, float/digest mismatch, missing definition, changed definition, unavailable definition server, invalid account union, wrong tenant, missing delegation, expired proposal, double finalize with a new key, partial batch reservation failure, same key/different body, downstream timeout, duplicate webhook, out-of-order notification, untrusted callback URL, terms-only passed as held inventory, ranked hold presented as guaranteed, accepted object edited in place, forecast volume mapped to contracted impressions, and arbitrary source extension silently dropped.

Every test should record which native guarantee it verifies. “Round trip returns the same JSON” is insufficient: some projections can return identical bytes while having lost reservation, authority, or acceptance semantics.

## 9. Evidence index

Dates below are file modification timestamps returned by GitHub for the pinned file, except where explicitly identified as release dates. Links are immutable. Short quotations are kept below 15 words each.

| Source | Date | Short quote / evidence |
|---|---|---|
| [Release](https://github.com/adcontextprotocol/adcp/releases/tag/v3.3.0-beta.0) | 22 Oct 2026 | “SDK support follows this cut.” |
| [Canonical proposal schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/core/canonical-proposal.json) | 19 Oct 2026 | “commercial_terms is the sole authoritative commercial envelope” |
| [Commercial terms schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/commercial-terms.json) | 21 Oct 2026 | “Seller-authored integrity pins” |
| [Proposal refinement schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/proposal-refinement.json) | 14 Oct 2026 | “Hard requirements for every revised proposal.” |
| [Request proposals input](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/request-proposals-request.json) | 19 Oct 2026 | Required keys: `idempotency_key`, `brief`. |
| [Refine proposals input](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/refine-proposals-request.json) | 14 Oct 2026 | “results preserve request order.” |
| [Accept proposal input](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/accept-proposal-request.json) | 21 Oct 2026 | Required includes `proposal_terms_digest`. |
| [Purchase schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/media-buy/product-purchase.json) | 29 Sep 2026 | Required includes `product_id`, `pricing_option_id`. |
| [Hold policy schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/core/hold-policy.json) | 17 Oct 2026 | “Durations, extension, and ranking describe a hold” |
| [Definition pin schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/core/definition-pin.json) | 21 Oct 2026 | Required: `ref_kind`, `reference`, `content_digest`. |
| [Negotiation guide](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/product-discovery/proposal-negotiation.mdx#legacy-budget-compatibility-normative) | 19 Oct 2026 | “Otherwise it MUST reject before dispatch” |
| [Refine reference](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/refine_proposals.mdx) | 17 Oct 2026 | “Finalization is seller commitment, not buyer acceptance.” |
| [Accept reference](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/accept_proposal.mdx) | 21 Oct 2026 | “It MUST NOT silently substitute products or reprice.” |
| [Calling guide](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/protocol/calling-an-agent.mdx) | 12 Oct 2026 | “AdCP task state is an **application-layer** contract.” |
| [Training profiles](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/server/src/training-agent/proposal-negotiation-profiles.ts) | 30 Sep 2026 | `evaluateTrainingProposal`, `createProposalSuccessor` inspected. |
| [Training tests](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/server/tests/unit/proposal-negotiation-profiles.test.ts) | 30 Sep 2026 | “creates a committed immutable successor on finalize” |

Not found in this audit: a published assertion that SDK16.2.0 implements every 3.3 beta capability; an approved official OpenProposal-to-AdCP binding; authority to migrate an unrelated seller's hold merely by copying its digest. The last is explicitly excluded by the negotiation guide's delegation discussion.

## 10. Mandatory implementation corrections from handoff review

The exact security guide path is **`docs/building/by-layer/L1/security.mdx`**, not `docs/protocol/security.mdx`. It was inspected at the beta commit, last modified 20 October 2026. [Immutable source, idempotency section](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/building/by-layer/L1/security.mdx#idempotency). Short quote: “Reusing a key on another tool is a different payload”.

### Idempotency must match native AdCP semantics

- At AdCP ingress, the replay namespace is the seller/tenant, authenticated agent, resolved account (or the proposal-bound BrandKey), and key. **Do not add the tool name as a namespace partition that permits the same key to execute another tool.** The same key reused for another tool must conflict. Include the tool identity in equivalence checking.
- Refine and decline requests resolve the proposal's authenticated account/BrandKey binding before cache lookup. Do not substitute a caller-supplied ambient account or allow cross-account proposal batches.
- “Same semantic payload” is too loose. Use normative JCS canonical equality. The closed exclusion list is `idempotency_key`, `context`, `governance_context`, and `push_notification_config.authentication.credentials`. All other request-body values remain significant, including `ext` and missing-versus-null. Keep this hash distinct from `terms_digest`.
- Persist the original success response. An exact replay of an originally `submitted` operation still returns that original submitted payload after completion; current task state comes from polling/readback. Inject `replayed: true` in the supported envelope/result position.
- Preserve the downstream key chosen for one logical effect, but derive or independently issue it per downstream provider/trust principal. Do not forward the buyer's raw key across a different trust principal's boundary.
- Declare and enforce replay retention. Never expire an unresolved claim into “new request.” Avoid disclosing payload differences through an `IDEMPOTENCY_CONFLICT` response.

Relevant security-guide lines: 398–408 (scope and tool reuse); 417–428 (immutable replay); 430–433 (durability/TTL); 463–485 (downstream boundary and fingerprint).

### Terms-only is feasible, but requires explicit advertised semantics

Use one of these mechanisms, not a private flag alone:

1. Declare `media_buy.proposal_refinement.hold_semantics: "terms_only"` and list experimental feature `media_buy.delegated_composition`.
2. Declare experimental feature `media_buy.hold_policy` and emit an authoritative draft `hold_policy: {"available": false}` carried unchanged into the committed successor. This per-proposal route does not require also listing `media_buy.delegated_composition`.

The default with neither declaration is inventory-hold semantics. Effective terms-only committed proposals must not be emitted to a caller below 3.3: fail with task-level `UNSUPPORTED_FEATURE`. A terms-only finalize does not return `hold_unavailable`; unavailable inventory may instead cause acceptance to fail with `PRODUCT_UNAVAILABLE`, without repricing or substitution. `expires_at` is the acceptance window. These are test requirements for the single-purchase profile.

Sources: [capabilities schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/protocol/get-adcp-capabilities-response.json), `media_buy.proposal_refinement`; [refine reference](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/refine_proposals.mdx), lines 198 and 259–261; [experimental declaration rule](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/protocol/get_adcp_capabilities.mdx#experimental_features).

### Wire version, errors and terminal decline

- `adcp_version` uses release precision, not a full package semver. For example, normalizing bundle version `3.3.0-beta.0` gives `3.3-beta.0`; negotiate a value the endpoint actually supports and validate the response against the served version. Never send the full package version blindly. [Version envelope schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/core/version-envelope.json).
- Schema validity alone is insufficient for AdCP errors: the shared backward-compatible schema can accept omissions forbidden for newer producers. In particular, 3.2+ producers must emit `recovery`. Validation `issues[].pointer` uses RFC 6901, while legacy `field` must be the first pointer translated to JSONPath-lite. `PRE_MUTATION_UNSUPPORTED` remains a local report discriminator. [Error schema](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/static/schemas/source/core/error.json).
- Do not claim `mutation_outcome: "not_applied"` after an ambiguous dispatch or in-flight write. It needs the schema's explicit pre-commit evidence. Unknown outcomes require a fenced key and reconciliation. This field is independent of recovery classification.
- `decline_proposals` must enforce a terminal fence, not just append feedback. A later refine/accept/new logical legacy create for that proposal returns `INVALID_STATE`; declining an already executed proposal returns `unable`. A new-key repeat decline preserves the first reason/detail and returns `declined`; exact retries retain the original replay result. [Decline task reference](https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/decline_proposals.mdx).
- A one-refinement private profile is acceptable as a declared preview limit, but do not label it full AdCP conformance simply because its error and success JSON validates. It rejects portions of the native 1–25-entry operation surface; capability and profile documentation must disclose that restriction.
