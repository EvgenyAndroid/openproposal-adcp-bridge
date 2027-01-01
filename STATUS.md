# Status

Updated 1 January 2027.

**OpenProposal 1.0, read side (1 January 2027; D-72).** Profile `nfa-op-adcp/fixed-cpm-v0.2` reads OpenProposal 1.0 (`80bcfdb`) and runs the same executable subset as v0.1, in previews and Direction B. Evidence: `fixture` only.
- **Fixed on the way:** v0.1 accepted a draft-1 offer carrying a 1.0 term, such as a guarantee or a minimum, and dropped the term. It now refuses any 1.0-only key with one reason.
- **Verification:** typecheck clean, 511 of 511 tests pass with none skipped (oracles included), and `field policy up to date`.
- **Write side (D-73).** An AdCP proposal is shown as a 1.0 document. A committed one carries its hold, and an accepted one carries `assent[]`. Accepting a 1.0 offer needs the `version` and `record_digest` the buyer read. Two digests match the ones IAB Tech Lab's Proposal Store (`a5f5985`) computes for the same documents.
- **Proposal Store prototype (D-74; `upstream_local`).** An AdCP 3.2 buyer requested, revised, held and bought $48,000 of display from unmodified Proposal Store code (`a5f5985`) on one machine: 10 of 10 checks, including the store's own `record_digest` matching the bridge's. The record is [`docs/transcripts/proposal-store-local.json`](docs/transcripts/proposal-store-local.json). The offer, buyer and passport registry were test doubles, and the store's ad server was its sandbox.
- **Not built:** Direction A with a 1.0 artifact, and a Proposal Store buyer buying from an AdCP seller.

**AdCP 3.3 GA re-pin (4 December 2026; D-71).** The 3.3 reference moves from v3.3.0-rc.3 `c5f39849` to v3.3.0 `77d5bcd5`: tag commit 3 December, release published 4 December. Upstream shipped GA from rc.3, with no rc.4. The schemas the bridge reads gained only bounds on experimental fields (#8512). The refinement, commercial-terms, error and request schemas are unchanged, and `definition_pins` is still absent. Runtime is unchanged, because v0.1 negotiates 3.2 only. v3.3.1 (4 December) is docs-only, so the pin stays at v3.3.0 (SOURCE_REVIEW §11). Typecheck clean, 353 of 353 tests pass with none skipped, oracles included, locally and in CI on Node 22.19.0 and 24.6.0. The personal-data rescan finds no hits in content.

**Public-preview issues and the 3.2 re-pin (30 November 2026).** An outside reader opened nine issues on release day (`#1` to `#9`). Every cited line matched `8cb3820`.
- **Fixed (D-66 to D-70):**
  - #1: Direction A refuses unknown request fields in its handlers, so the guarantee no longer depends on the schema pin.
  - #2: the 3.2 baseline is re-pinned from v3.2.7 to v3.2.12 `b3743fbb` (SOURCE_REVIEW §10).
  - #3: CI, on both engines floors, failing on any skipped test.
  - #5: a decline-reason drift guard.
  - #6: the OpenProposal version comes from the stored lineage.
  - #7: a seller that answers a 3.2 request with 3.3 is refused at the capability gate, on every response and in the qualification kit.
  - #8: the IAB facade says before booking that PG deals carry no OpenRTB deal id.
- **Deferred:** #4, the rounding rule as a connector term. It waits for a second seller shape.
- **Declined:** #9, the Node floor stays (D-60).
- **Verification:** with v3.2.12 schemas, typecheck clean, 353 of 353 tests pass with none skipped (oracles included), and `field policy up to date`. That was the local run, and CI matches it on Node 22.19.0 and 24.6.0. The personal-data rescan of the branch, main and prerelease found 0 hits (531 blobs, 82 commits).
- **Runtime changed, rerun owed.** Direction A refuses more, Direction B validates against v3.2.12, checks the served version and reports lineage depth, and the facade says more. The 28 October owner-sandbox record (`mb_f003d3d5c380`) predates all of this. A rerun on the new main is owed, and it needs the owner's go.

**Pre-launch rebaseline and 3.3 re-pin (24 November 2026, STABILITY rules 2 and 6).** Launch moved to 30 November. OpenProposal is unchanged: the spec is still `44dfaaf6`, and the upstream tip `ebb9fb88` adds contribution terms only. The 3.3 reference moves from v3.3.0-beta.0 `83ce75e5` to v3.3.0-rc.3 `c5f39849` (D-65, SOURCE_REVIEW §9), the last planned release candidate; GA is planned for 3 December. 15 of the 16 reviewed files changed since beta.0. None of it reaches the runtime, because v0.1 negotiates 3.2 only. Results with the v3.2.7 schemas: typecheck clean, 344 of 344 tests pass with none skipped (oracles included), and the field policy is up to date. With v3.2.12's schemas swapped in, 343 of 344 pass. The one failure is the new `installment_changes` test: v3.2.12's open schemas let that field through, and Direction A drops it. That is recorded in D-65 as a prerequisite for the 3.2 re-pin, which stays after release. Runtime behaviour is unchanged since the 28 October owner-sandbox run (`98d2567`, now `beb99a2`). In `packages/` only a comment and field-policy note and reason text changed, and `scripts/sandbox-pair.ts` is unchanged. Re-pin commit: `c39f163`.

**Pre-release rebaseline (12 November 2026, STABILITY rule 6).** No pin changed (D-64, SOURCE_REVIEW §8). OpenProposal is unchanged at `44dfaaf6` after the comment period. AdCP 3.2.10 reopened the proposal-flow schemas; the full suite (343 tests, oracles included) also passes with v3.2.10's schemas swapped in, and the v3.2.10 re-pin follows release as its own change. AdCP 3.3 withdrew definition pins at beta.2, so the claims that 3.3 requires them were corrected (STABILITY rule 1, D-01, field-policy notes); v0.1 still negotiates 3.2 only and refuses a proposal that carries pins. Rebaseline commit: `5cff13e`. Re-check again before release. The owner-sandbox rerun on a post-rewrite commit was held until after the 16 November re-check, on the owner's instruction; it is still the owner's call (see above).

**History rewritten (10 November 2026), before public release.** Personal data was removed from every commit. Author and committer identities now use the owner's GitHub no-reply address. Three things were removed from all history: compiled Python files that held local machine paths, the prior-art review with its raw evidence (which held third-party email addresses), and the unfiled OpenProposal feedback draft. Commit IDs changed as a result. Earlier reviews, the transcripts and this file cite pre-rewrite IDs (for example `98d2567`, the current run's recorded `bridge_commit`); [`docs/commit-map.txt`](docs/commit-map.txt) maps each old ID to its new one. No evidence value was edited: run ids, digests and recorded requests and responses are unchanged. Commit messages had their own hash references rewritten by the tool.

The final-sweep review of commit 580d250 (packaged 26 October) reopened the Phase 3 and 4 gates with eight P1 findings. All 13 findings are now fixed locally, each with regression tests that failed before the fix (see the closure table below). On this local evidence the Phase 3 and 4 gates pass again:
- **Phase 3 (reliable transactions):** transaction, concurrency and crash gates pass on MemoryStore and a durable PGlite store.
- **Phase 4 (optional IAB SDK compatibility):** the unchanged IAB buyer-agent client quotes and books PG deals through the facade, backed by a seller-contracted impression volume.

The test suites and gate tests are fixture and upstream_local evidence. The live sandbox pairing runs below are owner_sandbox evidence.

**Re-check of b0378f8 (27 October 2026).** The re-check found four more P1s and one P2 in the bridge (R3-01 to R3-05). All five are now fixed locally, each with regression tests adapted from the reviewer's probes that failed before the fix. On this local evidence the Phase 3 and 4 gates pass again. The fixes are on `origin/main`. **Independent re-check:** the reviewer inspected the fixes and ran 29 targeted tests successfully on `b32bca5` (27 October); the specific earlier failures are addressed. That was a targeted check of R3-01 to R3-05, not a full re-review or a certification of every schedule. The console findings (C3-01 to C3-03) belong to the sales-agent repository and were fixed and shipped there.

**Sandbox seller mapping (D-52).** An opt-in connector setting, `seller_terms: "budget_and_impressions"`, now accepts the owner's sandbox seller shape. Purchase budget must equal the total budget, impressions must be exactly floor(budget × 1000 / CPM), and both are verified at revise, finalize and accept. The OpenProposal view carries them as a declared extension, with the product's non-guaranteed delivery status. The default stays spend-only and refusing, and the IAB guaranteed path still refuses this seller. This is tested against a fixture that mirrors the seller (`tests/wire/sandbox-terms.test.ts`, 8 tests). **Live runs (27 October, owner's instruction):** `scripts/sandbox-pair.ts` ran the bridge's Direction B against `sandbox.sell.nofluffadvisory.com` with the opt-in, request → revise → finalize → accept.
- **Current evidence: `mb_f003d3d5c380`** (owner_sandbox; rerun on `98d2567`, 28 October, on the owner's instruction, after D-61 to D-63 were independently verified). Sandbox only: nothing delivers or bills, and the read-back marks the buy `sandbox: true` (`pending_creatives`). The run used a clean tree and one fixed connector context (`seller_terms: budget_and_impressions`, `purchase_formats: by_product`, revision `nofluff-sandbox-connector@0.1.0`); the transcript records `bridge_commit` and `connector_context`, and the bridge records the same terms on the negotiation. All 13 script checks passed with no findings. A separate check of the saved transcript passed 36 of 36:
  - every seller request and response, and the read-back, valid against the 3.2.7 schemas;
  - lineage: the revise targets the draft, and the revised proposal's parent is the draft; the finalize targets the revised proposal (`committed`, parent the revised one); the accept targets the committed id and digest;
  - digests: each of the draft, revised, committed and accepted terms recomputes to its `terms_digest`, and finalize preserved the revised terms;
  - acceptance: one acceptance invocation captured by the client observer, every bridge command `CONFIRMED`, the proposal `accepted`; it was not ambiguous, so no reconciliation was needed. The observer is preloaded outside the script (now `scripts/wire-observer.mjs`) and logs each request before `fetch` sends it, so it counts client invocations; it does not by itself prove transmission or seller receipt, and its HTTP statuses are not paired with requests. Its log is kept verbatim as `docs/transcripts/sandbox-live-wire.jsonl` (bodies and statuses, no headers; sha256 `970c354b…c167`): 8 tool calls, one of them `accept_proposal`;
  - read-back: exactly one buy, bound to the accepted proposal id and digest.
  **Independent review (28 October):** `98d2567` and the transcript at `96de0e8` reviewed, no blocking finding: 81 of 81 offline checks, 5 clean-tree guard cases and typecheck pass; lineage, recomputed digests, unchanged finalize terms, acceptance and read-back agree; the commit and connector records meet the fixed-context condition for this run. Follow-ups, done:
  - stale references: `docs/PARTNER_QUALIFICATION.md` and D-52 now name this run as current and the earlier transcript by its git commit;
  - the saved read-back request omitted `adcp_version` (sent as `"3.2"`; both forms validate). The script now records the request object it sends; this run's transcript is kept as captured;
  - the observer log was not in the reviewed bundle. It is now committed (above). **Verified at `9a96e19` (28 October), no blocking finding:** the log's sha256 matches; 8 captured tool calls with exactly one `accept_proposal`; the seven earlier request bodies match the transcript and the eighth is the read-back with `adcp_version: "3.2"`; 26 follow-up checks and 4 observer assertions, typecheck and policy check pass. The owner-sandbox record is complete for its pre-Phase-5 scope; no further booking or rerun is needed.
- **Previous evidence: `mb_ccaa04c9ba47`** (rerun on `bb8686f`, after the seller's fix was deployed; its transcript is in git history at `98d2567`). Every check passed, with no findings: 36 USD budget equal to the commitment; 2,000 impressions, exactly floor(36 × 1000 / 18); the exact 2–15 November flight; the CPM unchanged; an honest digest; every request and response schema-valid; the seller's read-back schema-valid and carrying the accepted digest; and the view extension's budget, impressions, rounding and `non_guaranteed` delivery type, each checked separately. An independent review validated the transcript: requests, responses, four digests and all extension checks.
- **Seller finding, now fixed and deployed.** The first run (`mb_6df15c9e1c00`) found that the sandbox's `get_media_buys` lacked the required `available_actions`. Until the fix, exact replay could still recover a lost acceptance within the replay window, but the later read-back fallback was blocked. The seller deployed the fix (sales-agent PR #158). A read-only lookup of both bookings now passes the 3.2.7 response schema. The first run's transcript remains in git history at `62d5a19`.
- **Second-pass review of 86284ec (27 October), fixed:**
  - **P1, formats.** With the opt-in, a purchase that names its own `format_option_refs` was not compared with the client's formats. Product-derived formats now apply only when the purchase names none; named refs must match exactly. Regression: 728x90 returned for a 300x250 request is refused before finalize, with no booking.
  - **P2, read-back.** Recovery's read-back called `get_media_buys({})`, which defaults to active buys only. It now asks for every status and follows the cursor. Regression: a pending-creatives buy on a later page is found past the replay window.
  - **P2, request validation.** The pairing script sent `get_products` without the required `buying_mode`. It now sends `buying_mode: "brief"`, and the strict client validates every request against the 3.2.7 schema before sending; the bridge records a refused request as rejected before dispatch.
  - **Script gate.** The view extension's budget, impressions, rounding and delivery type are now separate checks inside the failure gate; the rerun above passed all four.
- **Verification of 62d5a19 (27 October).** The reviewer confirmed the fixes above and ran all 223 tests independently. Two follow-ups were then fixed in `bb8686f`, and a further review closed both (all 227 tests passed independently, no new code findings):
  - **P2, incomplete pagination.** A read-back that stopped at the 20-page bound, or met `has_more` without a cursor or a repeated cursor, could still confirm a single match. Such a listing is now incomplete and goes to manual review; uniqueness is judged only after a complete scan. Regressions cover all three cases.
  - **P3, dispatch flag.** A first send refused by the strict client recorded `dispatched: true`. It now records `false`. A gateway regression covers request and accept: rejected before dispatch, nothing sent, no pending work, the refusal replays.
- **Evidence level:** owner sandbox, independently implemented from the bridge, not a third-party partner, so this does not meet the Phase 5 partner gate. Transcript: `docs/transcripts/sandbox-live.json`. Earlier runs that day also booked `mb_5291e128f4c8` and `mb_6df15c9e1c00`, and the product-discovery probes left sandbox drafts.

| ID | Finding | Result | Regression tests (`tests/wire/r3.test.ts` unless noted) |
|---|---|---|---|
| R3-01 | Execution bypassed the preview's rejection | **Fixed.** The same source-policy gate guards every effectful command; projected terms are binding intent (D-46). | legal, selection and withdrawn artifacts refused with zero seller calls; a different seller CPM is never finalized; baseline still runs |
| R3-02 | A same-key retry overwrote a success with a cached 409 | **Fixed.** Immutable replies; contenders only observe (D-47). | both arrival orders, MemoryStore and PgStore |
| R3-03 | Concurrent recovery reopened settled work | **Fixed.** Owned sends, no regression, contention-tolerant recovery (D-48). | simultaneous recoveries; recovery against the original request; both stores |
| R3-04 | Qualification booked after an early failed check | **Fixed.** Every prerequisite gates every mutation (D-49). | `tests/wire/qualify.test.ts` R3-04: replay flag, read-only failure, executed major-4 request |
| R3-05 | IAB intake refused an opening impression quantity | **Fixed.** Allowed at intake for the facade only; in-flight quote steps answer 503 (D-50). | opening draft with impressions quoted; Bridge API still refuses it |

**Load flake: cause found and fixed (D-59, 28 October), independently verified (fix at `04fcf3c`, runtime enforcement KA-01 at `0c1b48c`); history below.** Under heavy machine load, some full runs failed crash-recovery and inspector tests: one recovery took 137 s and ended `OUTCOME_UNKNOWN`, and one setup hit a transport `fetch failed`. Each affected file passed alone; the reviewer's serial inspector run also passed. Mitigation (D-53): `npm test` now runs the PGlite suites one at a time after the parallel pass, and an unknown outcome records `elapsed_ms` and `timeout_ms`. The timeout and the explicit timeout tests are unchanged. **This did not remove the flake.** The first two-pass run (27 October) still hit a bare `fetch failed` twice: in Direction A, a light suite, and in the inspector's setup. Neither was a timeout. A keep-alive race (server idle close against client reuse) was tested directly and not reproduced (0 of 60 boundary-timed calls failed). The MCP client now keeps the transport's underlying cause in its error, so the next recurrence names the socket error. **Recurrence, 28 October:** the first full run on the round-3 tree failed twice in the parallel pass, in `c-closure` (an opening `request_proposals`) and in Direction A (`refine_proposals`), both with `fetch failed (cause: ECONNRESET read ECONNRESET)` after about 2.6 s, well inside the 10 s timeout. The peer reset an open connection; this is not a timeout. Why the local MCP server reset under load was then unknown.

**Root cause (D-59).** It was traced under load with a preload that logs both ends of every socket by port. Six rounds of three concurrent light passes gave 5 resets in round 6. Four of the five share one pattern; the fifth was not paired cleanly by the analysis script:
- the reset socket's previous exchange was the MCP client's SSE `GET`, answered `405` by our server ("POST /mcp only");
- the socket had been idle 6.2 to 7.8 s on the server's clock;
- the server's keep-alive timeout fired 4 to 94 ms after the client wrote a new `POST` on it.

The mechanism is a clock skew between the two ends of one connection:
- Node advertises `Keep-Alive: timeout=5` and closes an idle socket 5 s + 1 s (`keepAliveTimeoutBuffer`) after it **writes** the last response.
- undici, the client behind `fetch`, stops reusing a socket about 3 s after it **reads** that response.
- In these tests client and server share one event loop. The SDK fires the SSE `GET` without awaiting it, just as the first heavy call starts. A stall of more than about 3 s between the 405's write and its read moves the client's window past the server's timeout, and the next request lands on a socket the server is closing.

A deterministic test reproduces the exact production error by stalling 4 s after the 405 is written and calling 6 s after it: 4 of 4 runs reset with Node's default 1 s buffer.

**Fix:** every HTTP server the bridge starts (the MCP server, Bridge API, IAB facade and inspector) uses `keepAliveTimeoutBuffer: 30_000`. It still advertises 5 s, but now tolerates about 32 s of skew instead of about 3 s. The same schedule then passes with 0 resets, including an 8 s stall. Under the same load, the fixed tree ran six rounds of three concurrent light passes (18 passes of 222 tests) with no transport error, and the server's keep-alive timeout never fired on any socket (5 resets before the fix). The one failure in those runs was the decimal timing bound below, in round 1, which began before that bound was changed. `tests/wire/keepalive.test.ts` pins the schedule. Correction (verification of `04fcf3c`): reverting the buffer makes that test fail its configuration assertion first. The transport failure itself appears only with that assertion bypassed, as in the negative-control run and the reviewer's probe.

**Not explained by this fix:**
- **Why only Windows:** the reviewer's verification of `04fcf3c` reproduced the mechanism on Linux (Node 24.22.1, undici 7.30.1). With the default 1 s buffer and a 4 s read stall, the exact `ECONNRESET` occurred 2 of 2 times; with the 30 s buffer, the same socket succeeded 2 of 2. Windows is not required. The suites hit it here because our Windows load produced long enough stalls at that moment. A longer stall can avoid it, by letting the client see the close and reconnect.
- **KA-01, P2 (fixed, D-60):** the option exists only in Node 22.19+ and 24.6+, and older runtimes ignore it silently while `engines` still said `>=22.18`. Now every server is created through `createHttpServer`, which refuses to start if the buffer did not take effect. `engines` and the README say `^22.19.0 || >=24.6.0`. There is no fallback, because a longer `keepAliveTimeout` also lengthens the advertised hint. **Independently verified closed at `0c1b48c`:**
  - On an actual Node 22.18.0, the shared helper and all four startup paths refuse with the required-version message before any listener opens. The parent `04fcf3c` started an unprotected MCP listener on the same binary.
  - npm 11.9 reports `EBADENGINE` for the declared range, as a warning by default; the runtime guard is the enforcement.
  - The supported Node 24.22.1 controls pass with the 30 s buffer and the 5 s advertised hint.
  - No other server-creation path exists.
  - Scope: unsupported runtimes refuse before an HTTP listener is exposed. This is not a promise that a CLI does no setup or outbound work before reaching its server factory.
- **Remaining margin:** the 30 s buffer is a finite timing margin, not a guarantee. Idle sockets from remote peers are now held about 35 s instead of 6 s; all four servers currently bind to loopback.
- **The earlier 137 s recovery:** that was a different symptom, slow PGlite under load.

**Also found under load:** a wall-clock bound of 100 ms in the decimal test was exceeded once. It is now 1 s, still far below an unbounded expansion of `1e1000000000`.

## Full review of c4ad0e6 (27 October 2026)

The first whole-codebase review (not a targeted re-check) found 14 findings (two P1, ten P2, two P3), two fixture gaps and one numeric robustness observation, each fixed with a regression test that fails on the reviewed behaviour. An independent closure review of `03890c8` (28 October) closed 11 of the 14, F-01, F-02 and the numeric bound at their original scope; R8-02, R8-04 and R8-11 were partial (next section). The closure map is `docs/R8_CLOSURE_HANDOFF.md`. The reviewer's probes were references only: many assert the reviewed bug. Evidence is fixture and local; no live run was repeated, and the owner-sandbox transcript is not claimed to exercise these fixes.

| ID | Finding | Fix | Regression tests |
|---|---|---|---|
| R8-01 (P1) | An async acceptance could settle `CONFIRMED` from a completed poll without its result, a result that failed its schema, or an answer for another task | The poll asks for `include_result` in the account scope; the client validates the result against the originating tool's schema; task id and type must match; a confirmation without evidence is never a success | `tests/wire/r8-core.test.ts` |
| R8-02 (P1) | A snapshot for another advertiser, with an honest digest, passed revise, finalize and accept | The authenticated brand is recorded as intent (`intent.brand`) and checked on every snapshot, including the opening draft and recovered results | `r8-core` |
| R8-03 | The schemas' cross-field verifier constraints were not enforced | Acceptance binding (outer and nested media buy id, purchase-binding bijection), read-back binding (compact id and digest), and pricing-option identity in the profile invariants | `r8-core` |
| R8-04 | Failed, rejected and canceled tasks never settled | Failed and rejected settle as rejected; canceled and refused lookups go to manual review; only a lost or transient lookup keeps polling | `r8-core` |
| R8-05 | The strict client ignored MCP `isError` | A contradictory envelope is invalid; the marker is kept in the transcript | `r8-core` |
| R8-06 | MemoryStore could restore a pending proposal after a confirmed recovery | `settle` checks and writes in one synchronous section; a terminal operation is never overwritten | `r8-core`, both stores |
| R8-07 | Direction A turned a cancellation of an accepted proposal into a new purchase | Amending or cancelling an accepted source is refused before a draft is minted (U-16) | `tests/wire/r8-direction-a.test.ts` |
| R8-08 | A draft could be finalized twice with fresh keys | `INVALID_STATE` while the committed successor's hold is unexpired; exact replay unchanged; also in the fixture | `r8-direction-a` |
| R8-09 | Unsupported refinement fields were dropped and reported as revised | `product_changes`, `alternatives`, `criteria` and frequency-cap removal are refused; an uninterpreted ask with typed constraints is `partial` | `r8-direction-a` |
| R8-10 | IAB quote and booking accepted any buyer identity | A revealed buyer identity is refused before any effect (no verifiable mapping exists) | `tests/wire/r8-iab.test.ts` |
| R8-11 | IAB booking ownership and deal materialization were not exclusive | A conditional `mergeExtIfAbsent` store operation: one owner, one persisted deal returned everywhere | `r8-iab`, both stores |
| R8-12 | Qualification kept mutating after an invalid lifecycle response | Each next call is gated on the previous response; the run stops and keeps the evidence | `tests/wire/r8-qualify.test.ts` |
| R8-13 (P3) | Operator resolution and its replay replies were separate writes | One transaction; a resolved operation always replays `409 bridge.resolved_by_operator` to buyer keys | `r8-core`, both stores (PgStore across a restart) |
| R8-14 (P3) | Invalid IAB pagination produced invalid 200s | Finite integer bounds; typed 400 | `r8-iab` |
| F-01, F-02 | Fixture ownership on accept/decline; declined-source check outside replay | Enforced; moved inside the replay boundary | `r8-direction-a` |
| Numeric | Huge decimal exponents expanded into BigInt before bounding | Coefficient, exponent and scale bounded before allocation; typed refusal | `tests/core/r8-decimal.test.ts` |

D-52 stays opt-in per connector (the reviewer's recommendation). Before a second seller shape, the budget-and-impressions acceptance should be split from the absent-format fallback and the effective connector configuration recorded with each negotiation. (Since done: D-61, below.) Setup and `tools/list` failures now carry the transport cause too, for the load flake, whose cause is still unknown.

## D-63 independently verified closed (28 October 2026)

D61-01, D62-01 and D62-02 are independently verified closed at `657ca38`, within the reviewed scope; the D-61 scope correction is accurate, and the R8 and KA closures stay closed. Independent totals (Linux, Node 24.22.1): source hashes 127 of 127, typecheck and policy check pass, and 343 of 343 tests on the first and only full run (223 parallel, 120 serial), with no skips. Corrected closure probes: 11 for D-61 (8 MemoryStore, 3 PgStore restart) and 12 for D-62 (6 per store, with PgStore restarts). With the three `1657466` gateway files overlaid, the 4 new tests fail and the 12 earlier ones pass. The two original defect scripts now stop at their old-bug assertions, so the original bundle is not claimed as 31 of 31. No live run.
- **Replay binding:** the `booked` quote id is bound on replay, because the principal-scoped fingerprint covers the whole body including `quote_id`; a changed `quote_id` or notes under the same key is a `409` before the response gate.
- **Live catalog and replay TTL:** acceptable for the bounded owner-sandbox rerun if its context is fixed for the whole run and its sampled inputs and exact SHA are retained. Before durable negotiations across reconfiguration are claimed, pin the mapping evidence and the replay deadline in force at first dispatch.
- **Remaining operating limit:** the booked-but-invalid warning is rebuilt from the proposal and its accept operation. If either read fails transiently, the first reply is the generic `500` ("could not be checked against its schema"), without the IDs or the warning, and no flag is written; after recovery the same key and `GET` return the booking-aware `500`. The reviewer reproduced this on both stores (4 probes). Ownership still holds, a fresh key gets `409`, and there is one buy. D-63 fixed the flag-write failure only; it does not make every storage failure keep the warning or byte-identical replies. Possible hardening, not done: a quote-aware no-rebook fallback when the record cannot be read.

## Verification of D-61 and D-62 (28 October 2026)

The reviewer verified `738cb08` (D-61) and `1657466` (D-62): typecheck, policy check and 339 of 339 tests, 31 independent scenarios, no live endpoint. No duplicate booking occurred, and ownership held across a PgStore restart. The contract choices stand: a non-empty `agent_url` is refused, and a deal that fails its schema after acceptance is a typed `500 internal`. The pinned IAB buyer does not reconcile that 500 by itself; an operator does. Three P2 findings, fixed in D-63 and independently verified closed (above):
- **D61-01.** A negotiation created without a `connector_revision` recorded no revision key, so its reports and views took a later live revision. The unset revision is now recorded as `null`, and a recorded set without the key (as `738cb08` wrote it) is read as `null`.
- **D62-01.** If the operator-flag write failed after acceptance, the reply lost the media buy, the deal and the "do not book again" warning, and a retry answered differently. The reply no longer depends on that write; a failed write is retried by the next replay or `GET`, which give the same answer.
- **D62-02.** The gate read the deal and media buy IDs from the rejected body, so it could flag another quote or leave the booked one unflagged. They now come from the quote the request or record names, and the media buy from that quote's confirmed `accept_proposal`.
- **Scope correction.** "A live reconfiguration changes new negotiations only" was too broad. The recorded terms are the two permissions and the revision. The connector's product catalog (the formats `by_product` relies on) and the seller's replay TTL are still read live, so a reconfiguration can change an existing negotiation's accepted view or its recovery route (exact replay or read-back).
- **Tests:** 2 more in `tests/wire/d61-connector.test.ts` (10) and 2 more in `tests/wire/d62-iab.test.ts` (6). All 4 new cases fail on `1657466`; the 12 earlier cases pass on both.

## D-62: IAB facade, agent_url and outgoing validation (28 October 2026)

This is new work after the R8 closure, separate from D-61. Status: **verified at `1657466`; its two P2 follow-ups are fixed and verified closed at `657ca38` (D-63).**

- **`agent_url` is refused, not ignored.** The IAB contract offers it for registry trust verification of the buyer agent, which the facade does not perform.
  - A quote naming one gets a typed `400 unsupported_capability` at `$.agent_url`, before any seller call.
  - Null, empty or absent keeps the flow. The unchanged buyer client sends it only when its caller sets it.
- **Every reply is checked before it is sent,** against its iab-agentic-primitives schema: QuoteResponse, DealBookingResponse, ProductListResponse, or ErrorEnvelope for every error. An invalid body never leaves the facade.
  - A quote, product list or error that fails becomes a typed `500 internal`. For quotes and product lists it also says nothing was booked.
- **A deal that fails its schema after the seller accepted is still a booking.**
  - The quote's owner and deal stay recorded, so another key gets `409 contention` and there is never a second buy.
  - The reply is a typed `500 internal` that names the media buy and deal and says not to book again.
  - The quote is flagged (`ext.iab.response_invalid`) for an operator.
  - The answer depends only on the quote's record (D-63: not on the rejected body or the flag write), so same-key retries and `GET` agree, including after a PgStore restart. Once the schema accepts the deal again, every route returns the recorded deal itself.
- **Tests:** `tests/wire/d62-iab.test.ts`, 4 cases, both stores for the booking case.
  - On the previous facade, all 4 fail. The 29 existing IAB tests pass through the new gate unchanged, so the facade's current replies were already schema-valid.

## D-61: split connector permissions, recorded per negotiation (28 October 2026)

This is new work after the R8 closure, not a review finding. Status: **verified at `738cb08`; its P2 follow-up and scope correction are verified closed at `657ca38` (D-63).**

- **Two permissions, not one.**
  - `seller_terms: "budget_and_impressions"` now only admits the seller's per-purchase `budget` and `impressions`, verified as before.
  - A separate `purchase_formats: "by_product"` lets a purchase that names no `format_option_refs` be covered by the connector's verified product formats.
  - The default is `explicit`. A purchase that names refs must still match.
  - The owner-sandbox shape needs both, and `scripts/sandbox-pair.ts` now sets both.
- **Recorded per negotiation.**
  - At creation, each proposal records its connector terms: `connector_revision`, `seller_terms` and `purchase_formats`, with the defaults stated. The IAB facade's quotes record them too.
  - Every later step is evaluated under the recorded terms, not the live configuration: revise, finalize, accept, recovery, read-back, views and replay.
  - A reconfigured connector's permissions and revision apply to new negotiations only. Its product catalog and the seller's replay TTL are still read live (scope correction above).
  - Records written before D-61 have no recorded terms and fall back to the live configuration.
- **Tests:** `tests/wire/d61-connector.test.ts`, 8 cases.
  - Each permission alone, both together, and the default.
  - A live reconfiguration in the middle of a negotiation.
  - Recovery and replay of a lost acceptance after reconfiguration.
  - A PgStore restart into a reconfigured connector.
- **Before/after:** on the previous gateway, 5 of the 8 fail (the coupling, the missing option, and the three pinning cases); the 3 controls and all 8 existing D-52 tests pass on both.

## R8 closure: independently verified (28 October 2026)

Every item from the full review of `c4ad0e6` is now independently verified closed at its reported scope: R8-01 to R8-14, F-01, F-02, the decimal bound, C-01 to C-04, DF-01, DF-02, the Round 3 follow-ups and Q-01. The last fix, Q-01, was verified at `eeaecac`: typecheck, policy check and 325 of 325 tests on the first run (221 parallel, 104 serial), no skips, 25 independent probe cases, and the before/after confirmed on `fc836fa`. The replay comparator excludes the response-time `replayed`, `message` and `timestamp` fields, and schema-valid `message` changes qualify. A root `timestamp` on a `request_proposals` reply is still rejected by the pinned schema first, so it is not claimed to pass end to end. Closure covers the reported defects with valid controls. It is not proof that the code has no other bugs, and it is not an interoperability claim. Remaining limits:
- the conservative full-detail error comparison, and the outer-`submitted` poll escalation;
- D-52 opt-in (split and recorded per negotiation since D-61), and the four design choices; IAB `agent_url` is refused and replies are schema-checked since D-62;
- the load flake (`ECONNRESET` under load), since traced, reproduced and fixed (D-59), with runtime enforcement (D-60), both independently verified; the 30 s buffer remains a finite margin;
- the owner sandbox: rerun on `98d2567` with a fixed context (`mb_f003d3d5c380`, all checks passed), independently reviewed with no blocking finding;
- the IAB booked-but-invalid warning needs readable proposal and operation state (D-63 operating limit);
- Phase 5 third-party qualification, still open.

The full per-round history is in `docs/R8_CLOSURE_HANDOFF.md`.

## Verification of fc836fa (28 October 2026)

The independent verification of `fc836fa` passed typecheck, policy check and 317 of 317 tests (no skips) on its first run, and closed every Round 3 follow-up, including C-02 / R8-04. It found one P2 compatibility issue (Q-01): qualification rejected a replay whose only change was the protocol-generated `message`, which the pinned contract permits. That is a false rejection, not an unsafe booking. The replay check now ignores only the envelope fields produced at response time (`replayed`, `message`, `timestamp`) and still requires the cached task payload, status, task id, context and errors to match (D-58). **Verified closed at `eeaecac`** (section above). The regressions and exact before/after results are in Round 4 of `docs/R8_CLOSURE_HANDOFF.md`.

## Verification of 933b0fd (28 October 2026)

The independent verification of `933b0fd` reran typecheck, policy check and all 303 tests (no skips). It closed C-01 / R8-02, C-03 / R8-11, C-04, DF-01 and the original DF-02 case. C-02 / R8-04 stayed partial: a completed poll whose result was still `submitted` cleared a finalize fence while the seller held inventory, and a payload-only canonical failure (`errors[]` without `adcp_error`) was misread as a success conflict. It also found two separate follow-ups: MemoryStore's initial insert could replace a booked record (PgStore refused it), and the qualifier passed a contradictory task summary and a changed replay. All are fixed (D-57) and **verified closed at `fc836fa`**, including R8-04. One shared terminal classifier now serves the gateway and the qualifier. MemoryStore refuses a duplicate insert. The qualifier compares a replay with the original body. The fixture reads one clock per refine batch. The closure map, with exact before/after results on the `933b0fd` source, is Round 3 of `docs/R8_CLOSURE_HANDOFF.md`. The verification also corrected the earlier claim that every new test splits cleanly on `03890c8`: 17 of 22 fail there, not all bug cases.

## Closure review of 03890c8 (28 October 2026)

The independent closure review reran typecheck, policy check and all 279 tests (no skips) and replayed the original failure cases. It confirmed R8-01, R8-03, R8-05 to R8-10 and R8-12 to R8-14, F-01, F-02 and the decimal bound at their original scope, and accepted the four design choices in the handoff. It reproduced three residuals, one qualification follow-up and two fixture-only follow-ups. All six are fixed below. **Verified at `933b0fd`**: C-01 / R8-02, C-03 / R8-11, C-04, DF-01 and DF-02; C-02 / R8-04 closed at `fc836fa`. The reviewer's residual probes assert the bad behaviour and were turned into corrected-behaviour regressions, each of which fails on `03890c8`. Evidence is fixture and local only.

| ID | Residual | Fix | Regression tests |
|---|---|---|---|
| C-01 / R8-02 (P1) | The brand check compared the domain, `brand_id` only when expected, and never `countries`, so an added `brand_id` or another country set was confirmed | The full BrandKey is the identity: `brand_id` and `countries` presence matter, countries compare as a set; recorded in canonical form in the intent | `tests/wire/c-closure.test.ts` |
| C-02 / R8-04 (P2) | A `failed` or `rejected` poll cleared the fence even with a successful canonical result, or an error summary that disagreed with the canonical error | A terminal status settles only when the result and the error summary agree with it; any conflict is manual review with the fence kept | `c-closure` |
| C-03 / R8-11 (P2) | A delayed quote write replaced the whole `ext` record and erased a committed booking claim, so two keys got 200 for one deal | The quote is a conditional merge returning the persisted winner; every lifecycle write (`replaceProposal`, `recordIntent`, `settle`) keeps the stored `ext` on both stores; success requires the current booking owner | `tests/wire/r8-iab.test.ts`, both stores, with PgStore restart |
| C-04 (P2) | Qualification passed schema-valid contradictions (media buy id, purchase binding, poll task id, draft brand, finalize source) | Shared acceptance verifier, full-BrandKey checks on every snapshot, refinement lineage, poll correlation, and the account on polls | `c-closure` |
| DF-01 (fixture) | A same-brand foreign account could revise and hold another account's draft | The issuing account owns every refinement | `c-closure` |
| DF-02 (fixture) | A live-first, expired-second finalize batch left one hold behind an error | A finalize batch is checked whole before any effect; all holds or none | `c-closure` |

## Final-sweep review closure (580d250 → local fixes, 27 October 2026)

| ID | Finding | Result | Regression tests |
|---|---|---|---|
| R2-01 | Altered terms reached acceptance | **Fixed.** Digest recomputed for every snapshot; identity and profile checked; a bad finalize or accept snapshot goes to manual review (D-40). Strict schema-checking client. | `tests/core/r2.test.ts` R2-01; `tests/wire/r2.test.ts` R2-01 (tampered finalize, tampered acceptance, valid path, schema-invalid response) |
| R2-02 | Skipping revise booked the wrong terms | **Fixed.** Intent recorded at create and enforced before finalize and accept (D-41). | `tests/wire/r2.test.ts` R2-02 (request→finalize→accept refused with zero seller calls; matching opening offer allowed; unsupported binding term refused) |
| R2-03 | Concurrent commands created an untracked hold | **Fixed.** Atomic claim of an empty pending slot; ownership-guarded settlement (D-42). | `tests/wire/r2.test.ts` R2-03 on MemoryStore and PgStore (deterministic barrier: revise vs finalize, accept vs decline); facade concurrency in `tests/wire/iab-facade.test.ts` |
| R2-04 | Crash left a command permanently in flight | **Fixed.** Intent and idempotency link in one transaction, as are settlement and reply. Unlinked claims re-run safely (D-42). | `tests/wire/r2.test.ts` R2-04 (crash before intent, after settlement, recovered create replays 201) plus the existing durability crashes |
| R2-05 | IAB facade promised guaranteed impressions it did not secure | **Fixed.** PG needs a seller-contracted `purchases[0].impressions`, verified at quote, finalize and accept; otherwise a typed refusal (D-43). | `tests/wire/iab-facade.test.ts` R2-05; unchanged buyer client test |
| R2-06 | Quote creation could not resume after a crash | **Fixed.** Resumable quote with a deterministic id and per-step keys (D-43). | `tests/wire/iab-facade.test.ts` R2-06 (crash after the request and after the revise; concurrent identical quotes) |
| R2-07 | Reverse mapping dropped binding terms and mixed currencies | **Fixed.** Allowlist plus money and currency invariants (D-44). | `tests/core/r2.test.ts` R2-07 |
| R2-08 | Qualification continued to booking after a failed check | **Fixed.** It stops at the first failed prerequisite; `submitted` acceptance is pending until `get_task_status` completes. | `tests/wire/qualify.test.ts` R2-08 |
| R2-09 | Format equality depended on key order | **Fixed.** JCS comparison (D-44). | `tests/core/r2.test.ts` R2-09 |
| R2-10 | Inexact money raised an exception | **Fixed.** D-05 blocker, `bridge.money_inexact` (D-44). | `tests/core/r2.test.ts` R2-10 |
| R2-11 | Direction A checked decline before replay | **Fixed.** Exact replay first; a new key still fails. | `tests/wire/r2.test.ts` R2-11 |
| R2-12 | Oracle setup not reproducible | **Fixed.** Committed lockfile, `npm ci`, import verification and a marker file; tests fail on an unverified setup (D-45). The reviewer's missing `zod/v3/index.js` was not reproduced here: the pinned `zod@4.6.5` ships it. | Clean reinstall verified; oracle suites 7/7 |
| R2-13 | Status documents contradicted the code | **Fixed.** STABILITY rule 1 (definition pins are mandatory in 3.3, not a flag), README persistence per direction, this file and PLAN. | n/a |

**Since resolved:** an intermittent local `fetch failed` on loopback HTTP during the parallel full run, seen in 2 of about 12 full runs on 26 and 27 October. It was traced to a keep-alive clock skew and fixed (D-59, D-60, independently verified; see the load-flake entry above).

**Phase 5 (partner qualification) is blocked on the owner.** It needs partners and outreach. The qualification kit is ready and has been run against local fixtures only.

The local test suites used no Docker, live endpoint or real spend. The owner-sandbox pairing runs used the live sandbox endpoint, with sandbox-only bookings and no real spend. See [PLAN.md](PLAN.md).

## Phase 5 status: blocked on the owner

The gate is one partner seller and one partner buyer in a bounded sandbox, with jointly reviewed transcripts. This build does no outreach, so the gate cannot be met here. Ready for that conversation:
- `scripts/qualify.ts`: read-only by default. Sandbox mode needs an explicit agreement flag, and accept needs its own flag. The token comes from the environment only, and transcripts carry no headers.
- [docs/PARTNER_QUALIFICATION.md](docs/PARTNER_QUALIFICATION.md): what we ask a partner for, the checks with the rules behind them, and the outputs.
- **First live run (read-only, owner-approved):** the owner's own sales agent at `sell.nofluffadvisory.com`. It passes discovery, version and replay-window checks. It fails the lifecycle checks because it serves AdCP 3.1 media-buy tools and no 3.2 proposal tools (3.2 is behind its `SERVE_ADCP_3_2` flag). It is not a Direction B counterparty yet. Evidence: production, read-only discovery.

## Phase 4 exit review (optional Direction C)

Gate (PROPOSAL §12): *independent SDK contract tests; no false production claims.*

| Requirement (build prompt §8) | Evidence | Status |
|---|---|---|
| Types validated from `iab-agentic-primitives` | Facade requests and responses validated against the v0.5.1 JSON Schemas (2020-12, with formats) | Met |
| Inspect the buyer client's behaviour, not just OpenAPI | Read `DealsClient`, its mappers and models, and the orchestrator's retry and re-quote paths (G-3, D-37) | Met |
| Test against the actual upstream client | The unchanged `DealsClient` (buyer-agent 47ac319c) quotes, books, reads back and receives typed refusals through the facade (D-39) | Met; the seller behind the facade is our fixture, with a contracted impression volume (D-43) |
| Block paths that lose precision, constraints, authority or idempotency | PG only with a seller-contracted volume on a guaranteed product (R2-05); digital and USD only; required impressions and flight, no defaults; unsupported fields refused one by one; sub-micro CPMs and inexact budgets refused; hold placed at booking; `terms_digest` and the contracted volume bound to the quote | Met |
| One effect under retries and crashes | Body-key idempotency; per-step AdCP keys; a booking that crashed after the seller accepted resumes on the buyer's retry with one media buy | Met (fixture) |
| `DEMO-*` / `PROPOSED` is not booking | The facade returns `booked` only after AdCP `accept_proposal` succeeds and passes its post-condition; no OpenRTB deal id is invented | Met |

**Gaps that block other paths, by design (D-37):**
- **PD and PA deals.** No AdCP 3.2 counterpart.
- **Negotiation.** The buyer's negotiated path requires the seller to quote exactly `target_cpm`, and an AdCP fixed-price seller does not.
- **Makegoods, cancellation and change requests.**
- **Audience plans.**
- **Non-USD buying.**
- **Programmatic activation.** An AdCP media buy is seller-delivered and has no OpenRTB deal id.

The seller-agent itself was read but not run. No claim is made about it.


## Phase 3 exit review

Gate (PROPOSAL §12): *transaction and fault gates pass.*

| Requirement (build prompt) | Evidence | Status |
|---|---|---|
| Durable store; native PostgreSQL or PGlite; no Docker (§7) | `PgStore` on PGlite 0.5.8 (PostgreSQL 18.3, WASM) in a local data directory: tenant-scoped tables, compare-and-swap revisions, artifacts re-verified from stored bytes; persistence across reopen tested (D-31) | Met |
| Intent and outbox recorded before dispatch; settled after (§7) | One transaction for intent, outbox row and pending marker; row marked `sent` before the call; one transaction to settle (D-32) | Met |
| Crash before dispatch, after dispatch, and after the remote effect before local acknowledgement (§7) | Each crash kills the request, reopens the same PGlite directory and runs `recover()`: exactly one simulated media buy each time; the client's retry with its key replays the settled 200 with no new seller call | Met (fixture) |
| Timeout is an unknown outcome, never a rejection (§6.10) | A late answer becomes `OUTCOME_UNKNOWN`; exact replay settles it; one booking | Met (fixture) |
| Full reconciliation (D-15) | `get_task_status` polling for `submitted`; exact replay; `IDEMPOTENCY_IN_FLIGHT` and transient answers stay unknown; `get_media_buys` on `IDEMPOTENCY_EXPIRED` or past the declared window; `MANUAL_REVIEW_REQUIRED` with an operator resolve route (D-33) | Met (fixture) |
| 3.2.7 idempotency rules re-read (G-1) | Two gaps found and fixed: fail closed without `replay_ttl_seconds` (D-34); no resend past the window | Met |
| Roles: buyer, seller, operator (§9) | Route guards; rules 42 and 45 (`reject_input`) at ingress; rule 49.a on hold capability; deferred rules: none (D-35) | Met |
| Upstream training agent as an independent oracle (§8.2) | `tests/oracle`: the SDK computes the same `terms_digest`; validates our refine requests (and rejects a broken one); verifies our fixture's revise and finalize responses; the upstream policy revises and finalizes our requests with our post-conditions passing (D-36) | Met at `upstream_local`, policy level |
| Inspector shows durability | New scenario "Crash and recovery" (ten in total), checked in a browser | Met |

**Finding from the oracle.** The upstream policy keeps a proposal's earlier start date when the request bounds the flight with `start_no_later_than`. The SDK verifies that response as valid 3.2.7, and our exact-flight post-condition refuses it. AdCP 3.2 flight constraints are bounds, so an exact OpenProposal flight is enforced on the successor, not on the wire (consistent with the Phase 2 "seller widens the flight" scenario).

**Not met, or limited, by design:**
- **The full upstream training agent server was not run.** Only its proposal policy module ran, with the SDK it pins. Direction B over the wire still meets only our own fixture seller, so no wire-level interoperability claim is made.
- **Direction A state is in memory.** `OpBackedSeller` holds its fixture state per process. The durable path covers the Bridge API (Direction B), where the bridge is the client that must not double-book.
- **No native PostgreSQL implementation.** The `Store` interface allows one, but PGlite is the only durable store built.
- **Operator resolution records a decision only.** Without a seller snapshot the proposal does not advance.

## Tests and evidence

| Check | Result | Evidence level |
|---|---|---|
| `tsc --noEmit` (strict) | clean | n/a |
| `node --test` | 213 pass, 0 fail, 0 skipped, 0 cancelled (sources fetched, both oracles set up and verified); the last 3 full runs clean, one earlier run hit the load flake since fixed in D-59 | fixture, upstream example, upstream_local |
| Re-check regressions (`tests/wire/r3.test.ts`, R3-04 in `tests/wire/qualify.test.ts`) | 15 + 3 pass | fixture |
| Final-sweep regressions (`tests/core/r2.test.ts`, `tests/wire/r2.test.ts`) | 9 + 15 pass | fixture |
| Crash and timeout fault tests (`tests/wire/durability.test.ts`) | 12 pass | fixture |
| Upstream oracle (`tests/oracle/training-agent.test.ts`) | 6 pass | upstream_local |
| IAB facade (`tests/wire/iab-facade.test.ts`) | 12 pass | fixture |
| Unchanged IAB buyer client (`tests/oracle/iab-buyer.test.ts`) | 1 pass | upstream client, fixture seller |
| Qualification runner (`tests/wire/qualify.test.ts`) | 14 pass | fixture |
| Inspector scenarios | 10 run live, every observed check passes | fixture |
| Source locks | both verify; supplement lock now 25 hash-pinned files | n/a |

Nothing here is partner-sandbox or production evidence. No interoperability claim is made.

## How to run

`npm run check`, `npm run demo` (writes `docs/transcripts/`), `npm run inspector` (http://127.0.0.1:4317), and optionally `node scripts/oracle-setup.ts` and `python -I scripts/oracle_py_setup.py` for the oracle tests. See the README's Testing section.

## Carried forward

- **Phase 5 (blocked on the owner):** one partner seller and one partner buyer in a bounded sandbox. This needs outreach, which this build does not do; the kit is ready.
- **Optional, not built:** an IAB seller REST connector (AdCP buyer to seller-agent). The seller-agent books no inventory (`DEMO-*` deals, status `proposed`), so it cannot back an AdCP hold or acceptance.
- **Before any release:** `THIRD_PARTY_NOTICES.md` is in place (runtime packages including PGlite, upstream sources, and the OpenProposal-derived field catalog). Refresh it whenever `package-lock.json` changes; the oracle packages are listed as optional and are not shipped. The STABILITY.md rule 6 rebaseline is still due.
- **Still spot-checked only:** most of `error-handling.mdx` (G-1 remainder); transitive `$ref` resolution (G-5).
