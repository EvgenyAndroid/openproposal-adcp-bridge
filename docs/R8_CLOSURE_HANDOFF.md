# R8 closure handoff: full review of c4ad0e6

**Closure status (28 October 2026):** every item from the full review of `c4ad0e6` is independently verified closed
at its reported scope: R8-01 to R8-14, F-01, F-02, the decimal bound, C-01 to C-04, DF-01, DF-02, the Round 3 follow-ups
and Q-01. The last fix, Q-01, was verified at `eeaecac95a71c43c0bfd644e0908b17b9c958ef8`: typecheck, policy check and
325 of 325 tests on the first run, no skips, and 25 independent probe cases. Each round below keeps its own history.
"Closed" means the reported defect is fixed and exercised with a valid control. It is not proof that a subsystem has no
other bugs, and it is not a third-party interoperability claim.

Limits that remain: the conservative full-detail error comparison; escalation of an outer `submitted` poll before the
shared classifier; D-52 opt-in per connector; the four design choices; IAB `agent_url`; the load flake (`ECONNRESET` under
load, since diagnosed and fixed in D-59); the owner sandbox, untested on the post-R8 SHAs; and third-party partner qualification
(Phase 5), still open.

## Round 4: Q-01 from the verification of fc836fa (28 October 2026)

The verification of `fc836fa` passed 317 of 317 tests on its first run. It closed every Round 3 item: C-02 / R8-04, both
qualifier cases, the MemoryStore insert and the moving-clock batch. It found one P2 compatibility issue, Q-01: the replay
comparison rejected a replay whose only change was the protocol-generated `message`. That is a false rejection, not an
unsafe booking. **Independently verified closed at `eeaecac`.** The comparator excludes the response-time
`replayed`, `message` and `timestamp` fields, and schema-valid `message` changes qualify. A root `timestamp` on a
`request_proposals` reply is still rejected by the pinned response schema before the comparison runs, so
timestamp-bearing replies are not claimed to pass end to end.

- **Base:** `fc836fa`. **Fix:** the commit that contains this section (D-58); its SHA is given with the handoff.
- **Checks on that tree:** typecheck pass; policy:check pass; parallel pass 221 tests, 221 pass, 0 fail, 0 cancelled,
  0 skipped, 0 todo; serial pass 104 tests, 104 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo. **325 tests, all
  passing** (317 before, plus 8 Q-01 cases). This was the first and only full run on this tree; there were no red runs.
- **Evidence level:** fixture and upstream_local. Owner-sandbox compatibility is still untested.

| ID | Fix (where) | Regression (file: test) |
|---|---|---|
| Q-01 | The replay is compared canonically with the original after removing only the envelope fields produced at response time: `replayed`, `message` and `timestamp` (protocol-envelope.json; security.mdx rules 2 and 4). Status, `task_id`, `context`, errors and the whole task payload must still match (`qualify.ts`) | c-closure: "Q-01: a replay where only the replay's protocol message differs / original and replay carry the same message / the replay's JSON keys are in another order still qualifies"; "Q-01: a replay that changes the draft's expiry / changes a cached product / reorders a cached array (the country set) under an honest digest / changes its task status fails idempotency.replay_payload before anything else"; "Q-01: a replay without its marker still fails idempotency.replay…"; the earlier brand-change, TASK_FAILED-summary and valid sync/async controls unchanged |

**On the `fc836fa` qualifier:** only "only the replay's protocol message differs" fails. The other seven Q-01 cases already
behaved correctly there and still do.

Not changed: the conservative full-detail error comparison and the escalation of an outer `submitted` poll before the
shared classifier. The reviewer recorded both as limitations, not unsafe paths.

## Round 3: follow-ups from the verification of 933b0fd (28 October 2026)

The verification of `933b0fd` closed C-01, C-03, C-04, DF-01 and the original DF-02 case at their original scope.
C-02 / R8-04 stayed partial. It also recorded two separate follow-ups and a fixture clock limitation. All are fixed
here. **Independently verified closed at `fc836fa`**, including C-02 / R8-04.

- **Base:** `933b0fd`. **Fixes:** the commit that contains this section (D-57); its SHA is given with the handoff.
- **Checks on that tree:** typecheck pass; policy:check pass; parallel pass 213 tests, 213 pass, 0 fail, 0 cancelled,
  0 skipped, 0 todo; serial pass 104 tests, 104 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo. **317 tests, all
  passing** (303 before, plus 14 new). The first full run on this tree had two load-flake failures in the parallel pass,
  both `fetch failed (cause: ECONNRESET)`, one in `c-closure` and one in Direction A. Its serial pass was 104 of 104. The
  rerun above is the clean result (see STATUS, load flake).
- **Evidence level:** fixture and upstream_local. No live endpoint, booking, deployment or outreach. Owner-sandbox
  compatibility with the lineage checks is still untested.

| ID | Fix (where) | Regression (file: test) |
|---|---|---|
| C-02 / R8-04 | `classifyTaskTerminal` (`packages/core/src/semantics.ts`), shared by the gateway poll and the qualifier. Completed needs a terminal success result (status absent or `completed`) with no `adcp_error` and no summary. Failed or rejected needs no result (status only) or a canonical failure: `status: "failed"` with `adcp_error` and/or `errors[]`. `adcp_error` must agree with `errors[0]`, and the summary with the canonical error, on code, message and (where both give them) canonically compared details. Anything else is a conflict: manual review, fence kept | c-closure: "async finalize, completed poll where the result is still submitted" and its finalized control; "completed whose result is still submitted"; payload-only failure (completed → manual; failed and rejected with a matching summary → rejected, controls); `adcp_error` vs `errors[]` disagreement; summary details disagreement; matching details in another key order (control); the earlier eight cases unchanged |
| Qualifier | Polls continue only while the classifier says pending; the result is used only after the whole terminal envelope classifies as success. The replay must equal the original body canonically, except `replayed`; the conflict probe and every later call wait on it (`qualify.ts`) | c-closure: "a completed poll with a successful result and a TASK_FAILED summary…", "a replay that changes only the draft's brand…"; qualify: the R3-04 replay case now also expects `idempotency.replay_payload` |
| MemoryStore insert | `insertProposal` refuses an existing id, like PgStore's unique key; the facade answers the delayed quote 503 contention (`store.ts`) | r8-iab, MemoryStore and PgStore: "a delayed initial quote insert, released after a same-key retry and booking A…", with a PgStore restart |
| DF-02 clock | The fixture reads the clock once per refine batch and uses that time for every check and hold (`fixture-seller`) | c-closure: "DF-02: a clock that crosses a draft's expiry mid-batch…" |

**These new tests on the `933b0fd` source:**
- **Fail there:**
  - async finalize with a submitted result;
  - the `adcp_error`/`errors[]` and details disagreements;
  - both payload-only failure controls (the interoperability gap);
  - both qualifier cases;
  - the moving clock;
  - the MemoryStore insert case.
- **Pass there:**
  - "completed with a submitted result" and "completed with a payload-only failure" on accept, because accept's
    downstream checks already kept them in manual review (finalize had no such defense);
  - the matching-details control;
  - the finalized control;
  - the PgStore insert case.
- **Fails there only through its new expectation:** the qualify R3-04 replay case.

## Round 2: residuals from the closure review of 03890c8 (28 October 2026)

The independent closure review of `03890c8` confirmed R8-01, R8-03, R8-05 to R8-10, R8-12 to R8-14, F-01, F-02 and the
decimal bound at their original scope, and accepted the four choices below. R8-02, R8-04 and R8-11 were partial. Their
residuals, one qualification follow-up and two fixture follow-ups are fixed here. Status of each: **implemented,
awaiting independent verification.** (Verified at `933b0fd`: C-01 / R8-02, C-03 / R8-11, C-04, DF-01 and DF-02;
C-02 / R8-04 closed in Round 3.)

- **Base:** `03890c8`. **Fixes:** the commit that contains this section (D-56); its SHA is given with the handoff.
- **Checks on that tree:** `npm run typecheck`, `npm run policy:check` and `npm test` (two passes). Totals: typecheck pass;
  policy:check pass; parallel pass 201 tests, 201 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo; serial pass 102 tests,
  102 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo. **303 tests, all passing** (279 before, plus 22 in `c-closure` and
  the C-03 case on both stores).
- **Evidence level:** fixture and upstream_local. No live endpoint, booking, deployment or outreach.
- **Probes:** each residual probe in the review bundle asserts the bad behaviour at `03890c8`. Each became a
  corrected-behaviour regression below. Correction (verification of `933b0fd`): the unmodified `c-closure.test.ts`
  on the `03890c8` source gives 17 failures and 5 passes, not a clean split. "Completed with a fatal canonical result"
  already reached manual review there through the accept checks, and the reordered-country control books there but
  fails its new canonical-intent assertion.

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
