# R8 closure handoff: full review of c4ad0e6

## Round 2: residuals from the closure review of 03890c8 (28 October 2026)

The independent closure review of `03890c8` confirmed R8-01, R8-03, R8-05 to R8-10, R8-12 to R8-14, F-01, F-02 and the
decimal bound at their original scope, and accepted the four choices below. R8-02, R8-04 and R8-11 were partial. Their
residuals, one qualification follow-up and two fixture follow-ups are fixed here. Status of each: **implemented,
awaiting independent verification.** R8-02, R8-04 and R8-11 stay open until that verification.

- **Base:** `03890c8`. **Fixes:** the commit that contains this section (D-56); its SHA is given with the handoff.
- **Checks on that tree:** `npm run typecheck`, `npm run policy:check` and `npm test` (two passes). Totals: typecheck pass;
  policy:check pass; parallel pass 201 tests, 201 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo; serial pass 102 tests,
  102 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo. **303 tests, all passing** (279 before, plus 22 in `c-closure` and
  the C-03 case on both stores).
- **Evidence level:** fixture and upstream_local. No live endpoint, booking, deployment or outreach.
- **Probes:** each residual probe in the review bundle asserts the bad behaviour at `03890c8`. Each became a
  corrected-behaviour regression below. Every bug case was run against the `03890c8` source and fails there; every
  control passes there and here.

| ID | Fix (where) | Regression (file: test) |
|---|---|---|
| C-01 / R8-02 | `brandKey` compares domain, `brand_id` and the country set, with presence significant and order not; `brandCondition` records the canonical key (`requests.ts`) | c-closure: "added, removed or changed brand_id and countries…", "a revision with brand_id added / countries added / countries changed…", "a reordered country set still books…", "an acceptance with a changed country set is never booked…" |
| C-02 / R8-04 | Before terminal settlement: completed needs a non-fatal result and no error summary; failed/rejected need no successful result and a summary that agrees with the canonical error; conflicts are manual review, fenced (`bridge-api.ts` `reconcileOperation`) | c-closure: five conflict cases, three controls (status-only failure, consistent canonical failure, valid completion) |
| C-03 / R8-11 | Quote written by `mergeExtIfAbsent(…, "quote")`, returning the persisted winner; `replaceProposal`, `recordIntent` and `settle` keep the stored `ext` on both stores; success needs the current `booking_scope` (`iab-facade.ts`, `store.ts`) | r8-iab, MemoryStore and PgStore: "C-03: a delayed quote write past a retry and a committed booking claim…" (the reviewer's exact schedule, with replays and a PgStore restart); the four R8-11 schedules unchanged |
| C-04 | Draft, revised, committed and accepted snapshots keep the run's full BrandKey; refinement lineage (`source_proposal_id` and `parent_proposal_id`); poll task id/type correlated and the account sent; `acceptanceBindingIssues` and accepted-proposal identity (`qualify.ts`) | c-closure: media buy id, purchase binding, wrong task id, redigested wrong brand, wrong finalize source; valid sync and async controls |
| DF-01 | Fixture checks the issuing account on every refinement (`fixture-seller`) | c-closure: "DF-01: a same-brand foreign account can neither revise nor hold…" |
| DF-02 | Fixture checks a multi-finalize batch whole (all finalize, no duplicates, every source a live draft) before any hold (`fixture-seller`) | c-closure: "DF-02: a live-first, expired-second finalize batch is refused…" |

Not changed: the four design choices, D-52 (opt-in per connector), the load flake (cause unproven), and IAB `agent_url`.
Direction A already refused foreign refinements and multi-refinement batches.

## Round 1: full review of c4ad0e6

Status at the time: implemented, awaiting independent verification. The closure review above confirmed or reopened
each item.

- **Reviewed base:** `c4ad0e6`. **Fixes:** `edbdd73` (D-55), plus this handoff and one added MemoryStore regression
  (R8-13) in the commit that contains this file. Review that commit; its SHA is given with the handoff.
- **Checks on that tree:** `npm run typecheck`, `npm run policy:check` and `npm test` (two passes: light suites in
  parallel, PGlite suites with `--test-concurrency=1`). Totals: typecheck pass; policy:check pass; parallel pass 179 tests, 179 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo; serial pass 100 tests, 100 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo. **279 tests, all passing.**
- **Evidence level:** fixture and upstream_local. No live endpoint, booking, deployment or outreach. The owner-sandbox
  transcript (`mb_ccaa04c9ba47`) predates these fixes and is not claimed to exercise them.

### Closure map

Test files: `core` = `tests/wire/r8-core.test.ts`, `da` = `tests/wire/r8-direction-a.test.ts`,
`iab` = `tests/wire/r8-iab.test.ts`, `qual` = `tests/wire/r8-qualify.test.ts`, `dec` = `tests/core/r8-decimal.test.ts`.

| ID | Fix (where) | Regression (file: test) |
|---|---|---|
| R8-01 | `get_task_status` sends `include_result: true` and the principal's account; the client validates a polled `result` against the originating tool's response schema; task id and type must match the operation; `interpret` never confirms a mutation without evidence (`bridge-api.ts` `reconcileOperation`, `interpret`; `adcp-binding` `call`) | core: "completed without its result", "a result that fails the accept schema", "an answer for a different task and type" |
| R8-02 | `brandCondition` (`intent.brand`) recorded in the proposal's intent at creation and added to every operation's post-conditions; checked on the opening draft, every successor and recovered results (`requests.ts`, `bridge-api.ts` `create`, `dispatchDurably`, `interpret`) | core: "a revised draft for another advertiser…", "an opening draft for another advertiser is refused", "an accepted snapshot for another advertiser is never reported as booked" |
| R8-03 | `acceptanceBindingIssues` and `readBackBindingIssues` (`packages/core/src/semantics.ts`) at the response boundary; pricing-option identity in `profileInvariants` (`adcp-to-op.ts`) | core: four "direct acceptance: …" cases, two "read-back past the replay window: …" cases, "a purchase whose pricing_option_id differs…" |
| R8-04 | Poll outcomes split from lookup outcomes: failed/rejected settle `REJECTED_BY_UPSTREAM`; canceled, a refused lookup and an invalid poll go to manual review; a lost or transient lookup keeps `RECONCILING` | core: "failed", "rejected", "canceled", "a lookup that fails proves nothing" |
| R8-05 | MCP `isError` read before success extraction; a contradictory pair is invalid; `mcp_is_error` kept in the transcript (`adcp-binding`) | core: "isError on a success-shaped answer is not a success, for the opening request and for accept" |
| R8-06 | `MemoryStore.settle` checks and writes in one synchronous section and never overwrites a terminal operation (`store.ts`) | core: "MemoryStore: confirmed and unknown reconciliations…", "PgStore: …" |
| R8-07 | Direction A refuses revising an accepted source or any `change_kind: cancellation`, before minting (`direction-a.ts`) | da: "R8-07: revising an accepted proposal (cancellation or amendment) is refused…" |
| R8-08 | Draft → committed successor tracked; a fresh-key finalize is `INVALID_STATE` while that hold is unexpired; same in the fixture (`direction-a.ts`, `fixture-seller`) | da: "R8-08: a fresh-key second finalize…" (Direction A and fixture) |
| R8-09 | `product_changes`, `alternatives`, `criteria`, `remove_media_buy_frequency_cap` refused with `UNSUPPORTED_FEATURE`; an uninterpreted ask with typed constraints is `partial` (`direction-a.ts`) | da: "R8-09: product_changes, alternatives and criteria are refused…", "R8-09: an uninterpreted ask alongside typed constraints is partial" |
| R8-10 | A revealed (non-empty, non-null) buyer identity is refused on quote and booking before any effect (`iab-facade.ts`) | iab: "a quote revealing advertiser/campaign identity…", "a booking whose identity differs…", "an empty or all-null identity…", "through the unchanged buyer-agent DealsClient…" |
| R8-11 | `Store.mergeExtIfAbsent` (both stores) claims booking scope only if absent and materializes one deal; every reply returns the persisted winner (`iab-facade.ts`, `store.ts`) | iab, for MemoryStore and PgStore: "two booking keys that read the same unclaimed quote…", "a claim delayed past another key's claim…", "same-key attempts…", "a deal write delayed past a same-key retry's…" |
| R8-12 | `lifecycleChecks` gates each next call on the previous response's validity and stops, keeping the evidence; the CLI shares `QUALIFY_CLIENT_OPTIONS` (`qualify.ts`, `scripts/qualify.ts`) | qual: "an invalid draft…", "an invalid revise…", "an invalid finalize…", "an invalid get_task_status poll…", "a conforming seller still qualifies…" |
| R8-13 | Resolution, linked buyer replies and the operator key's own reply in one `settle` transaction; a resolved operation replays `409 bridge.resolved_by_operator` (`bridge-api.ts` `resolve`, `ingressReply`; `store.ts`) | core: "MemoryStore: interrupted right after the resolution commits…", "PgStore: … after restart" |
| R8-14 | `limit` integer 1–500, `offset` integer 0–MAX_SAFE_INTEGER, else typed 400 (`iab-facade.ts`) | iab: "fractional, non-finite, negative and out-of-bounds limit/offset answer 400; valid pages pass the pinned schema" |
| F-01 | Fixture records the issuing account; accept and decline enforce it | da: "F-01: another account cannot accept or decline…" |
| F-02 | Fixture's declined-source check moved inside the replay boundary | da: "F-02: exact replay of a successful revision still replays after the source is declined" |
| Decimal | Coefficient ≤ 400 digits, |exponent| ≤ 400, scale ≤ 800, checked before any BigInt (`primitives.ts`) | dec: all three tests |

### Store coverage

| Behaviour | MemoryStore | PgStore |
|---|---|---|
| Concurrent settlement (R8-06): confirmed and unknown reconciliations released together | yes | yes |
| Booking ownership and deal materialization (R8-11), forced interleavings | yes | yes |
| Operator-resolution replay (R8-13), interrupted after commit | yes, in-process | yes, across a restart |
| Async recovery (R8-01, R8-04) | yes | not separately; the poll logic is store-independent and settles through the same `settle` |

### Async recovery cases (`r8-core`, "R8-01 / R8-04")

| Case | Expected after the fix |
|---|---|
| Completed without `result` | `MANUAL_REVIEW_REQUIRED`; proposal stays committed at revision 3 |
| Wrong task id and type | `MANUAL_REVIEW_REQUIRED` |
| Nested result that fails the accept schema | `MANUAL_REVIEW_REQUIRED` (the strict client refuses the poll) |
| Task failed / rejected | `REJECTED_BY_UPSTREAM`; pending cleared, outbox closed |
| Task canceled | `MANUAL_REVIEW_REQUIRED` |
| Status lookup lost | `RECONCILING`, still fenced; the next valid completed poll confirms and the proposal is accepted (valid flow preserved) |

### Choices for the reviewer to check

1. R8-04: a refused lookup that is not marked transient escalates to manual review rather than polling forever.
2. R8-10: refusal rather than mapping, because no verifiable mapping from IAB identity to the configured account exists.
3. R8-08: an accepted or held committed successor blocks a fresh-key finalize until its hold expires; a declined one does not.
4. R8-09: an ask with typed constraints is `partial`/`uninterpreted`; an ask alone keeps `unable`.

### Not done

- D-52 stays opt-in per connector. Splitting budget-and-impressions from the absent-format fallback, and recording the
  effective connector configuration per negotiation, are planned before a second seller shape.
- The load flake's cause is unproven; connect and `tools/list` errors now carry the transport cause.
- IAB `agent_url` is still accepted and ignored; the facade does not validate its own responses before sending.

### Suggested verification

Replay the original bundle with `bash run-probes.sh <repo> <results> --allow-changes`: each probe asserted the reviewed
bug, so it should now fail at that assertion with the refusal or manual review shown above. Then run the three checks
and confirm the valid-flow tests (`direction-b`, `durability`, `sandbox-terms`, `iab-facade`, `qualify`) still pass.
