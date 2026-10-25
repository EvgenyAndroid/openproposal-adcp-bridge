# Decisions (Phase 0)

This log separates three things that must never blur:

1. **Normative upstream requirements (N-…)**: what OpenProposal or AdCP says MUST happen, at the pinned commits. The bridge obeys these; it does not get to choose.
2. **Profile conventions (D-…)**: choices this project makes to fill upstream gaps for profile `nfa-op-adcp/fixed-cpm-v0.1`. They are ours, versioned with the profile, and must be labelled as ours wherever they surface.
3. **Unsupported features (U-…)**: semantics v0.1 refuses. "Unsupported" means reject before dispatch when the feature carries commercial or delivery effect, never "silently drop".

Sources: OpenProposal `44dfaaf6`, AdCP v3.2.7 `8d1d3244` (baseline), AdCP v3.3.0-beta.0 `83ce75e5` (gated features only). See [SOURCE_REVIEW.md](SOURCE_REVIEW.md) for paths and hashes, and [FIELD_POLICY.md](FIELD_POLICY.md) for the per-field rules.

Status of every D-entry: **proposed, pending owner review**, unless §4 records it as accepted.

## 1. Normative upstream requirements

### AdCP 3.2 (baseline; stable)

| ID | Requirement | Source (v3.2.7 unless noted) |
|---|---|---|
| N-01 | `terms_digest` = `sha256:` + base64url SHA-256 of the RFC 8785 JCS serialization of `commercial_terms`. It is not an envelope hash or a signature. | `core/canonical-proposal.json` `terms_digest` |
| N-02 | Compact `finalize` copies the draft's complete `commercial_terms` unchanged. An adapter that cannot guarantee that MUST reject before dispatch, not compare or repair after mutation. | `proposal-negotiation.mdx` L136 |
| N-03 | Each `refine_proposals` successor (revise, finalize) has a new `proposal_id` and carries `parent_proposal_id` equal to its source; the source snapshot is unchanged. The guide's L24 says "every transition"; this profile relies on it only for refine successors, not for accept or decline. | `proposal-negotiation.mdx` L24; `refine_proposals.mdx` |
| N-04 | Finalize targets a draft and returns a committed snapshot backed by an inventory hold until `expires_at`. A batch containing finalize contains only finalize entries and is atomic. | `proposal-refinement.json` `action`; `refine_proposals.mdx` L11, L158–178 |
| N-05 | `expires_at` is the freshness deadline on a draft and the hold deadline on a committed proposal. | `canonical-proposal.json` `expires_at` |
| N-06 | `request_proposals` requires `idempotency_key` and `brief`, and exactly one brand source (`brand` or natural-key `account{brand, operator}`). It has no `ask` or `constraints`. | `request-proposals-request.json` |
| N-07 | `refine_proposals` takes 1–25 refinements with unique `proposal_id`s; results preserve request order. | `refine-proposals-request.json` |
| N-08 | `accept_proposal` requires `idempotency_key`, `account`, `proposal_id`, `proposal_terms_digest`. | `accept-proposal-request.json` |
| N-09 | `decline_proposals` is a terminal fence: later refine/accept/new legacy create → `INVALID_STATE`; already executed → `unable`; new-key repeat decline → `declined` with the first reason kept; exact retry replays. | `decline_proposals.mdx` |
| N-10 | Idempotency scope is `(authenticated_agent, account, idempotency_key)`; a changed canonical payload is `IDEMPOTENCY_CONFLICT`; reusing a key on another tool is a different payload; replay returns the stored response with `replayed: true`; `replay_ttl_seconds` is declared and durable; unresolved claims never expire into fresh execution. | `security.mdx` L398–485 (beta numbering per audit; 3.2.7 L404 for tool reuse) |
| N-11 | `adcp_version` on the wire is release precision; full semver from bundle metadata MUST be normalized. | `core/version-envelope.json` |
| N-12 | `refine.constraints.total_budget` MUST NOT be projected onto legacy `get_products` budget filters. | `proposal-negotiation.mdx` "Legacy budget compatibility (normative)" |
| N-13 | `fixed_price` and `floor_price` are mutually exclusive on a pricing option. | `core/canonical-pricing-option.json` |

### AdCP 3.3 beta (apply only when the matching gated feature is on)

| ID | Requirement | Source (v3.3.0-beta.0) |
|---|---|---|
| N-B1 | `definition_pins` are seller-authored. Requests carrying them are rejected with `INVALID_REQUEST`. Finalize and accept re-verify them. | `commercial-terms.json` `definition_pins` |
| N-B2 | Terms-only commitment needs a native declaration: `hold_semantics: terms_only` (+ `media_buy.delegated_composition`) or `hold_policy.available: false` under `media_buy.hold_policy`. Neither declaration means inventory-hold semantics. | `get-adcp-capabilities-response.json`; `refine_proposals.mdx` L183–261 |
| N-B3 | A terms-only committed proposal must not be emitted to a caller below 3.3 (`UNSUPPORTED_FEATURE`). | handoff `adcp-audit.md` §10, citing `refine_proposals.mdx`; re-read in Phase 1 |
| N-B4 | `list_proposals` is experimental, feature id `media_buy.open_opportunities`. | `list_proposals.mdx` L9 |
| N-B5 | `error.mutation_outcome: not_applied` needs pre-commit evidence; a timeout or in-flight write is never `not_applied`. | `core/error.json` `mutation_outcome` |

### OpenProposal draft-1 (not ratified; normative within the draft)

| ID | Requirement | Section |
|---|---|---|
| N-OP1 | No inheritance: each line item is self-contained. | §2 |
| N-OP2 | A field carries an inline value or a `catalog_ref`, never both; refs are version-pinned, must resolve during discovery, and are replaced by resolved values when `agreed`. | §2.2 |
| N-OP3 | A `selectable`/`settable` field with a bare value and no declaration/bounds is `seller-set`. An unset field takes its declared default, which MUST be explicit. | §3, §3.1, §3.2 |
| N-OP4 | `negotiation_history[]` is ordered and append-only; entries MUST NOT be edited or removed. | §4.1 |
| N-OP5 | `valid_from`/`valid_until` is the offer window, not the flight; `price_valid_until` is distinct from `valid_until`. | §4.1, §5.6 |
| N-OP6 | `description` is REQUIRED; `brief_ref` is REQUIRED when `type` is `custom`. | §4.1, §4.2 |
| N-OP7 | `commitment` requires `basis`, `amount`, `flight_start`, `flight_end`, `idempotency_key`, and `currency` when basis is spend. A seen key MUST return the original result and MUST NOT create a second commitment. | §5.6.1 |
| N-OP8 | Hold transitions are `none → requested → held → expired | released | converted`; `converted` is terminal at `agreed`. | §5.6.2 |
| N-OP9 | Where the body and Appendix A disagree, the body is normative. | Appendix A |

## 2. Profile conventions

| ID | Decision | Why |
|---|---|---|
| D-01 | **AdCP baseline is 3.2.7.** The 3.2 stable core is `request_proposals`, `refine_proposals` (revise and inventory-hold finalize), `accept_proposal`, `decline_proposals`, plus `get_adcp_capabilities`. Optional 3.3.0-beta.0 features are off by default, each behind its own flag: `beta.hold_policy`, `beta.terms_only_finalize`, `beta.list_proposals`, `beta.extend_hold` (unsupported in v0.1). A flag turns on only when the counterpart declares the feature and the session negotiated `3.3-beta.0`. **Definition pins are not a flag.** In 3.3.0-beta.0 they are required on new-buy and amendment proposals whenever a purchase carries a covered reference, for callers negotiating 3.3 or later, and a local switch cannot waive that. So the bridge negotiates 3.3 only once it can author and verify pins for every covered reference; until then v0.1 sessions are 3.2 only, and a proposal that carries pins is not executable here. | `STABILITY.md` rule 1; SOURCE_REVIEW §4. |
| D-02 | Wire `adcp_version` is `"3.2"` (plus `adcp_major_version: 3`) by default; `"3.3-beta.0"` only on a gated session. Responses are validated against the version the seller served. | N-11. |
| D-03 | **Finalize never reprices.** The bridge exposes finalize only through a connector that proves, before dispatch, that it copies `commercial_terms` unchanged. After the call the bridge recomputes the digest; a mismatch is a connector fault (`OUTCOME_UNKNOWN` → manual review), never an accepted reprice. The "firm pricing" prose in `refinement.mdx` L236 and `proposal-status.json` is read as describing the draft → committed change in reservation status, not a price change. | N-02 governs; ambiguity A-3. |
| D-04 | **Private wrapper**: `{profile, proposal, line_items[], selections, source_artifacts}`, validated against `packages/profile/src/wrapper.schema.json` before evaluation (unknown wrapper keys rejected; unknown source fields kept, S5). Identity is not a wrapper field: brand, account and seller identity come only from the verified context, never from caller-supplied JSON. `line_items` is our join (issue #31 is unadopted). Original bytes, content type, SHA-256 and source commit live in `source_artifacts`, separate from parsed values. | OP has no root (A-4). |
| D-05 | **Money**: exact decimal strings internally; no binary floats in calculations. On the AdCP wire, money is a JSON number. A value is accepted only if its canonical decimal string equals the ECMAScript shortest round-trip rendering of the same number (the form JCS emits); otherwise the operation blocks. Rounding is never applied silently. | A-9: a JSON-number digest cannot carry arbitrary decimals. |
| D-06 | **Identity**: every id is namespaced by tenant, protocol, endpoint, seller and revision. `product_id` and `pricing_option_id` come only from seller catalog configuration. Brand and account come from the authenticated `identity_context`, because OpenProposal has no brand or advertiser field. | Target completeness report; SOURCE_REVIEW OP fact 4. |
| D-07 | **State table** (single-line profile). One eligibility check runs before any OP → AdCP projection: proposal and line status must be `published` or `under_review`, and the evaluation clock must fall inside `valid_from`/`valid_until` and before `price_valid_until`; the flight must end after it starts and after the clock. One evidence check decides both OP `agreed` and hold `converted`: a seller-authored accepted snapshot (`media_buy_id` + `accepted_at`, as `get_media_buys` returns it) or a recorded `accept_proposal` success. Without it, neither is projected and the view is inspection-only. AdCP → OP: `draft` → `published`; `committed` → `published` with `hold_status.state: held` (3.2); `accepted` → `agreed` only with an accept_proposal success on record; declined → `withdrawn` (flagged: OP `withdrawn` reads as a seller action); past `expires_at` → `expired`. OP → AdCP: no status is ever written to AdCP; status changes come only from AdCP operations. OP `agreed` without acceptance evidence is not trusted. Line status mirrors proposal status; `sold_out` blocks. | A-5. |
| D-08 | **Holds**: in 3.2, a committed proposal is an inventory hold; the bridge reports OP `held` only with a backend hold receipt (owner, scope, expiry, acknowledgement). Terms-only is a 3.3-gated mode and is never `held`. `hold_duration` cannot be requested in 3.2. A declined committed proposal keeps its last observed hold state, and the decline is recorded under `ext.nfa_op_adcp.decline` (accepted default, B-4). `released` needs a seller confirmation. | N-04, N-B2, A-7. |
| D-09 | **Four clocks** stay separate. Draft `expires_at` = earliest of `valid_until` and `price_valid_until`. Committed `expires_at` comes only from the seller. Flight comes only from `commitment` (OP → AdCP) or from the purchase's resolved `start_time`/`end_time` (AdCP → OP); the MediaBuy window goes to `ext.nfa_op_adcp.media_buy_window`, and a purchase outside it blocks. Each expiry has its own error type. | N-05, N-OP5. |
| D-10 | **Instants**: flight and validity values must be RFC 3339 date-times with an explicit offset. Date-only values (as in all upstream examples) are rejected for execution; no timezone is guessed. `asap` start cannot be projected to OP. | A-8. |
| D-11 | **Execution route**: only an included `transaction_mechanism: DIRECT_IO` is executable. An AdCP accept creates a MediaBuy directly with the seller agent, which is closest to an OpenDirect order. Programmatic guaranteed, preferred deals and private auctions need deal-id issuance; open auction needs no deal id but is an auction, not a fixed-price order. All four block. Consequence: the upstream display example (`PROGRAMMATIC_GUARANTEED`) is not an executable fixture; Phase 1 needs its own golden fixtures. | OP §1.1 downstream table. |
| D-12 | **Selections and composition terms**: buyer choices go in the wrapper `selections` sidecar, never by rewriting a field or adding `selected`. v0.1 executes the seller's explicit `included[]`/default only; any other selection, or a selection key the profile does not execute, blocks. Every present composition or targeting term (`properties`, `environments`, `audiences`, `activation_route`, `formats`, `production`, `geo`, `device`, `daypart`) must be enforced exactly, field for field, by one configured product (`product_catalog.*.enforces`). Otherwise execution blocks; nothing is reduced to its first value or dropped. A settable declaration with bounds but no chosen value blocks (A-6). In AdCP → OP, `total_budget_guidance` is a seller recommendation and goes to `ext.nfa_op_adcp.total_budget_guidance`, never to `commitment_bounds`. | N-OP3; issue #22 unadopted; OQ-1. |
| D-13 | **Executable subset**: one seller, one account, one line item, one pricing row, `CPM`, one currency, `spend` basis, `display`, positive `agreed_rate` equal to `gross_rate`, one refinement per `refine_proposals` call (declared preview limit, not full conformance). | Handoff scope; N-07 disclosure. |
| D-14 | **Idempotency**: AdCP ingress follows N-10 exactly. Downstream keys are derived per provider/trust principal from the bridge command id and stay fixed across retries; a raw buyer key never crosses a trust boundary. OP `commitment.idempotency_key` binds to a bridge command; same key with a different canonical payload is a conflict. | N-10, N-OP7. |
| D-15 | **Reads and reconciliation without `list_proposals`**: AdCP 3.2 has no general proposal-listing operation. Accepted proposal snapshots are read through `get_media_buys` (`accepted_proposal`, `accepted_proposal_terms_digest`). After an uncertain outcome, the bridge first replays the original call exactly (same key, same payload), which returns the stored response. That response may be the original `status: submitted` with a `task_id`; the bridge then recovers the `task_id` and polls the advertised task interface (`get_task_status`) or processes a verified completion notification, and never retries under a new key while the task is pending (`proposal-negotiation.mdx` L340; `refine_proposals.mdx` L185, L225). Absence from `get_media_buys` does not prove that an accept failed. If neither replay nor the task interface resolves the outcome, the command stays `OUTCOME_UNKNOWN` and goes to `MANUAL_REVIEW_REQUIRED`. The bridge serves its own stored snapshots for its private list/read API. The AdCP gateway exposes `list_proposals` only under `beta.list_proposals` (3.3.0-beta.0). | A-2; N-10; SOURCE_REVIEW 3.2.7 fact 2a. |
| D-16 | **Errors**: bridge diagnostics use a separate `bridge.*` namespace; `PRE_MUTATION_UNSUPPORTED` stays a local report value. AdCP wire errors use the served version's `error.json` and always carry `recovery`; `mutation_outcome` is emitted only on 3.3 sessions. | N-B5; handoff audit §10. |
| D-17 | **Confidential fields**: `seller_rate` and `floor` never appear in a buyer-facing projection, log or diagnostic. OP `floor` is never mapped to AdCP `floor_price` (different concept). | N-13; SOURCE_REVIEW OP fact 8. |
| D-18 | **Evidence labels** on every result: `fixture`, `upstream_local`, `partner_sandbox`, `production`. Beta-backed results say so. | `STABILITY.md` rule 5. |
| D-19 | **Supplement lock**: the 3.2.7 pin lives in repo-root `sources.supplement.lock.json`; `handoff/` stays as delivered. | `STABILITY.md` rule 2. |

## 3. Unsupported in v0.1

Each item blocks before dispatch when present with effect; it may still be preserved and inspected.

| ID | Feature | Rows / surface |
|---|---|---|
| U-01 | Multiple line items, linked or bundled execution | S4; OQ-5 |
| U-02 | Multiple pricing rows; non-CPM cost methods; flat, CPC, auction | 38–39 |
| U-03 | Non-default selections and all price deltas (`delta_cpm`, `delta_flat`, `delta_pct`) | all selectable/settable; OQ-1 |
| U-04 | Units commitments and guaranteed impressions | 47.b, 48.a |
| U-05 | Fees, discounts, commissions; `gross_rate ≠ agreed_rate` | 40 |
| U-06 | FX or mixed currencies | 44 |
| U-07 | Guarantees, measurement, shortfall remedies, reporting commitments | 54–57; OQ-3 |
| U-08 | Cancellation rights, exclusivity, creative policy, billing terms | 51–53, 70; OQ-6 |
| U-09 | Audience data, buyer segments, suppression lists, activation routes | 22, 24, 25 |
| U-10 | Creative assets, approvals, production, third-party tags | 26–33 (formats only by configured map) |
| U-11 | Targeting overlays and frequency caps | 34–37 |
| U-12 | Legal terms acceptance / IO signature | 61 |
| U-13 | DSP seat routing, deal ids; programmatic guaranteed and deal mechanisms (need deal ids); auctions, private or open (not fixed-price) | 63, 65, 66 |
| U-14 | Non-display channels | 18; OQ-4 |
| U-15 | Unresolved `catalog_ref` | S3; OQ-2 |
| U-16 | Amendments, cancellations (`media_buy_update`, `media_buy_cancellation`) | AdCP `proposal_kind` |
| U-17 | AdCP 3.3 `extend_hold`, ranked holds, `hold_duration` requests | 49.b |
| U-18 | AdCP `bidding`, `pacing`, `budget_allocation`, `daily_budget_cap`, scalable `total_budget` at accept | AdCP-only fields |
| U-19 | OP `standard` (unsolicited) proposals as executable offers | 5 |
| U-20 | Legacy `get_products`/`create_media_buy` fallback; never `create_media_buy` after accept | `x-legacy-fallback` |
| U-21 | A2A transport | — |

## 4. Phase 1 gate: owner decisions

Approved by the owner on 25 October 2026 (relayed by the coordinating session, quoting Ev: "Accept the session's recommended defaults for B-1 to B-7"). D-01, D-05, D-07, D-08, D-10, D-11, D-15 and D-19 are therefore **accepted**; the other D-entries remain proposed.

| ID | Decision | Status |
|---|---|---|
| B-1 | `STABILITY.md` corrected: `list_proposals` is 3.3.0-beta.0 experimental and gated (D-01). AdCP 3.2 has no general proposal-listing operation; accepted snapshots are read through `get_media_buys` (D-15). | Accepted |
| B-2 | 3.2.7 supplement pin approved (D-19). Widening its sparse paths to `server/` was raised as a question, not recommended, so it is **not done**. The training agent is a Phase 3 conformance oracle and needs an upstream `npm install`, which Phase 1 avoids. Revisit then as its own lock change. | Accepted (pin); widening deferred |
| B-3 | Money rule D-05. | Accepted |
| B-4 | State table D-07, with declined → `withdrawn`. Decline → `released` uses the recommended default in D-08: keep the last observed hold state and record the decline under `ext.nfa_op_adcp.decline`. Recorded as a profile convention. | Accepted |
| B-5 | DIRECT_IO-only route (D-11). No upstream example is executable as-is; Phase 1 uses its own golden fixtures. | Accepted |
| B-6 | Instant rule D-10. | Accepted |
| B-7 | A synthetic fixture seller and fixture identities for Phase 1 (`tests/fixtures/profile/context.json`). Real identity sources for brand/account (Direction B) and the authorized seller (Direction A) stay open. | Accepted for Phase 1; production identity open |
| B-8 | Comment period runs to **10 November 2026** per the banner on IAB Tech Lab's announcement page (SOURCE_REVIEW A-1). The feedback draft stays unfiled; Ev decides on filing. | Resolved |

Phase 1 was approved on 25 October 2026. Before building the runtime adapter, the owner's review of the same day found eight policy defects in the Phase 0 harness; they are fixed in the policy, with regression tests now in `tests/core/review.test.ts`. Still to do inside Phase 1: re-read the 3.2.7 idempotency fingerprint and error-handling producer rules line by line (SOURCE_REVIEW G-1). They matter to Phase 2/3 dispatch, not to the pure core.

## 5. Phase 1 implementation conventions

| ID | Decision | Why |
|---|---|---|
| D-20 | **Done. Node 22 locally.** The machine has Node 22.21.0; Node 24 (the AdCP repo's runtime) is not installed. The core uses no Node 24-only API and declares `engines.node >= 22`. Recheck on Node 24 before Phase 2. | Avoids a runtime install for a pure library. |
| D-21 | **Done. Minimal dependencies** for the TypeScript core, exact versions in `package-lock.json`: `typescript` 6.0.3, `ajv` 8.20.0, `ajv-formats` 3.0.1, `yaml` 2.9.1, `@types/node` 22.20.5. Tests use the built-in `node:test` on TypeScript sources with type stripping; no test framework. RFC 8785 JCS, exact decimals and instants are implemented in the core and tested against RFC 8785 vectors and the four AdCP 3.2.7 published digests. | Fewer moving parts; JCS and fixed-point decimals are small. |
| D-22 | **Done. One mapping core.** The TypeScript core produces `docs/dryrun/report.json` (`scripts/dryrun.ts`) and carries every Phase 0 regression case (`tests/core`). The Python dry-run harness and its tests were retired after a parity check on the same inputs: identical decisions, blockers, verdicts and values, with 8 cosmetic differences (reason-string formatting; two numbers as JSON numbers rather than strings). `scripts/field_policy.py` stays as the generator of the manifest, which is documentation, and a TypeScript test checks that the core implements every manifest rule id. | PROPOSAL §9: no parallel translators. |
| D-23 | **Artifact ingestion** keeps the original bytes (private copy), content type, SHA-256 artifact id, source protocol/version/commit, document id/revision and retrieval provenance apart from parsed values. Fail-closed limits: 1 MiB, UTF-8 without BOM, YAML or JSON only, no duplicate keys, and no YAML anchors or aliases in OpenProposal artifacts (every value written where it is used). OpenProposal JSON is parsed with exact decimals like YAML; AdCP JSON numbers are doubles by definition. | Build prompt §4 and §9 (size and recursion limits). |
| D-24 | **Direction B builders.** `request_proposals` carries only the authorized brief, the verified brand and a derived key (N-06); the client's commitment follows as `refine_proposals` constraints. One refinement per call (D-13). A revise sends `total_budget` with min = max = amount and flight bounds, each only when the seller declares that dimension in `proposal_refinement.supported_dimensions`; an undeclared dimension is refused, never dropped or moved into `ask`. AdCP 3.2.7 flight constraints are bounds only (`start_no_later_than`, `end_no_earlier_than`), so exact flight equality is a post-condition the successor must pass (`checkSuccessor`). Finalize carries no constraints and is sent only when the connector proves terms-preserving finalize (D-03); its successor must keep the source digest and be a committed inventory hold. | SOURCE_REVIEW 3.2.7 fact 15. |
| D-25 | **Compatibility report.** One shape for both directions and every operation: decision `supported` / `supported_with_declared_extension` (any `ext.nfa_op_adcp` in the projection) / `unsupported`; blocking reasons carry a `bridge.*` code and a resolution; a refused mutating operation sets the local `pre_dispatch_result: PRE_MUTATION_UNSUPPORTED`; a non-executable reverse view is labelled `inspection_only`. Round-trip losses are declared either by the fixture list (stale entries fail) or by the field policy itself (rows not carried in that direction); a commercial term can never be covered by the latter. | Build prompt §4. |
| D-26 | **Phase 2 state is not durable.** The gateway keeps state behind a `Store` interface; Phase 2 ships only `MemoryStore` (per process, lost on restart) and says so in `/bridge/v1/capabilities` (`store.durable: false`). The build prompt allows in-memory repositories in tests only, so this is a declared local-demo limit, not a production path; Phase 3 adds PostgreSQL or PGlite with the outbox behind the same interface before any transaction claim. | PROPOSAL §12 puts durable state in Phase 3. |
| D-27 | **Direction A fixture conventions.** The OpenProposal-backed seller is a fixture: its offer artifact carries an explicit default composition (the golden commitment), which a request projects into an indicative draft and which typed `refine_proposals` constraints recompose. The bridge mints proposal ids as the configured seller agent, keeps the buyer's brief per proposal (revisions re-check it), refuses more than one refinement per call (`UNSUPPORTED_FEATURE`, the declared preview limit), answers unenforceable revisions with typed `unable` results, and issues a committed proposal only with a simulated hold receipt (owner, scope, expiry, acknowledgement). | D-08, D-13, PROPOSAL §6. |
| D-28 | **Bridge API semantics.** `/bridge/v1/*` is a project interface. Every effectful POST needs an `Idempotency-Key` (replay returns the stored reply with `idempotent-replayed: true` and no seller call; a changed payload is `bridge.idempotency_conflict`; a running claim is `bridge.idempotency_in_flight`). Commands carry `expected_revision` (compare-and-swap). A seller successor that fails its post-conditions is `SUCCESSOR_REJECTED` and the revision does not advance; a transport failure is `OUTCOME_UNKNOWN` (no blind retry). Reads are scoped to the authenticated caller (another caller gets 404). The gateway calls sellers with its own credential and derived keys. | D-14, D-15, build prompt §5 and §7. |
| D-29 | **Reconciliation, first step, in Phase 2.** `POST /bridge/v1/operations/{id}/reconcile` resends the exact stored request with the same derived key, so the seller replays the original outcome instead of executing again; the result passes the same post-conditions as a direct call. While an operation is `OUTCOME_UNKNOWN`, other commands on that proposal get `bridge.outcome_unknown`. Only the owner can reconcile, and only an unknown outcome. Polling `get_task_status`, `get_media_buys` checks and the manual-review path remain Phase 3 (D-15). | D-15; build prompt §7. |
| D-30 | **Version handling at AdCP ingress.** A request declaring another major (`adcp_version` 4.x or `adcp_major_version` other than 3) gets `VERSION_UNSUPPORTED`; a higher 3.x release (e.g. `3.3-beta.0`) is served as 3.2 and the response says `adcp_version: "3.2"`. No 3.3.0-beta.0 behaviour is offered (D-01). | N-11; `get_adcp_capabilities.mdx` L87. |
