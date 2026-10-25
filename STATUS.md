# Status

Updated 25 October 2026. Phase 1 met its exit gate. **Phase 2 (local protocol demo) is in progress**: real local wire flows run in both directions. The inspector is next. See [PLAN.md](PLAN.md).

## What works

- **Core and profile** (Phase 1): field policy, wrapper schema, artifact ingestion with provenance, exact money, both projections, the round trip, compatibility reports with `bridge.*` codes, and the Direction B request builders (request, refine, accept, decline).
- **AdCP MCP binding** (`packages/adcp-binding`):
  - real MCP Streamable HTTP on 127.0.0.1 (MCP SDK 1.32.1);
  - request and response validation against AdCP 3.2.7, with `VALIDATION_ERROR` issues as RFC 6901 pointers;
  - a producer-bug guard, so an invalid response never reaches the wire;
  - bearer tokens generated per run.
- **Synthetic native seller** (`packages/fixture-seller`): AdCP 3.2 request, refine (revise or finalize), accept and decline. It implements N-10 idempotency, N-02 finalize and the N-09 decline fence, and records simulated effects. It is written separately from the mapper.
- **Direction A gateway** (`packages/gateway`, `OpBackedSeller`): the bridge as an AdCP seller agent over an OpenProposal-backed fixture seller.
  - the field policy decides every proposal and revision;
  - one refinement per call;
  - typed `unable` results for unenforceable revisions;
  - simulated hold receipts.
- **Direction B Bridge API** (`packages/gateway`, `BridgeApi`), `/bridge/v1/*` over HTTP:
  - artifacts, projections, proposals, and commands with `expected_revision`;
  - Idempotency-Key replay and conflict handling;
  - post-conditions on every seller successor;
  - zero seller calls on a pre-dispatch refusal;
  - caller-scoped reads, and derived downstream keys.
- **Demo** (`npm run demo`) runs both directions and writes `docs/transcripts/`.

## Tests and evidence

| Check | Result | Evidence level |
|---|---|---|
| `tsc --noEmit` (strict) | clean | n/a |
| `node --test` | 122 pass, 0 fail, 0 skipped (sources fetched) | fixture, upstream example |
| Every MCP response in wire tests and the demo vs AdCP 3.2.7 schemas | all valid (demo: 7/7 Direction A, 5/5 Direction B) | fixture |
| One effect per logical command under replay | Direction A: 1 simulated booking; Direction B: 1 simulated media buy | fixture |
| Pre-dispatch refusal | 0 seller calls | fixture |
| Flight-widening seller | successor refused on `revise.flight_exact` | fixture |
| Transcripts free of tokens and confidential rates | checked | fixture |

Every result is fixture evidence. The sellers are synthetic, nothing left 127.0.0.1, and no real inventory or spend was involved. No upstream implementation or outside endpoint has been tested, so no interoperability claim is made.

## Assumptions and limits

- State is in memory and not durable (D-26). A restart loses proposals, operations and idempotency records.
- The Direction A seller uses the fixture conventions in D-27. Sellers, catalogs, identities and capabilities are synthetic (B-7).
- AdCP 3.2 only; no 3.3.0-beta.0 feature is used. MCP only; A2A is out of scope (U-21).
- Node 22.21; Node 24 is not yet tested. The lockfile pins 104 third-party packages; 92 of them arrived with the MCP SDK and its HTTP stacks (Phase 1 had 12).

## Open

- **Phase 2:** the inspector, and the Phase 2 exit review.
- **Phase 3:**
  - durable store and outbox;
  - crash and timeout fault tests, and reconciliation through `get_task_status` and `get_media_buys` (D-15);
  - the upstream training agent as a test oracle;
  - rules 42, 45 and 49.a;
  - the line-by-line 3.2.7 re-read of the idempotency and error rules (G-1).
- **Release:** `THIRD_PARTY_NOTICES.md` (MCP SDK, zod, AJV, yaml, and the AdCP and OpenProposal licences) before anything is published.
