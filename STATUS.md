# Status

Updated 25 October 2026. **Phase 2 (local protocol demo) meets its exit gate**: real wire flows run in both directions, there is no external spend, and every result is fixture evidence. Phase 3 (reliable transactions) has not started. See [PLAN.md](PLAN.md).

## Phase 2 exit review

Gate (PROPOSAL §12): *real wire flows in both directions; no external spend.*

| Requirement (build prompt) | Evidence | Status |
|---|---|---|
| Real MCP transport and envelopes; typed `structuredContent` (§5) | MCP SDK 1.32.1 Streamable HTTP; client reads `structuredContent`; every request and response checked against the 3.2.7 schemas | Met |
| Capability discovery; only implemented tools (§5) | `get_adcp_capabilities` plus five lifecycle tools; no invented `finalize_proposal` or `get_proposal` | Met |
| Version handling (§5, N-11) | Another major gets `VERSION_UNSUPPORTED`; a higher 3.x release is served as 3.2 (tested) | Met |
| `request`, `refine` (one refinement, disclosed), finalize without repricing, accept with the stored digest, decline fence (§5) | Wire tests in both directions | Met (preview limit disclosed) |
| Producer error rules: `recovery`, RFC 6901 issues, JSONPath-lite `field`; no `mutation_outcome` on 3.2 | Binding error envelopes are schema-valid | Met |
| Direction A over an OpenProposal-backed seller, with seller authority and real hold evidence (§5, §8.1) | `OpBackedSeller` with simulated hold receipts | Met (fixture) |
| Direction B: Bridge Profile client to a native seller; original snapshot kept as authority (§5, §8.2) | Bridge API, seller snapshots unmodified, post-conditions on successors | Met against a separately implemented fixture |
| Private Bridge API: ingestion, projection, request, commands with expected revision, operation and proposal reads, idempotency keys (§5) | `/bridge/v1/*` wire tests | Met |
| Pre-dispatch refusal makes zero downstream calls (§6.9) | Preflight scenario and test | Met |
| One commercial effect under replay; an uncertain outcome is never reported as success (§6.10, §7) | Replay tests; response-loss scenario reconciled by exact replay with no second booking | Met in memory; durability is Phase 3 |
| Inspector: panels, field table, capabilities, evidence, commits, real transcript, unknown outcomes; seven scenarios plus the reverse direction (§10) | `npm run inspector`, nine live scenarios, checked in a browser | Met |
| Secrets and confidential values kept out of output (§9) | Tokens random per run; transcripts and the inspector run checked for tokens and confidential rates | Met |
| No external spend; local only | Everything on 127.0.0.1; synthetic sellers; simulated effects | Met |

**Not met in Phase 2, by plan:**
- **Durable state, outbox and crash testing** (§7). State is in memory (D-26); this is Phase 3.
- **A local upstream training agent as an independent oracle** (§8.2). Without it, Direction B is tested only against our own separately written fixture, so no independent interoperability claim can be made. This is Phase 3.
- **Roles beyond the buyer** (§9). Seller and operator roles do not exist yet. Production dispatch has no code path at all; every operation is recorded as fixture evidence. This is Phase 3.
- **Full reconciliation** (D-15). Only the first step, exact replay, is built. Polling `get_task_status`, checking `get_media_buys`, and an operator path for manual review are Phase 3.

## Tests and evidence

| Check | Result | Evidence level |
|---|---|---|
| `tsc --noEmit` (strict) | clean | n/a |
| `node --test` | 128 pass, 0 fail, 0 skipped (sources fetched) | fixture, upstream example |
| Inspector scenarios | 9 run live, every observed check passes | fixture |
| MCP responses vs AdCP 3.2.7 schemas (wire tests, demo, inspector) | all valid | fixture |
| Replay and response loss | one simulated booking or media buy per logical command | fixture |

Nothing here is upstream-local, partner-sandbox or production evidence. No interoperability claim is made.

## How to run

`npm run check`, `npm run demo` (writes `docs/transcripts/`), and `npm run inspector` (opens on http://127.0.0.1:4317). See the README's Testing section.

## Carried into Phase 3

- **Persistence and recovery:**
  - durable store (PostgreSQL or PGlite) with the outbox;
  - crash tests before dispatch, after dispatch, and after a remote effect but before local acknowledgement;
  - reconciliation through `get_task_status`, `get_media_buys` and manual review.
- **Independent testing:** the 3.2.7 training agent as a local oracle. It needs `server/` sparse paths as their own lock change, and an upstream `npm install` in an isolated directory.
- **Roles:** buyer, seller and operator; rules 42 and 45 (`reject_input`) and 49.a.
- **Re-read:** the 3.2.7 idempotency and error rules, line by line (G-1).
- **Before any release:** `THIRD_PARTY_NOTICES.md`.
