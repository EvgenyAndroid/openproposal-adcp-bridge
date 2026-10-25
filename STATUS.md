# Status

Updated 25 October 2026. **Phase 3 (reliable transactions) meets its exit gate**: the transaction and fault gates pass on a durable store, with no Docker and no external spend. Results are fixture evidence, plus `upstream_local` evidence from the AdCP 3.2.7 training-agent policy and SDK run locally as an oracle. Phase 4 (IAB SDK compatibility) is optional and next. Phase 5 needs partners and outreach, so it waits for the owner. See [PLAN.md](PLAN.md).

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
| `node --test` | 147 pass, 0 fail, 0 skipped (sources fetched, oracle set up) | fixture, upstream example, upstream_local |
| Crash and timeout fault tests (`tests/wire/durability.test.ts`) | 12 pass | fixture |
| Upstream oracle (`tests/oracle`) | 6 pass | upstream_local |
| Inspector scenarios | 10 run live, every observed check passes | fixture |
| Source locks | both verify; supplement lock now 25 hash-pinned files | n/a |

Nothing here is partner-sandbox or production evidence. No interoperability claim is made.

## How to run

`npm run check`, `npm run demo` (writes `docs/transcripts/`), `npm run inspector` (http://127.0.0.1:4317), and optionally `node scripts/oracle-setup.ts` for the oracle tests. See the README's Testing section.

## Carried forward

- **Phase 4 (optional):** IAB REST facade and connector against the pinned IAB primitives, seller-agent and buyer-agent checkouts (G-3: not yet read).
- **Phase 5 (blocked on the owner):** one partner seller and one partner buyer in a bounded sandbox. This needs outreach, which this build does not do.
- **Before any release:** `THIRD_PARTY_NOTICES.md` (now including PGlite, and the oracle's SDK if it is ever shipped; it is not shipped today).
- **Still spot-checked only:** most of `error-handling.mdx` (G-1 remainder); transitive `$ref` resolution (G-5).
