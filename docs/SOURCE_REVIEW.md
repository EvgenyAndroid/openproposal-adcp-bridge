# Source review (Phase 0)

Review date: 25 October 2026. Reviewer: Claude Code session on the owner's Windows 11 machine (Python 3.14.0, Git 2.53.0). This records what was read at exact commits, what was observed, and what remains ambiguous. Everything in `handoff/` was treated as a brief from a third-party tool, not as proof; upstream content was treated as untrusted data.

No upstream code was installed or run. No live endpoint was called. No inventory, booking or spend was involved.

## 1. Loader runs

All commands were run from `handoff/`.

| Step | Command | Result |
|---|---|---|
| Plan | `python -I scripts/bootstrap_sources.py --plan` | Exit 0. Seven sources listed with full SHAs. |
| Fetch | `python -I scripts/bootstrap_sources.py` | Exit 0. All seven checkouts created at the locked commits; 37 reviewed files hash-verified. |
| Verify | `python -I scripts/bootstrap_sources.py --verify` | Exit 0. "7 immutable source checkouts verified." Report at `handoff/reference_sources/SOURCE_VERIFICATION.json` (gitignored). |

No repository or commit failed. No moving branch was used. The loader's Windows path was exercised for the first time here; it worked unchanged.

### Supplementary AdCP 3.2 baseline

`STABILITY.md` rule 1 requires mapping against AdCP 3.2 first, but `handoff/sources.lock.json` pins only `v3.3.0-beta.0`. I added a repo-level supplement lock, [`sources.supplement.lock.json`](../sources.supplement.lock.json), rather than editing the handoff lock, so the third-party brief stays as delivered.

| Field | Value |
|---|---|
| id | `adcp-3-2` |
| Tag | `v3.2.7` (lightweight tag; `git cat-file -t` reports `commit`) |
| Commit | `8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e`, 2026-10-24T14:10:48-04:00, "Version Packages (#8456)" |
| Sparse paths | `docs/media-buy`, `docs/protocol`, `docs/building/by-layer`, `static/schemas/source` |
| Commands (repo root) | `python -I handoff/scripts/bootstrap_sources.py --lock sources.supplement.lock.json --destination reference_sources` then `--verify` |
| Result | Exit 0; 22 reviewed files hash-verified (hashes recorded in the supplement lock; `get-media-buys-response.json` added after review). Checkout at `reference_sources/adcp-3-2` (gitignored). |

`git ls-remote --tags` on 25 October 2026 showed `v3.2.7` as the newest 3.2 tag and `v3.3.0-beta.0` as the only 3.3 tag. Adding this pin is itself a lock change under `STABILITY.md` rule 2; it is committed separately for review.

## 2. Exact sources

| id | Repository | Commit | Label | Role here |
|---|---|---|---|---|
| `openproposal` | IABTechLab/OpenProposal | `44dfaaf618736219426c311ec997b6d37e94b950` | draft-1, licensed main | Object model |
| `adcp-3-2` | adcontextprotocol/adcp | `b3743fbb45931d78548614a9b5210016203f7f76` | v3.2.12 (v3.2.7 `8d1d3244` until 30 November 2026, §10) | **Mapping baseline** (stable) |
| `adcp` | adcontextprotocol/adcp | `77d5bcd58053111abd44e5911a1222bd677c0d9b` | v3.3.0 (rc.3 `c5f39849` from 24 November, beta.0 `83ce75e5` before it; §9, §11) | Optional gated features only |
| `buyer-agent` | IABTechLab/buyer-agent | `47ac319c9b5e8dd230eab7ae4a3c7406bf101d55` | audited main | Fetched and verified; not reviewed in Phase 0 (optional IAB connector, Phase 4) |
| `seller-agent` | IABTechLab/seller-agent | `ba54aac199e2df42c7dd1bb6b91b291fe2859cf5` | audited main | Same |
| `iab-agentic-primitives` | IABTechLab/iab-agentic-primitives | `ee9ea3c1c612b1be6ae00b75e0ab1b81435f62cc` | v0.5.1 | Same |
| `agentic-direct` | IABTechLab/agentic-direct | `915bda98f4de986aa0bbafe1d64df52fae974e62` | audited main | Same; reference only |
| `aamp` | IABTechLab/AAMP | `0f3eaff7a979df835f6bee5290333c8e3666c95d` | audited main | Same |

On 25 October 2026 `git ls-remote` showed OpenProposal `main` and `HEAD` still at `44dfaaf…`, so the pin is also current main. No newer draft or schema exists upstream.

## 3. Files reviewed, with hashes

SHA-256 of the bytes at each commit (checked out with `core.autocrlf=false`). "Absent" means the path does not exist at that commit.

### OpenProposal `44dfaaf6`

| Path | SHA-256 | Bytes |
|---|---|---|
| `LICENSE` | `71626c231dd7ee795048cb385ecff02c8f2bc5c80ba7f4553286602328abb8fd` | 2802 |
| `LICENSE-CODE` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` | 11358 |
| `README.md` | `f31477f20cf9bd5f1d50eced105d5acdfcdde2f2ec54886800103187ffe507d4` | 8611 |
| `spec/openproposal-3.0.md` | `3682e3bfcda00671bbd1af15574643ca130f972f9d991cfef99b283bb6136373` | 29693 |
| `schema/README.md` | `2a2f273431b03185f26a71ec49186ff0d98afa35866eaf7e2d89465233d7ca99` | 1343 |
| `examples/proposal.yaml` | `c0e3abe111b80121ca51e28a5eb3212d9b3ce0e3f661e845ad842a594fa5f60c` | 960 |
| `examples/line-item-display.yaml` | `863206d58114f210e5967833814413d8ba1303d6cc9c7bab6c566d5b0630e2fe` | 4023 |
| `examples/line-item-ctv.yaml` | `2012d26b490a67f2bfbf4d429157991caa83b23f98277f9e221dceaada442bad` | 1468 |
| `examples/line-item-audio.yaml` | `8722a87a46d3af7a113f7ea946d27d3e5ed982585af2b9256e8daeb35345f596` | 1431 |
| `docs/open-questions.md` | `123f033048dad5f342acef861ef3d5067f6a0e991380606987e3795e2a936af5` | 4514 |
| `docs/comment-process.md` | `ad8210e33d339b37807ace77c1a09667d99dbb01fe793bf9bec5068e6d732075` | 4111 |
| `docs/disposition-log.md` | `8d0579ea743f2af97590e33782b02493bd1810ad835226a3011c8befc7060136` | 534 |

### AdCP: v3.2.7 `8d1d3244` and v3.3.0-beta.0 `83ce75e5`

| Path | v3.2.7 SHA-256 | v3.2.7 bytes | v3.3.0-beta.0 SHA-256 | beta bytes |
|---|---|---|---|---|
| `static/schemas/source/core/canonical-proposal.json` | `af3b98b37ead9a93ad8b7fcc15829c670bfe54e0c7f8b4403562444f0bf851df` | 4888 | `6d5d5bf06cbafbb2ff2b1451c1c858a31b7fa7afc68681d6381b56e0d07d6632` | 16040 |
| `static/schemas/source/media-buy/commercial-terms.json` | `eb0d01267e971e30150c5dc85ede01458b3bed4b19561b1695d74310dd24afa6` | 6510 | `7cfc6cc25d38882fea4ec2047a6f8b398417d8222565d229526f56b967a9b751` | 8309 |
| `static/schemas/source/media-buy/product-purchase.json` | `7fd58adc8d9fa705b3f5de74239a409a1238d74a8532f355daa7551c4b996014` | 6835 | identical | — |
| `static/schemas/source/core/canonical-pricing-option.json` | `837ce91e0f0c4d4e7d7219c969d4bb766a662c20a7351ae16e7dc9385b31b913` | 2620 | identical | — |
| `static/schemas/source/media-buy/proposal-refinement.json` | `217680424186aed1fa353e27876e675136937ab578ab0c7aab78139d740962a4` | 7529 | `e58eb33e8bbf408f448d6adb5f1a4c3dda8c418e658464e7d0bc606f9f376f9a` | 8654 |
| `static/schemas/source/media-buy/request-proposals-request.json` | `522543ddaee1d992ca12ccdb41d42d2ef47c1d250d2addf36e55132f552f9a58` | 3507 | `3e5542d6820d8d9c01d26161eb22988ac5edfef94042833fc1e8608d770a0978` | 4427 |
| `static/schemas/source/media-buy/refine-proposals-request.json` | `d2442e738c6163b45ad4bec868ba426c03af651997ca712c81c4f1b4cb2735ac` | 2914 | `e5dce647bc00529cb2bc5d14ea9d58e6c93cf325607bdedbff3d692de79fbd0f` | 4512 |
| `static/schemas/source/media-buy/accept-proposal-request.json` | `e9b68a8acf994063206258f84719165a421e1f9cfd19e1e962978529745e5d6b` | 6089 | `3f112d29f432d9858e5c3435e625dc9b32ef3faa6f41845ce2c391381d572ea0` | 7903 |
| `static/schemas/source/media-buy/decline-proposals-request.json` | `ec1f3f639f37cac1c384881b1c9700e1720824b32b1d8c72eb51054a5f683237` | 2749 | `160b78f858a39a59fd438aae0a7cd730068dd84e04af4a26ae24b44b1b4b89f0` | 3036 |
| `static/schemas/source/media-buy/list-proposals-request.json` | **absent** | — | `c336fc6cdc3af72737301c91b8010241a06289b2c117021988fb43dc45b65f09` | 5414 |
| `static/schemas/source/core/definition-pin.json` | **absent** | — | `e4e0cef3cc0fe391d02e49e689c8a58ffcfcd26f216303da802ab160c91fdbf9` | 4735 |
| `static/schemas/source/core/hold-policy.json` | **absent** | — | `e7ced712acd8ef14d805610fe4780bc3315d6ea35a515128da32c128ee4d5efb` | 8140 |
| `static/schemas/source/core/version-envelope.json` | `66a294ca3d1ffe5fb816ed594fb2330a621c44ac783be4b9fffcb1eae14fe1ca` | 2736 | identical | — |
| `static/schemas/source/core/error.json` | `b4e16c7c1b66ab847adabb105578a6db1505acec1c56c61b918251d4fa86338a` | 16009 | `700e53f7a7cad743165f90ef9b63e8bc011dc1053f47a6a04c329719368b26e7` | 18152 |
| `static/schemas/source/protocol/get-adcp-capabilities-response.json` | `610ab2af335ccfc1aa0be40535e414dd097bea14ef0e945c4655bf7daa09d00a` | 205033 | `a80cb12c92d3e513fc07470b29dda82868b122c24fbc23ffcece2b8332d49faa` | 243656 |
| `static/schemas/source/enums/proposal-status.json` | `7199d097fbf0fe6053d66e5b0e574caeadd49cba82b66a5c32002abb251230ce` | 1272 | `9e51d26aaf043a18cb6804cb9e666d2447fe7035b4e3182de9266f025de177e0` | 1986 |
| `docs/media-buy/product-discovery/proposal-negotiation.mdx` | `f4663ca897adea50352c3865ff5fc7dd946a04054ab7204138fc5a40b7aa7b11` | 41179 | `2dcb4099856a560e08c508fc421c40233a52c3804c318c0fff4e35a92edbe93e` | 51967 |
| `docs/media-buy/product-discovery/refinement.mdx` | `317d8422e62e6606b6a3b853b882560a4a660e0ba2cd7e6a91f5a91151b8bb82` | 24449 | identical | — |
| `docs/media-buy/task-reference/request_proposals.mdx` | `4f1b488ef39d98917e4b1a6206d323acf9f90116a8bd670b30cc98bbe67d95b1` | 22137 | `1b506d5ef16e00065a9237a62e150d27392f01b73682ae5d4fe3c684c413641e` | 36822 |
| `docs/media-buy/task-reference/refine_proposals.mdx` | `bd7090a82b21217210c42769e94d5e108d7469144e24afd48f773a8c6055d8cc` | 19583 | `03bbe5115c930f32fcbc5a4d2142657af0fde6bd04cb307fefb68b2df71f37eb` | 52892 |
| `docs/media-buy/task-reference/accept_proposal.mdx` | `ac31557c9260301345388e414a51e2ee3efb270184575e059c5fbe2c8a509e39` | 3713 | `cb5462b732315496dcac5925802d48416f6645e47a4a43733ae59d768d74153a` | 9021 |
| `docs/media-buy/task-reference/decline_proposals.mdx` | `44a8ebf185261bf8939a5de66a85b4b5e669067ad283f3a5ddb9a46ba93923e5` | 2410 | identical | — |
| `docs/media-buy/task-reference/list_proposals.mdx` | **absent** | — | `a0fb88ef2cf548680540789cc450b020049a4a65aa64d27a89a0e6b8cb8cdf0e` | 9325 |
| `docs/building/by-layer/L1/security.mdx` | `dde818ab928e56d312429557f09946ad041d66dbc0c9b67f88f4a07da01fca4e` | 329951 | `5dccfae193a57789dc797f17aad15fd718cf9ed0e6c05d388d9bcd1b886e1f73` | 385032 |
| `docs/building/by-layer/L3/error-handling.mdx` | `3f16fa39ac9ef67e99d080322f33e046cc0ee92cdda923372028de9e54f2bc23` | 85570 | `206c33845e7298fb45296ab496a380490cb8cc830c58eb0098342e11bee3c052` | 95496 |

The v3.2.7 hashes are also pinned in `sources.supplement.lock.json`. Every beta hash in this table that `handoff/sources.lock.json` also lists matched it.

## 4. Observed facts

### OpenProposal

1. **No schema, no operations.** `schema/README.md`: schemas "are not published with this first draft". No transport binding, service, or acceptance contract exists in the repository. The only code is the appendix checker and a YAML-parse workflow.
2. **71 field-table rows** in Appendix A (15 proposal, 56 line item), matching `handoff/openproposal-field-catalog.json` row for row. Markers: 6 immutable, 29 seller-set, 12 selectable, 5 settable, 3 supplied, 3 requestable, 11 derived, 2 mixed. `mixed` is used but not defined among the seven markers in §3 (it is defined only in Appendix B).
3. **No combined root.** §2 draws "Proposal → Line Items[]" but no field table names a `line_items` property. The four examples are separate excerpts and never join a proposal to a line item.
4. **No buyer, brand or advertiser identity anywhere in the object.** The only buyer-side identifiers are `brief_ref`, `buyer_requirements.{dsp_seat_id, dsp_id, seat_owner_entity}` and `eligible_bidders[]`. AdCP requires a `brand` (BrandKey) on every proposal's `commercial_terms` and an `account` on accept.
5. **`pricing[]` has no row identifier**, and the draft does not say whether multiple rows are alternatives or additive. `cost_method` is an open enum ("CPM, CPC, flat, etc.").
6. **Four clocks:** `valid_until` (offer), `pricing[].price_valid_until` (rate), `hold_status.hold_expires_at` (hold), `commitment.flight_end` (campaign). The display example has `price_valid_until` 2026-11-15 before `flight_end` 2026-12-21; the draft does not say what happens to the rate after it lapses mid-flight.
7. **Every example `flight_start`/`flight_end` is date-only** (e.g. `"2026-10-06"`), though §5.6.1 gives no type and §4.1 timestamps are "ISO-8601". No timezone rule exists.
8. **Examples expose confidential values.** The display example carries `seller_rate: 20.40` and `floor: 21.00` in the same artifact as buyer commitment data; the CTV and audio examples carry `floor`. The draft does not say which audience may see these.
9. **Example inconsistencies relevant to parsing:** the display `audiences.included[]` names `ep:smb-decision-makers`, which appears in `available[]` only as a `catalog_ref` with no inline id; the CTV example has `hold_status.state: held` with `hold_expires_at` 2026-10-01, earlier than its 2026-10-06 flight start; `derived_units: 3333333` truncates 3,333,333.33 without a stated rounding rule.
10. **`commitment.idempotency_key`** MUST return the original result on replay (§5.6.1), but the draft does not define scope, payload-mismatch behavior or retention.
11. **Comment period dates.** `README.md` and `docs/comment-process.md` at the pin still show the original period, **2026-09-22 → 2026-10-22**, with later issues labelled `post-comment`. Phases 4–6 (adjudication, dispositions, revised draft) are `TBD`; `disposition-log.md` has no entries. Early press coverage also gives 22 October ([ppc.land](https://ppc.land/iab-tech-lab-gives-industry-until-october-22-to-weigh-in-on-aamp-3-0/), [MediaNews4U](https://www.medianews4u.com/iab-tech-lab-unveils-aamp-3-0-to-standardise-agentic-advertising-from-rfp-to-transaction/)). IAB Tech Lab extended comment on OpenProposal to **Tuesday 10 November 2026**. The announcement page carries the banner "Due to overwhelming feedback we are extending public comment to Tuesday, November 10, 2026" ([press release](https://iabtechlab.com/press-releases/iab-tech-lab-introduces-aamp-3-0-with-openproposal/); fetched by this session on 25 October 2026; its subheading still gives the original 22 October date). IAB Tech Lab's 23 October social post says the same ([post](https://www.linkedin.com/posts/iabtechlab_agenticadvertising-aamp-openproposal-activity-7519486583490678784-Ba27), checked by the owner). The extension postdates the pinned commit (9 October), which is why the repo files disagree. **10 November 2026 is the deadline this project uses.** See A-1.
12. **Open questions OQ-1…OQ-7** are tracked as issues #2–#8 (`docs/open-questions.md`). Their mapping impact is tagged per row in [`FIELD_POLICY.md`](FIELD_POLICY.md).

### AdCP 3.2.7 (stable baseline)

1. `request_proposals`, `refine_proposals`, `accept_proposal` and `decline_proposals` request schemas all carry `"x-added-in": "3.2.0"` and no experimental marker. `request_proposals` declares `"x-legacy-fallback": {"tool": "get_products", "mode": "orchestrated"}`.
2. **`list_proposals` does not exist in 3.2.7.** There is no schema, task reference or mention under `static/` or `docs/`. In 3.3.0-beta.0 it is `"x-added-in": "3.3.0"`, `"x-status": "experimental"`, gated by feature id `media_buy.open_opportunities` (`list_proposals.mdx` line 9). This contradicted `STABILITY.md` rule 1 as first written (since corrected). See A-2.
2a. **Accepted proposals are readable in 3.2.7 through `get_media_buys`.** `media-buy/get-media-buys-response.json` (SHA-256 `2d7f2ae602f5291d299cf0ab924229a7393a49599791fa87409372d2af638aa8`) carries `accepted_proposal_id`, `accepted_proposal_terms_digest` and `accepted_proposal`: a `CanonicalProposal` constrained to `proposal_status: accepted` with a `media_buy_id`, described as the current accepted compact proposal including the complete digested commercial envelope. So 3.2 has no general proposal-listing operation, but accepted snapshots can be read back.
3. **Finalize means an inventory hold in 3.2.** `proposal-refinement.json` (3.2.7) defines `action` as `revise | finalize`; finalize "reserves inventory until its expires_at". `refine_proposals.mdx` (3.2.7) lines 11 and 158–178: finalize "changes no commercial terms and returns a new committed proposal backed by an inventory hold". There is no terms-only, hold-policy, extend-hold or definition-pin surface in 3.2.7.
4. **Normative finalize rule.** `proposal-negotiation.mdx` (3.2.7 line 136; beta line 137): compact finalize "copies the draft's complete `commercial_terms` unchanged into a committed snapshot"; an adapter "MUST reject before dispatch rather than compare or repair terms after mutation".
5. **The repricing contradiction is present in both versions.** `refinement.mdx` (byte-identical at both pins) line 236 says finalize "transitions a draft proposal to committed with firm pricing" and that the buyer then executes via `create_media_buy(proposal_id)`. `enums/proposal-status.json` calls committed "Firm pricing with inventory reserved". `get_products.mdx` line 658 (beta) describes legacy `finalize` as "request firm pricing and inventory hold". These read as if finalize can change price, contradicting observation 4. Per the governing rule, finalize never reprices here. See ambiguity A-3.
6. **Required fields (3.2.7).** `CanonicalProposal`: `proposal_id, proposal_kind, proposal_status, name, commercial_terms, terms_digest`. `commercial_terms`: `brand, purchases, start_time, end_time`. Purchase: `product_id, pricing_option_id` (and `pricing`, required inside accepted terms per its description). `CanonicalPricingOption`: `pricing_option_id, pricing_model, currency`; `fixed_price` and `floor_price` are mutually exclusive. Accept: `idempotency_key, account, proposal_id, proposal_terms_digest`.
7. **`terms_digest`** is `sha256:` + base64url SHA-256 of the RFC 8785 JCS serialization of `commercial_terms` (pattern `^sha256:[A-Za-z0-9_-]{43}$`). All money fields are JSON `number`s.
8. **`expires_at`** is "the indicative-terms freshness deadline" on a draft and "the inventory-hold deadline" on a committed proposal.
9. **Wire version.** `version-envelope.json` is byte-identical in 3.2.7 and beta: `adcp_version` is release precision (`"3.2"`, `"3.1-beta"`), and SDKs MUST normalize full semver before emitting it.
10. **`decline_proposals`** (byte-identical at both pins) is terminal: later refine, accept or new logical legacy create returns `INVALID_STATE`; an executed proposal returns `unable`; a new-key repeat decline returns `declined` and keeps the first reason. The 3.2.7 doc links a `/schemas/3.2.1/` request URL with a comment saying the schema "is not yet released in any version".
11. **Idempotency.** `security.mdx` at both pins carries the same core rules: scope `(authenticated_agent, account, idempotency_key)`, conflict on changed canonical payload, "Reusing a key on another tool is a different payload" (3.2.7 line 404, beta line 406), durable declared `replay_ttl_seconds` (1 h–7 d), first-insert-wins for concurrent retries. The files differ by 625 changed lines overall; the fingerprint exclusion list and downstream-key rules still need a line-by-line 3.2.7 read in Phase 1 (gap G-1).
12. **`error.mutation_outcome`** is `"x-added-in": "3.3.0"`. It is not part of the 3.2 error shape.
13. **3.2 capabilities** carry `media_buy.proposal_refinement.supported_dimensions` (`total_budget, cpm, impressions, flight, product_changes, alternatives, criteria`) and `max_alternatives`; no `hold_semantics`.
14. `CanonicalPricingOption.price_breakdown` defines `list_price` with adjustments applied sequentially to reach `fixed_price`, "rounded to currency precision at each step". `accept_proposal.io_acceptance` (`io_id, accepted_at, signatory`) exists in 3.2.7.
15. **Refine constraints are bounds, and `action` is required.** In `media-buy/proposal-refinement.json` (3.2.7), `constraints.flight` accepts only `start_no_later_than` and `end_no_earlier_than`; `constraints.total_budget` (`proposal-budget-constraint.json`) takes inclusive `min`/`max` with a required `currency`. Both `oneOf` branches require `action` (`revise` or `finalize`), and a finalize entry may carry none of `constraints`, `ask`, `criteria`, `product_changes`, `alternatives`, `change_kind`. Found in Phase 1 when building Direction B requests; the built bodies validate against these schemas. Also found by schema validation in Phase 0: `price_breakdown.adjustments` requires at least one entry.

### AdCP 3.3.0-beta.0 additions (capability-gated)

- `commercial_terms.definition_pins[]` (`x-added-in 3.3.0`): seller-authored; requests carrying pins are rejected with `INVALID_REQUEST`; re-verified at finalize and accept. Withdrawn from 3.3 at beta.2 (§8).
- `hold_policy`, `hold_placed_at`, `hold_rank`, `holds` on `CanonicalProposal` (`x-status: experimental`).
- `refine` `action: extend_hold` (experimental, `media_buy.hold_extension`).
- `media_buy.proposal_refinement.hold_semantics: terms_only` (beta capabilities line 1481); `refine_proposals.mdx` beta lines 183–261 cover terms-only finalize and default `inventory_hold`.
- `list_proposals` (experimental, `media_buy.open_opportunities`), `proposal_initiator`, `predecessor_media_buy_id`/`lineage_reason`.
- `error.mutation_outcome`.

The release page for `v3.3.0-beta.0` describes it as for development and staging, not production (per the handoff audit; not re-fetched).

### Handoff claims checked

| Claim (source) | Result |
|---|---|
| All seven pins and 37 file hashes verify (`VALIDATION.md`) | Confirmed on Windows. |
| 71 rows; checker reports 69 keys (`SOURCE_MAP.md`) | 71 rows confirmed by direct count. Checker not run (it is upstream code). |
| Finalize/repricing contradiction exists; normative rule governs | Confirmed; exact lines in fact 5 above. |
| `adcp_version` normalizes `3.3.0-beta.0` → `3.3-beta.0` | Consistent with the envelope rule; for the 3.2 baseline the wire value is `3.2`. |
| `list_proposals` is a 3.2 stable surface (`STABILITY.md`) | **Not confirmed.** Absent from 3.2.7. |
| Comment period closes 10 November 2026 (`PROPOSAL.md`, task brief) | **Confirmed by the owner** from IAB Tech Lab's 23 October announcement. The pinned repo still shows the original 22 October date. |
| The Nexus Engine claims an AdCP–AAMP bridge (from the prior-art review, which is not part of the public repository) | Not re-checked in Phase 0. Remains unverified. |

## 5. Unresolved ambiguities

| ID | Ambiguity | Effect |
|---|---|---|
| A-1 | **Resolved: 10 November 2026.** The pinned repo (9 October) shows the original 22 October close; the banner on IAB Tech Lab's announcement page extends it to 10 November (fact 11). | The feedback draft could enter the formal record if filed by 10 November; it is kept outside this repository. Recheck the repo's `comment-process.md` at the next pin change. |
| A-2 | `list_proposals` is 3.3.0-beta.0 experimental only. | AdCP 3.2 has no general proposal-listing operation. Accepted snapshots are readable through `get_media_buys`; drafts and committed proposals rely on idempotent replay and stored snapshots. `list_proposals` stays behind the 3.3 capability check. |
| A-3 | Finalize "firm pricing" prose vs normative "unchanged commercial_terms". | Resolved for this project in favor of the normative rule (D-03). Worth reporting upstream to AdCP separately. |
| A-4 | OpenProposal has no root join, no pricing-row id, and no rule on multiple pricing rows. | Requires private wrapper and catalog-configured ids. |
| A-5 | OP proposal status vs line status vs AdCP `draft/committed/accepted`. No OP transition table; no OP state for "committed" or "buyer declined". | State table D-07 is a profile convention. |
| A-6 | Unset `settable` field: "all allowed" or "no constraint"? §3 says the default "MUST be explicit" but `settable` has no default key. | Settable fields are preserved, not projected. |
| A-7 | `hold_status` has no quantity, owner, release operation, or rule for what a declined proposal does to a hold. | Decline → `released` mapping left unresolved (D-08). |
| A-8 | Date-only flight values in every example; no timezone rule. | Rejected for execution (D-10). |
| A-9 | JSON-number money in AdCP digests: JCS serializes numbers as IEEE-754 doubles, so a decimal with more significant digits than a double holds cannot survive the digest. | Profile restricts amounts to values that round-trip exactly (D-05). |
| A-10 | AdCP 3.2.7 `security.mdx` differs from beta by 625 lines. | Fingerprint exclusions must be re-read at 3.2.7 before Phase 1 code (G-1). |

## 6. Gaps in this review

- **G-1** The 3.2.7 `security.mdx` idempotency section and `error-handling.mdx` were compared by spot checks only. **Phase 3:** the idempotency rules the bridge relies on were re-read at 3.2.7 (seller rules 2, 6, 7 and 9; the missing-declaration rule; replay as a historical snapshot; the TTL boundary for persisted keys). Two gaps were found and fixed: the bridge did not fail closed without `replay_ttl_seconds` (D-34), and reconciliation would have resent past the window or treated `IDEMPOTENCY_IN_FLIGHT` as a rejection (D-33). The rest of `error-handling.mdx` is still spot-checked only.
- **G-2** The training-agent handlers and tests exist only in the beta checkout (`server/` is not in the 3.2.7 sparse paths). They were not reviewed in Phase 0. **Phase 3:** `server/src/training-agent` and `server/tests/unit` were added to the 3.2.7 sparse paths at the same commit (lock change), and `proposal-negotiation-profiles.ts`, `frequency-caps.ts` and the root `package.json` (SDK pin) are hash-pinned. Only the proposal policy module and its unit test were read; the rest of the training agent was not reviewed or run (D-36).
- **G-3** The IAB buyer/seller/primitives/agentic-direct/AAMP checkouts were fetched and hash-verified but not read; they serve the optional Phase 4 connector. **Phase 4:** the buyer-agent REST clients (`deals_client.py`, `contract_mappers.py`, models), the seller-agent quote and deal routers and services, and the primitives JSON Schemas, golden vectors and `CONFORMANCE.md` were read for the facade (D-37). Agentic Direct and AAMP remain unread.
- **G-4** OpenProposal issues and PRs (#2, #22, #31, #67, #76, #113, #117, #121) were not re-read. Their states are as reported by the handoff audit, which is unverified.
- **G-5** Transitive `$ref` resolution for the 3.2.7 schemas was not attempted.

## 7. Source URLs

- OpenProposal at pin: https://github.com/IABTechLab/OpenProposal/tree/44dfaaf618736219426c311ec997b6d37e94b950
- Spec: https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/spec/openproposal-3.0.md
- Open questions: https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/docs/open-questions.md
- Comment process: https://github.com/IABTechLab/OpenProposal/blob/44dfaaf618736219426c311ec997b6d37e94b950/docs/comment-process.md
- AdCP v3.2.7: https://github.com/adcontextprotocol/adcp/tree/8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e
- AdCP v3.2.7 negotiation guide: https://github.com/adcontextprotocol/adcp/blob/8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e/docs/media-buy/product-discovery/proposal-negotiation.mdx
- AdCP v3.2.7 refinement overview (contradiction): https://github.com/adcontextprotocol/adcp/blob/8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e/docs/media-buy/product-discovery/refinement.mdx
- AdCP v3.3.0-beta.0: https://github.com/adcontextprotocol/adcp/tree/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc
- AdCP beta `list_proposals`: https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/list_proposals.mdx
- AdCP beta `refine_proposals` (terms-only): https://github.com/adcontextprotocol/adcp/blob/83ce75e5abddeacc3d6586d3d07b9fa5b0cd41fc/docs/media-buy/task-reference/refine_proposals.mdx

## 8. Rebaseline, 12 November 2026 (STABILITY rule 6)

Checked after OpenProposal's comment period closed on 10 November, with `git ls-remote` and a blob-less clone of AdCP. Upstream text was read as data. **No pin changed.** The locks still name OpenProposal `44dfaaf6`, AdCP v3.2.7 `8d1d3244` and AdCP v3.3.0-beta.0 `83ce75e5`.

| Source | Upstream on 12 November | Effect on the bridge |
|---|---|---|
| OpenProposal | `HEAD` is still `44dfaaf6`, the pin. The only tag is `v3.0-draft-1`. No draft-2 and no merged dispositions. | None. |
| AdCP 3.2 | v3.2.8, v3.2.9 and v3.2.10 tagged. The structural schema changes come from upstream #8532, which reopens the proposal-flow schemas: `additionalProperties` moves from `false` to `true` on most proposal and media-buy schemas, `canonical-product` lists 21 fields a 3.2 product must not carry, `request-proposals-response` adds `feed_version` and `pricing_version` to its must-not list, and the error branches of `control-media-buy-response` and `media-buy-commitment-response` must not carry `warnings`. | Compatible. The full suite (343 tests, oracles included) passes with the v3.2.10 `static/schemas/source` swapped in locally. The bridge still validates against v3.2.7, which is stricter: an unknown property that a 3.2.10 counterpart may now send is refused rather than accepted. That fails closed. |
| AdCP 3.3 | v3.3.0-beta.5 is the latest tag. `commercial_terms.definition_pins` was withdrawn at beta.2 (upstream `b08a56e54`, #8537; planned for 4.0). Between beta.0 and beta.5, `canonical-proposal` reorganized its conditional rules and made `proposal_initiator` an enum reference; the proposal requests reopened `additionalProperties`; `version-envelope` and `error` gained `x-max-*-4.0` annotations only. | None at runtime: v0.1 negotiates 3.2 only. The pin is a beta.0 snapshot that upstream has moved past. The text that called pins required on 3.3 is corrected (STABILITY rule 1, D-01, field-policy notes). |

The 3.2 re-pin to v3.2.10 and the 3.3 re-pin to a release candidate or GA are each their own reviewed change under rule 2, after the public release (D-64).

## 9. Rebaseline and 3.3 re-pin, 24 November 2026 (STABILITY rules 2 and 6)

Checked with `git ls-remote` and a blob-less clone of AdCP; upstream text was read as data. **One pin changed:** `adcp` in `handoff/sources.lock.json` moves from v3.3.0-beta.0 `83ce75e5` to v3.3.0-rc.3 `c5f39849d5be6d8521d089ba35fe7faaa1b68380` (commit 22 November 19:10Z, release 19:15Z). The loader fetched and verified it, and `handoff/PACKAGE_MANIFEST.json` carries the new lock hash. OpenProposal `44dfaaf6` and AdCP v3.2.7 `8d1d3244` are unchanged.

| Source | Upstream on 24 November | Effect on the bridge |
|---|---|---|
| OpenProposal | Tip `ebb9fb88` adds contribution terms (docs only). The spec is still the `44dfaaf6` text, the only tag is `v3.0-draft-1`, and there are no dispositions. | None. |
| AdCP 3.3 | v3.3.0-rc.3 is the latest tag. Upstream says it is the last release candidate unless a normative fix forces rc.4, and that main takes fixes only until GA (planned for 3 December). 15 of the 16 reviewed files changed since beta.0; only `LICENSE` is identical. Structurally: `commercial-terms` no longer has `definition_pins`; `canonical-proposal` reopened `additionalProperties`, reorganized its conditionals (seller-initiated updates and cancellations, hold policy, holds) and made `proposal_initiator` an enum reference; the request, refine and accept requests reopened `additionalProperties`; `version-envelope` and `error` gained `x-max-*-4.0` annotations; `get-adcp-capabilities-response` changed widely (138 structural changes, none on the 3.2 path). New experimental `installment_changes` on `refine_proposals` (`media_buy.installment_refinement`) and `unsatisfied_installment_changes` in its response. | Pin moved (D-65). No runtime change: v0.1 negotiates 3.2 only. Field-policy notes, the `definition_pins` pointer comment, the inspector's terms-only text, STABILITY and NOTICES now name rc.3. |
| AdCP 3.2 | v3.2.12 (20 November) is the latest 3.2 tag. From v3.2.10 to v3.2.12, 309 schema files changed: 490 more `additionalProperties` moved from `false` to `true` (upstream backport "open schemas that were closed by accident"), and some schemas added must-not (`not: required`) rules. | Pin unchanged at v3.2.7. With v3.2.12's `static/schemas/source` swapped in locally, 343 of 344 tests pass. The one failure is the new `installment_changes` test: the open schema lets the field through and the Direction A handler drops it. That is a prerequisite for the 3.2 re-pin, not a launch issue (D-65). |

Results on the re-pinned tree with v3.2.7 schemas: typecheck clean, 344 of 344 tests pass with none skipped (oracles included), `field policy up to date`, and the dry-run report changes only in its source labels and note text.

A local checkout of the old pin fails verification after this change. Remove `handoff/reference_sources/adcp` and run the loader again. The rc.3 pin is superseded by v3.3.0 (§11).

## 10. 3.2 re-pin to v3.2.12, 30 November 2026 (STABILITY rule 2; D-66, D-67)

Prompted by issues #1 and #2 on the public repository. Checked with `git ls-remote` and a blob-less clone of AdCP; upstream text was read as data. v3.2.12 is still the latest 3.2 tag, and v3.3.0-rc.3 is still the latest 3.3 tag. **One pin changed:** `adcp-3-2` in `sources.supplement.lock.json` moves from v3.2.7 `8d1d3244` to v3.2.12 `b3743fbb45931d78548614a9b5210016203f7f76` (commit 20 November 15:27Z). The loader fetched it and verified all 25 reviewed files.

| Reviewed files | At v3.2.12 |
|---|---|
| Changed (11) | `core/canonical-proposal.json`; `media-buy/proposal-refinement.json`; the request schemas for `request_proposals`, `refine_proposals`, `accept_proposal` and `decline_proposals`; `core/error.json`; `protocol/get-adcp-capabilities-response.json`; `media-buy/get-media-buys-response.json`; `refinement.mdx`; `package.json` |
| Unchanged (14) | `commercial-terms.json`, `product-purchase.json`, `canonical-pricing-option.json`, `version-envelope.json`, `proposal-status.json`; `proposal-negotiation.mdx` (so the guide's examples and digests are the same); the four task-reference pages; `security.mdx`; `error-handling.mdx`; both training-agent oracle files |

- **Request schemas.** The five request objects Direction A serves (each request, each refinement and each decline) reopen `additionalProperties`. None gains a property name. Direction A now refuses unknown fields in its handlers (D-66), and a test keeps its allowlists equal to the pinned property sets.
- **Unchanged facts.** `price_breakdown.adjustments` still has `minItems: 1` (row 40). `get_media_buys` still defaults `status_filter` to `["active"]`. Flight constraints are still bounds only, and the decline-reason enum is the same 10 values.
- **Oracle.** The pinned commit still locks `@adcp/sdk` 14.0.0-rc.53, so `scripts/oracle/package-lock.json` is unchanged. Only the oracle's `SOURCE.json` names the new commit.

Results on the re-pinned tree with v3.2.12 schemas: typecheck clean, 353 of 353 tests pass with none skipped (233 parallel and 120 PGlite; oracles included; 344 before, plus 9 new), and `field policy up to date`. The dry-run report changes only in its labels. CI (`.github/workflows/ci.yml`) gives the same 353 on Node 22.19.0 and 24.6.0.

A local checkout of the old pin fails verification after this change. Move `reference_sources/adcp-3-2` aside and run the loader again.

## 11. 3.3 GA re-pin to v3.3.0, 3 December 2026 (STABILITY rule 2; D-71)

Prepared on 1 December against upstream main `af1c94cc` as the GA stand-in (47 commits after rc.3), then re-checked at the tag on 4 December. The tag is 55 commits after rc.3, and the stand-in is its ancestor. The 8 commits between them change none of the paths below, so every finding holds at the tag. Upstream text was read as data. **One pin changes:** `adcp` in `handoff/sources.lock.json` moves from v3.3.0-rc.3 `c5f39849` to v3.3.0 `77d5bcd58053111abd44e5911a1222bd677c0d9b` (Version Packages, adcp#9310; commit 3 December 2026, 17:55Z; GitHub release published 4 December, 05:18 UTC). The loader fetched it and verified all 16 reviewed files, and `handoff/PACKAGE_MANIFEST.json` carries the new lock hash. v3.3.1 followed on 4 December; it is docs-only (no schema, task, storyboard or normative change), so the pin stays at v3.3.0.

| Reviewed files (16) | rc.3 to v3.3.0 |
|---|---|
| Changed (6) | `core/canonical-proposal.json` (bounds on the experimental `holds` readback), `proposal-negotiation.mdx` (the "proposal agent" paragraph reworded), `error-handling.mdx` (`mutation_outcome: unknown` becomes a MUST in 4.0, not 3.4), `security.mdx` (wording, same rule), the training agent's `proposal-negotiation-profiles.ts`, `package.json` |
| Unchanged (10) | `LICENSE`, `commercial-terms.json`, `error.json`, `version-envelope.json`, the request schemas for `request_proposals`, `refine_proposals` and `accept_proposal`, `get-adcp-capabilities-response.json`, `decline_proposals.mdx`, the training agent's unit test |

- **Gated 3.3 fields (#8512).** Bounds only: `maxItems` and `maxLength` on `holds`, a `hold-policy` string, `installment-change.product_id` and `list_proposals` ids and cursors. No property was added or removed, and every one stays `x-status: experimental`.
- **Not in the bridge's surface.** #8951 (account operator as a registrable domain) and #8876 (`format_option_ref` for repeated `format_kind`) apply to accounts and creative manifests.
- **Runtime.** None (D-71).

Results on the re-pinned tree: typecheck clean, 353 of 353 tests pass with none skipped (233 parallel and 120 PGlite, oracles included), and `field policy up to date`. The dry-run report changes only in its 3.3 label and commit. CI gives the same 353 on Node 22.19.0 and 24.6.0.

## 12. OpenProposal 1.0 pin, 1 January 2027 (STABILITY rule 2; D-72)

Upstream text was read as data. **One pin added, none moved:** `openproposal-1-0` in `sources.supplement.lock.json`, at v1.0 `80bcfdbba056b001c8a4ede6f3e76a489e25b019` (released 16 December 2026), with five reviewed files hashed. Draft 1 stays pinned at `44dfaaf6` for profile v0.1.

What matters to the bridge:

- **Renamed or folded:** `seller_id` and `seller_name` became `seller`; `valid_from` and `valid_until` became `offer_window`; `commitment_bounds` and `min_spend` became `commitment.bounds[]`; the flight moved out of `commitment` to `flight`.
- **Removed:** `type`, `brief_ref` and `commitment.idempotency_key`, which v0.1 requires.
- **New binding terms:** `issued_to`, `sold_as`, `guarantee`, `measurement`, `preemption`, `agency_commission` and the buyer's `selected[]`.
- **Intervals exclude their end,** as AdCP flights do, so instants carry over unchanged.
- **Open point:** 3.2 says an absent settable value means `default`, and 5.5.3 says an absent flight means all of `allowed`. The bridge refuses `flight.default` rather than choose.

A local checkout made before this change lacks the new source. Run the supplement loader again.
