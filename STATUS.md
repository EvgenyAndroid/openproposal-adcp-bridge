# Status

Updated 25 October 2026. **Phases 0 to 4 meet their exit gates.**
- **Phase 3 (reliable transactions):** the transaction and fault gates pass on a durable store.
- **Phase 4 (optional IAB SDK compatibility):** the unchanged IAB buyer-agent client quotes and books through the new facade.

**Phase 5 (partner qualification) is blocked on the owner.** It needs partners and outreach. The qualification kit is ready and has been run against local fixtures only.

Nothing used Docker, a live endpoint or real spend. See [PLAN.md](PLAN.md).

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
| Test against the actual upstream client | The unchanged `DealsClient` (buyer-agent 47ac319c) quotes, books, reads back and receives typed refusals through the facade (D-39) | Met; the seller behind the facade is our fixture |
| Block paths that lose precision, constraints, authority or idempotency | PG, digital and USD only; required impressions and flight, no defaults; unsupported fields refused one by one; sub-micro CPMs and inexact budgets refused; hold placed at booking; `terms_digest` bound to the quote | Met |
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
| `node --test` | 160 pass, 0 fail, 0 skipped (sources fetched, both oracles set up) | fixture, upstream example, upstream_local |
| Crash and timeout fault tests (`tests/wire/durability.test.ts`) | 12 pass | fixture |
| Upstream oracle (`tests/oracle/training-agent.test.ts`) | 6 pass | upstream_local |
| IAB facade (`tests/wire/iab-facade.test.ts`) | 5 pass | fixture |
| Unchanged IAB buyer client (`tests/oracle/iab-buyer.test.ts`) | 1 pass | upstream client, fixture seller |
| Qualification runner (`tests/wire/qualify.test.ts`) | 7 pass | fixture |
| Inspector scenarios | 10 run live, every observed check passes | fixture |
| Source locks | both verify; supplement lock now 25 hash-pinned files | n/a |

Nothing here is partner-sandbox or production evidence. No interoperability claim is made.

## How to run

`npm run check`, `npm run demo` (writes `docs/transcripts/`), `npm run inspector` (http://127.0.0.1:4317), and optionally `node scripts/oracle-setup.ts` and `python -I scripts/oracle_py_setup.py` for the oracle tests. See the README's Testing section.

## Carried forward

- **Phase 5 (blocked on the owner):** one partner seller and one partner buyer in a bounded sandbox. This needs outreach, which this build does not do; the kit is ready.
- **Optional, not built:** an IAB seller REST connector (AdCP buyer to seller-agent). The seller-agent books no inventory (`DEMO-*` deals, status `proposed`), so it cannot back an AdCP hold or acceptance.
- **Before any release:** `THIRD_PARTY_NOTICES.md` (now including PGlite, and the oracle packages if they are ever shipped; they are not shipped today).
- **Still spot-checked only:** most of `error-handling.mdx` (G-1 remainder); transitive `$ref` resolution (G-5).
