# OpenProposal source audit for an AdCP bridge

Audit date: 2026-10-25. Scope: public OpenProposal draft, repository, examples and relevant comments. This is an engineering audit, not an adopted binding or an endorsement by either body.

## Decision

A bridge can be built, but the first implementation must publish its own versioned **compatibility profile**. The current OpenProposal draft supplies an object model, not an executable agent protocol, complete schema, calculation engine or acceptance contract. A bridge cannot derive those missing rules without making choices. Those choices must be explicit, testable and distinguishable from the IAB draft.

Start with two-way **inspection and projection**, preserving the original document and reporting every unrepresented field. Add seller-authorized transactions for a small supported subset. Do not equate preservation of a source artifact with lossless behavioral interoperability.

The safest transaction subset is one resolved line item, one positive CPM price row, one currency, fixed/default choices, a spend commitment, explicit flight timestamps, seller-controlled current availability, a configured identity mapping and a configured seller execution backend. No FX, price percentages, flat fees, bundles, cross-channel guarantees, free-text legal-term interpretation, generic out-of-envelope negotiation or unverified holds in the first transaction milestone. Read-only import may cover more fields than executable conversion.

## Pinned evidence and source distribution

| Item | Exact reference | Date | Finding |
| --- | --- | --- | --- |
| Tagged draft | https://github.com/IABTechLab/OpenProposal/tree/cd63a32914b8ab8876a59cb64751edb98d83dd69 | Tag created 2026-09-24 15:14:49 UTC; annotation says published for comment 2026-09-22 | `v3.0-draft-1` resolves through annotated tag `0649c6a7fc5d7116a00de895af022c29a9fa7cbd` to this commit. |
| Current main inspected | https://github.com/IABTechLab/OpenProposal/tree/44dfaaf618736219426c311ec997b6d37e94b950 | 2026-10-09 14:37:08 UTC | Latest merge adds a bootcamp label. Use this immutable commit for the licensed source pack. |
| Last main spec edit | https://github.com/IABTechLab/OpenProposal/commit/c448618ffd7fb03f44e22c8dd6913c82102c1a0f | 2026-09-24 16:23:38 UTC | Editorial anonymization of company names and the catalog reference. |
| Tagged license | https://github.com/IABTechLab/OpenProposal/blob/cd63a32914b8ab8876a59cb64751edb98d83dd69/LICENSE | Present in tagged snapshot | Quote: “No licence is granted to anyone in respect of this material.” Do not redistribute this snapshot as if its license were Apache or CC BY. |
| Main license | https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/LICENSE | Current inspected main; license correction dated 2026-09-24 | Specification is CC BY 3.0; code in `scripts/` and `.github/workflows/` is Apache 2.0 with `LICENSE-CODE`. Preserve the two categories. |
| Main specification | https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/spec/openproposal-3.0.md | Last file change 2026-09-24 | Quote: “It is not a ratified IAB Tech Lab standard”. |
| Schema readme | https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/schema/README.md | Inspected 2026-10-25; repository snapshot above | Quote: “Schemas are not published with this first draft”. |

Use `openproposal-main` as the authoritative implementation input; retain the tag only as audit evidence. Source-lock identity should carry both `draft_label: v3.0-draft-1` and the actual main commit. Do not claim the main archive is byte-identical to the tag. A local diff of the specification found only the added version/date header, added license notice, and the anonymized `catalog_ref` example. The main specification SHA-256 is `3682e3bfcda00671bbd1af15574643ca130f972f9d991cfef99b283bb6136373`.

## What the repository actually contains

- The normative material is Markdown prose and tables. `schema/` contains a README, not a JSON Schema.
- Four upstream YAML examples describe a proposal, a display line item, a CTV line item and an audio line item. They are separate excerpts, not a single complete payload.
- The only application-like Python file on main is `scripts/check_appendix.py`, a documentation consistency checker. There is no OpenProposal service, agent transport handler, buyer/seller runtime or booking implementation in this repository.
- `.github/workflows/validate.yml` parses YAML and compares the field index with the body. YAML parsing does not validate the draft's business constraints, schema completeness, prices, acceptance or inventory.
- `scripts/check_appendix.py` reports 69 unique field keys because it skips the grouped validity row and collapses the two `status` occurrences. The draft presents 71 field-table rows, not 71 independent top-level JSON keys. Never use this checker as the bridge validator.

Exact source paths: [`schema/README.md`](https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/schema/README.md), [`examples/`](https://github.com/IABTechLab/OpenProposal/tree/44dfaaf618736219426c311ec997b6d37e94b950/examples), [`scripts/check_appendix.py`](https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/scripts/check_appendix.py), [CI](https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/.github/workflows/validate.yml).

## Object shape: supported facts versus bridge choices

The draft has two conceptual levels: proposal and independently buyable line items. Each line item has exactly one channel. Commercial values may not inherit from the proposal or sibling lines. A buyer may select a subset unless binding terms mandate linked execution. Summary and full representations differ; full representation must resolve catalog references.

**Root shape is incomplete.** Section 2 names “Line Items[]” in a diagram, but the field tables do not name a `line_items` JSON property or its cardinality. Neither the proposal YAML nor the line-item YAMLs shows their join. A bridge must define its own wrapper rather than pretend an agreed combined root schema already exists. [Issue #31](https://github.com/IABTechLab/OpenProposal/issues/31), created 2026-10-08 11:19:15 UTC, proposes `line_items[]` and parent identities on each line item; it is open, not adopted.

**Recommended private wrapper, not an upstream object:** retain `proposal` and `line_items` separately under a named bridge envelope; keep the unmodified upstream payload bytes, resolved source commit, retrieval time, authenticated source and its content hash. Keep composition choices in a bridge-owned sidecar rather than silently adding proposed `selected`/`value` keys to the draft. Clearly label any nested compatibility export that uses `line_items` as this bridge's profile.

**Requiredness is incomplete.** The draft specifies `description`, conditional `brief_ref`, selectable structure and commitment keys more clearly than most whole-object fields. The bridge profile must list its own required fields and classify failures as profile errors, not falsely assert that upstream marks every one REQUIRED.

**Reference rules:** `catalog_ref` replaces an inline field value, carries a seller namespace/collection/entry/version, must be version-pinned and must resolve during discovery. At `agreed`, the stored artifact must contain resolved values. The draft's summary leaves references unresolved. A bridge must preserve both source reference and resolved value/provenance outside the final upstream field, reject unresolved references for executable conversion, limit recursion and fetch targets, and avoid mapping catalog versions directly to AdCP definition pins without checking what each covers.

Body anchors and local source lines: §2 L55–70; §2.1 L71–91; §2.2 L92–111; §3 L115–168; §4 L172–204; §5 L208 onward. Line numbers refer to the pinned main specification; verify after any source update.

## All 71 field-table rows and bridge handling

This inventory is exhaustive for the draft's Appendix A rows. It is not a claimed one-to-one AdCP map. The bridge must separately validate the target AdCP schema and required target fields. Every row is preserved in the source record regardless of whether it is executable. In the policy column, “preserve” means source evidence only, “map” requires a documented target equivalent, and “authority” means a real authenticated party or backend must supply the assertion.

| # | Scope | Field-table entry | Section | Marker | Bridge policy |
| --- | --- | --- | --- | --- | --- |
| 1 | proposal | `proposal_id` | 4.1 Identity and lifecycle | `immutable` | Preserve; namespace composite identity; never reuse as an AdCP proposal ID. |
| 2 | proposal | `version` | 4.1 Identity and lifecycle | `derived` | Preserve source revision; map to immutable target snapshots, not a shared counter. |
| 3 | proposal | `seller_id` | 4.1 Identity and lifecycle | `immutable` | Authority: exact configured registry/identity mapping required. |
| 4 | proposal | `seller_name` | 4.1 Identity and lifecycle | `immutable` | Preserve legal name from source registry; not an authority lookup key. |
| 5 | proposal | `type` | 4.1 Identity and lifecycle | `immutable` | Preserve standard/custom; not an AdCP proposal-type equivalence. |
| 6 | proposal | `status` | 4.1 Identity and lifecycle | `derived` | Preserve proposal state; never derive agreement from mere conversion. |
| 7 | proposal | `assent` | 4.1 Identity and lifecycle | `derived` | Preserve opaque source evidence; never fabricate WS1 signatures. |
| 8 | proposal | `valid_from` · `valid_until` | 4.1 Identity and lifecycle | `seller-set` | Map offer window only; do not reuse as campaign flight. |
| 9 | proposal | `brief_ref` | 4.1 Identity and lifecycle | `supplied` | Preserve reference; custom requires it; actual brief needs authorized retrieval. |
| 10 | proposal | `negotiation_history[]` | 4.1 Identity and lifecycle | `derived` | Preserve append-only source log; separate bridge and backend actors. |
| 11 | proposal | `description` | 4.2 Agent comprehension | `seller-set` | Project as descriptive text; never use free text as binding constraint. |
| 12 | proposal | `specifications` | 4.2 Agent comprehension | `seller-set` | Preserve opaque object/text; typed target mappings only. |
| 13 | proposal | `best_for[]` | 4.2 Agent comprehension | `seller-set` | Advisory only, not a hard targeting/match condition. |
| 14 | proposal | `not_suitable_for[]` | 4.2 Agent comprehension | `seller-set` | Advisory only; do not silently convert to mandatory exclusions. |
| 15 | proposal | `seasonality_notes` | 4.2 Agent comprehension | `seller-set` | Descriptive only; no automatic schedule or price rule. |
| 16 | line_item | `line_item_id` | 5.1 Identity | `immutable` | Preserve with seller/proposal scope; no assumed global uniqueness. |
| 17 | line_item | `status` | 5.1 Identity | `derived` | Preserve per-line state; sold_out is not whole-proposal expiry. |
| 18 | line_item | `channel` | 5.1 Identity | `immutable` | Explicit channel/format crosswalk; reject unsupported channel for execution. |
| 19 | line_item | `properties` | 5.2 Inventory composition | `selectable` | Map certified fixed selection; preserve declared option space in sidecar. |
| 20 | line_item | `content_detail` | 5.2 Inventory composition | `seller-set` | Descriptive source content; explicit content taxonomy mapping if used. |
| 21 | line_item | `environments` | 5.2 Inventory composition | `selectable` | Explicit allowlisted environment crosswalk; no inferred equivalence. |
| 22 | line_item | `audiences` | 5.3 Audience reach | `selectable` | Preserve provenance/IDs; seller-approved target mapping and data permissions. |
| 23 | line_item | `addressable_scale` | 5.3 Audience reach | `derived` | Authority: current source recomputation; no invented reach. |
| 24 | line_item | `activation_route` | 5.3 Audience reach | `selectable` | Explicit capability; clean_room/id_partner are not implicit connectors. |
| 25 | line_item | `buyer_supplied` | 5.3 Audience reach | `supplied` | Split nested seller permissions from buyer data; restrict data egress. |
| 26 | line_item | `formats` | 5.4 Creative requirements | `selectable` | Registered format mapping required; do not equate free-text format names. |
| 27 | line_item | `specs` | 5.4 Creative requirements | `seller-set` | Preserve resolved registry specification; no invented channel schema. |
| 28 | line_item | `third_party_tags` | 5.4 Creative requirements | `seller-set` | Preserve as seller policy; explicit semantic mapping required before execution. |
| 29 | line_item | `creative_delivery` | 5.4 Creative requirements | `seller-set` | Endpoint/method capability mapping; authenticated delivery only. |
| 30 | line_item | `assets[]` | 5.4 Creative requirements | `supplied` | Preserve artifact identity; fetch policy; seller approval cannot be supplied by buyer. |
| 31 | line_item | `materials_due` | 5.4 Creative requirements | `requestable` | Keep deadline/offset semantics; seller reply for requested change. |
| 32 | line_item | `approval` | 5.4 Creative requirements | `seller-set` | Preserve as seller policy; explicit semantic mapping required before execution. |
| 33 | line_item | `production` | 5.4 Creative requirements | `selectable` | Unsupported execution in first profile; preserve options/cost/lead time. |
| 34 | line_item | `geo` | 5.5 Targeting envelope | `settable` | Typed approved code mapping and explicit chosen/default value. |
| 35 | line_item | `device` | 5.5 Targeting envelope | `settable` | Typed category mapping; no broadened targeting. |
| 36 | line_item | `daypart` | 5.5 Targeting envelope | `settable` | Timezone and boundary rules required; otherwise preserve only. |
| 37 | line_item | `frequency_cap` | 5.5 Targeting envelope | `settable` | Preserve count/period/basis; reject mismatched device/household/listener basis. |
| 38 | line_item | `pricing[]` | 5.6 Commercial terms | `mixed` | First executable profile allows one price row only. |
| 39 | line_item | `pricing[].cost_method` | 5.6 Commercial terms | `seller-set` | First executable profile CPM only; preserve other methods for inspection. |
| 40 | line_item | `pricing[].gross_rate` | 5.6 Commercial terms | `seller-set` | Preserve separately from agreed/seller rate; no commission inference. |
| 41 | line_item | `pricing[].agreed_rate` | 5.6 Commercial terms | `derived` | Authoritative priced terms required; no generic local repricing. |
| 42 | line_item | `pricing[].seller_rate` | 5.6 Commercial terms | `seller-set` | Confidential source field; never expose through a broader audience. |
| 43 | line_item | `pricing[].price_valid_until` | 5.6 Commercial terms | `seller-set` | Separate price clock; enforce before execution. |
| 44 | line_item | `pricing[].currency` | 5.6 Commercial terms | `seller-set` | Exact currency compatibility; no implicit FX. |
| 45 | line_item | `pricing[].floor` | 5.6 Commercial terms | `seller-set` | Confidential limit; not seller acceptance of a counter. |
| 46 | line_item | `availability` | 5.6 Commercial terms | `derived` | Authority: preserve unit, basis, as_of and forecast/reservable distinction. |
| 47 | line_item | `commitment_bounds` | 5.6 Commercial terms | `seller-set` | Validate all applicable numeric bounds; do not treat as inventory. |
| 48 | line_item | `commitment` | 5.6 Commercial terms | `settable` | Buyer intent only until authoritative acceptance; exact idempotency controls. |
| 49 | line_item | `hold_status` | 5.6 Commercial terms | `requestable` | Authority: real reservation receipt or unsupported; terms-only is not held. |
| 50 | line_item | `min_spend` | 5.6 Commercial terms | `seller-set` | Validate in same currency and explicit cost basis. |
| 51 | line_item | `cancellation_policy` | 5.6 Commercial terms | `selectable` | Preserve binding text/options; explicit equivalence needed for execution. |
| 52 | line_item | `exclusivity` | 5.6 Commercial terms | `selectable` | Preserve binding text/options; unsupported execution unless enforced by backend. |
| 53 | line_item | `creative_policy` | 5.6 Commercial terms | `seller-set` | Preserve as seller policy; explicit semantic mapping required before execution. |
| 54 | line_item | `committed_metrics[]` | 5.7 Guarantees | `requestable` | Preserve metric/value/basis; seller assent for changes; no cross-metric conversion. |
| 55 | line_item | `measurement_source` | 5.7 Guarantees | `selectable` | Approved vendor/window mapping; do not substitute measurement currencies. |
| 56 | line_item | `shortfall_remedy` | 5.7 Guarantees | `selectable` | Preserve remedy and terms; do not infer financial-credit capability. |
| 57 | line_item | `reporting` | 5.7 Guarantees | `selectable` | Map only supported feed/cadence/metrics; log-level disclosure needs authorization. |
| 58 | line_item | `visibility` | 5.8 Transaction eligibility | `seller-set` | Enforce public/registry_gated/named before projection and discovery. |
| 59 | line_item | `required_credentials[]` | 5.8 Transaction eligibility | `seller-set` | Authentication requirements, not translatable credentials; never replay secrets. |
| 60 | line_item | `eligible_bidders[]` | 5.8 Transaction eligibility | `seller-set` | Require exact seat/buyer identity mapping, including namespace. |
| 61 | line_item | `terms_acceptance_required` | 5.8 Transaction eligibility | `seller-set` | Authority: actual legal-terms acceptance required. |
| 62 | line_item | `buying_route` | 5.9 Execution | `seller-set` | Explicit backend route capability; no automatic change in counterparty. |
| 63 | line_item | `transaction_mechanism` | 5.9 Execution | `selectable` | Certified fixed execution route; no promise that every mechanism is supported. |
| 64 | line_item | `serving_mode` | 5.9 Execution | `seller-set` | Preserve; only map a supported serving capability. |
| 65 | line_item | `deal_id_issuance` | 5.9 Execution | `derived` | Backend-generated evidence; do not mint a pretend deal ID. |
| 66 | line_item | `buyer_requirements` | 5.9 Execution | `mixed` | Split seller allowlist/requirements from buyer-supplied seat identity. |
| 67 | line_item | `serving_platform` | 5.9 Execution | `seller-set` | Preserve platform identity; explicit connector configuration. |
| 68 | line_item | `external_references[]` | 5.10 External references and settlement | `derived` | Preserve system/namespace/role; buyer-owned refs need distinct ownership. |
| 69 | line_item | `correlation_id` | 5.10 External references and settlement | `derived` | Preserve source identity plus bridge correlation; never use as idempotency alone. |
| 70 | line_item | `billing` | 5.10 External references and settlement | `seller-set` | Preserve supplier/invoicing identity; no inferred payment or settlement authority. |
| 71 | line_item | `supported_order_systems[]` | 5.10 External references and settlement | `seller-set` | Preserve capabilities; declared support is not an authenticated live connector. |

## Mutability and composition rules

The seven markers defined in §3 are immutable, seller-set, selectable, settable, supplied, requestable and derived. Two field-table rows use `mixed` for composite structures. The published distribution is 6 immutable, 29 seller-set, 12 selectable, 5 settable, 3 supplied, 3 requestable, 11 derived and 2 mixed rows.

Implement separate schemas for seller declaration and buyer composition. The buyer must never overwrite `available`, `included`, pricing deltas, bounds, seller-set identity, a registry name or a seller assertion. Preserve the initial seller declaration across revisions.

- `selectable`: seller supplies `available[]` and `included[]`; `pricing` and `max_select` are optional. Options may be heterogeneous strings or objects depending on field. The bridge must validate the declared identity form per field rather than use array offsets as stable IDs.
- `settable`: declared `allowed[]` or `min`/`max`; the selection must fit its bounds. Frequency cap has nested count bounds plus period and identity basis. Do not equate device, household and listener caps.
- Both selectable and settable fields collapse to seller-set semantics when they contain a bare value with no declaration/bounds. Do not encode a buyer choice by replacing the structure with a bare value.
- Defaults must be explicit. Omission is not permission to invent a default. Several upstream examples lack a complete chosen/default form, so a parser can accept the example while executable-profile validation rejects it with a precise reason.
- `supplied` is not blanket permission for every nested key: `buyer_supplied` includes seller-declared permission and match-rate expectations alongside buyer data. `assets[].approval_status` is also not a buyer's authority to approve creative. Validate nested ownership in the bridge profile.
- `requestable` fields require seller assent to the requested change; a posted floor must not be treated as acceptance of a price counter.
- Derived fields are not freely editable. In particular, reach and availability may depend on seller-only data. Local arithmetic cannot manufacture a current availability assertion.

[Issue #22](https://github.com/IABTechLab/OpenProposal/issues/22), 2026-10-07 15:56:19 UTC, proposes `selected[]` and `value`; quote: “Neither names the key the buyer writes to.” This remains a proposal. [Issue #2 comment](https://github.com/IABTechLab/OpenProposal/issues/2#issuecomment-6161386328), 2026-10-14 05:10:16 UTC, gives a constructed audience/activation-route combination that passes independent membership checks but cannot be delivered. A bridge needs explicit cross-field compatibility rules or seller-certified fixed variants. Never infer independence of all option dimensions.

## Prices and quantities: do not invent a universal calculator

The draft permits option adjustments named `delta_cpm`, `delta_flat` and `delta_pct`, but it does not supply a complete deterministic evaluation order, percentage base, fee allocation, rounding model or a closed cost-method enum. `pricing[]` is an array; whether rows are alternatives or additive costs is not fully defined in the published draft. A source quote should never be enough to infer this.

First executable profile:

1. Exactly one pricing row and `cost_method: CPM`; one valid currency shared by all commercial amounts.
2. A strictly positive agreed rate for a spend commitment; decimal arithmetic, finite bounded numeric values, explicit rounding decisions recorded in the profile.
3. No selected price deltas, no fees, no taxes inferred, no currency conversion and no net/gross conversion. Preserve gross, agreed and seller rate independently. Never expose confidential seller rate or floor to a caller lacking permission.
4. Informative units may be computed from spend/rate for preview, but must be labelled a bridge estimate and must not be presented as a guaranteed committed quantity. An authoritative backend must confirm any actual quantity commitment.
5. Validate `min_spend`, budget bounds, flight, proposal validity and price validity independently. `valid_until`, `price_valid_until`, `hold_expires_at`, and `flight_end` are four distinct clocks.
6. A source `agreed_rate` is accepted only with source provenance; its name does not prove the parties agreed. The MVP cannot authoritatively reprice from arbitrary option sets.

For a later explicitly versioned pricing profile, define the choice of price row, option identity, cross-field constraints, order of arithmetic, treatment of included options, percent composition, flat-fee allocation, minimum-spend basis, precision, rounding, negative prices, zero-rate units and tax treatment before writing the calculator. Publish fixtures for these decisions and distinguish them from the published draft.

[Draft PR #117](https://github.com/IABTechLab/OpenProposal/pull/117), created 2026-10-24 18:45:59 UTC and updated 2026-10-25 18:02:46 UTC, now reports **60** calculation vectors. Head inspected: `e51ee17d2c74d166dd75c3da29698de4e8a998fa`. It is unmerged and its author says the normative spec is unchanged. Quote: “Passing arithmetic does not establish seller acceptance”. Earlier counts of 49 are stale for this inspected state. The reported passing vectors are the author's report, not an independently rerun result in this audit. Use them as candidate tests only after reviewing their assumptions and license.

## Status, revision, acceptance and holds

Proposal states are `draft`, `published`, `under_review`, `agreed`, `withdrawn`, `expired`; a line item additionally has `sold_out`. They have separate scope. Do not collapse either into one gateway-wide status. The draft lists states but does not specify a full operation/state transition table.

`version` is a monotonically increasing revision number. `negotiation_history[]` is ordered and append-only, with version, buyer/seller actor, proposed/countered/accepted/declined/withdrawn action, changed fields and time. A bridge's internal append-only event log can capture this evidence, but it cannot create a seller-authored event merely because it projected an AdCP object. Maintain an explicit mapping from OP proposal/version/line to AdCP immutable proposal IDs and lineage; never overwrite prior mapped snapshots.

`assent` carries both parties' records and timestamps for the binding version; the signature scheme is deferred to WS1. The bridge must not synthesize WS1 signatures or claim its own signature is an IAB signature. It can keep bridge receipts as separately typed evidence. A buyer's authentication does not establish its legal authority for a seller's transaction.

`commitment` has basis (`spend` or `units`), amount, conditional currency, campaign flight, informative derived units and a buyer-generated idempotency key. It is absent on a published standard proposal, populated during composition and frozen when agreed. The draft requires a repeated seen idempotency key to return the original result without a second commitment, but does not specify conflict scope and changed-payload handling. The bridge must add a documented contract: tenant + counterparty + operation namespace + key; bind it to canonical request hash; same key/different payload is a conflict; retain original response and downstream outcome; after uncertain delivery reconcile rather than replay blindly.

The draft's settable/no-assent composition language and its binding-version assent language leave acceptance underdefined. [Issue #67](https://github.com/IABTechLab/OpenProposal/issues/67), 2026-10-22 03:08:11 UTC, proposes separating validation from seller acceptance. Quote: “A resolved commitment is an offer until the seller accepts”. This is **not adopted**. The bridge profile should nonetheless make actual backend seller acceptance a prerequisite for declaring success, and identify that as its own rule. A read-only conversion must not yield an executable accepted proposal by changing its status.

`hold_status` keys: `hold_available`, ISO-8601 `hold_duration`, `hold_scope` (`line_item`/`proposal`), state (`none`, `requested`, `held`, `expired`, `released`, `converted`), and `hold_expires_at`. The stated chain is none → requested → held → expired/released/converted; converted is terminal at agreement. There is no specific hold quantity, ownership token, release operation or concurrency rule in this model. The gateway must either obtain a real backend hold receipt with explicit owner, quantity, expiry and scope or mark holds unsupported. An AdCP terms-only finalize must never be mapped to OP `held`; reservable availability must never be mapped to an actual hold. A legacy IAB booking acknowledgement must not be portrayed as an AdCP inventory hold without matching evidence.

## Operations, transport and discovery

No OpenProposal operation-to-transport binding was found in the inspected published repository. [Issue #113](https://github.com/IABTechLab/OpenProposal/issues/113), created 2026-10-24 04:57:25 UTC, requests operations and a named binding; it is a buy-side implementer's comment. Quote: “We would bind it to AdCP's”. The named candidates are `get_products`, `request_proposals` and `create_media_buy`. It is not a specification mapping and does not demonstrate working integration.

The single [reply inspected](https://github.com/IABTechLab/OpenProposal/issues/113#issuecomment-6394342614), 2026-10-25 06:22:36 UTC, is from KonstantinMirin/Postindustria and supports specifying operations plus transport location. It proposes other lifecycle/identity work. It is not an official chosen AAMP binding.

[Draft PR #76](https://github.com/IABTechLab/OpenProposal/pull/76), created 2026-10-22 11:50:15 UTC, head `8e1f614a5c0546e88d993ed239ffcdc71b395a78`, proposes a public `/.well-known/openproposal.json` manifest and `full_url` fetching. It is open and draft. Quote: “Do not merge until the working group confirms the disposition”. Treat this as an optional experimental discovery plugin with explicit profile negotiation, not as the default standard endpoint. Respect per-line visibility; no registry-gated, named or negotiated offers in a public manifest. The proposed file does not solve acceptance or negotiation transport.

The first bridge may expose its own documented API and an AdCP endpoint, but callers need to know that the OP-facing API is a bridge-specific binding. A2A/MCP is message transport; adopting it does not itself settle the commercial semantics.

## Recommended two-way behavior and failure rules

| Direction or action | Safe behavior | Must not claim |
| --- | --- | --- |
| OP full artifact → AdCP discovery | Project only eligible fixed products through target schema; preserve source evidence and map identities through configured registry | Every OP option dimension is represented as AdCP options |
| OP composition → AdCP proposal request/refinement | Translate documented, typed choices to an allowlisted supported AdCP operation after identity/capability validation; return the seller's response | The original OP seller pre-authorized every transformed term |
| OP buy attempt → AdCP acceptance | Require supported mapping, current target proposal, exact terms/authorization and real authoritative backend response | Setting OP commitment or status itself booked inventory |
| AdCP proposal → OP view | Emit a bridge-profile projection, fixed values or seller-certified option declarations, plus original artifact and loss report | A snapshot reveals the complete seller option space |
| AdCP acceptance → OP evidence | Record source acceptance/creation outcome with clear provenance; synthesize no native OP signature | The bridge created a ratified WS1 assent record |
| OP buyer edit of AdCP-derived view | Issue a real supported refinement; update the mapped successor instead of editing original terms | Mutating the projection changes the seller's authoritative offer |
| Unsupported commercial field | Reject executable conversion and name field/reason; permit clearly non-executable inspection | Silent dropping is interoperability |
| Different reach/metric basis | Preserve typed metric, units, basis and source; do not numerically normalize without an explicit model | Completion/viewability/DOOH metrics are interchangeable |
| Unknown identity/seat/domain | Require configured exact mapping and authenticated ownership | Free-text name equivalence confers authority |

## Acceptance tests specific to the OP side

1. Parse upstream examples as excerpts; explain exactly why incomplete examples fail executable-profile validation.
2. A full proposal round-trip through the bridge preserves the source artifact and source hash even when some fields have no target equivalent.
3. Do not count that preservation test as behavioral interoperability; separately test the supported commercial outcome.
4. Changing seller declarations through a buyer command fails before backend calls.
5. Missing explicit defaults and unsupported selected-option encodings yield clear profile errors.
6. Independent valid choices with an incompatible combination fail with both fields named.
7. A copied `seller_id` with no authenticated identity binding cannot transact.
8. `registry_gated` or named fields cannot leak through a public discovery endpoint.
9. Resolve version-pinned references with bounded fetch policy; reject mixed inline/reference values, broken references and mutable content under one pinned identity.
10. Distinguish expired offer, expired price, expired hold and ended campaign flight in error types.
11. Distinguish proposal status from line status; a sold-out line does not automatically expire siblings.
12. A source `agreed` string without authority/receipt is not trusted as acceptance.
13. A terms-only AdCP finalize never emits OP `held`; a forecast never becomes a reservation.
14. Same commitment key/request hash returns the stored outcome; same key/different payload fails; timeout after downstream send enters reconciliation without a second spend.
15. Source floor/seller rate cannot appear in a less privileged projection or log.
16. Negative/non-finite amounts, mismatched currency, reversed flights and spend at zero CPM fail.
17. No local price preview or derived-units calculation authorizes payment, creates assent or consumes inventory.
18. A partial multi-line or partially booked source result cannot be promoted to whole-proposal agreement. MVP should reject linked bundles and multiple execution lines before any side effect.

## Not found, and limits of this audit

Not found in main tree, tag tree, `schema/`, `examples/`, spec, CI or relevant linked discussions: an adopted JSON Schema; a full combined normative JSON example; selected/value buyer syntax; an executable complete price calculator on main; an adopted operation binding; a WS1 signature implementation; a backend OpenProposal booking service; a published conformant bridge test suite; a state-transition operation matrix adopted in the draft. Draft PRs and issue proposals are evidence of work, not adopted answers.

I ran the upstream appendix checker against the tagged and main source snapshots. Both passed with the documented 69-key output. All four main YAML examples parsed. I independently counted the 71 Appendix A rows: 15 proposal rows and 56 line-item rows, with marker counts matching the published distribution. These are consistency and syntax checks only. No agent, bridge, price calculator or campaign transaction was run during this audit. No claim of full codebase runtime validation is made.

## Source update gate for Claude

Before implementation, fetch the exact licensed main commit above and verify its digest against the project lock. Also inspect the current release list, dispositions, schema directory, #22, #31, #67, #113, #121 and draft PRs #76/#117. Record differences; never silently upgrade the locked semantics. If a newly adopted revision resolves a gap, create a new profile/version and migration fixtures. Keep upstream pending proposals isolated as experimental fixtures. Do not merge them into a fabricated 'OpenProposal 3.0' standard.
