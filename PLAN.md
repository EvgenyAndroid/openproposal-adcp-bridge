# Plan

Work sequence from [`handoff/CLAUDE_BUILD_PROMPT.md`](handoff/CLAUDE_BUILD_PROMPT.md) §12 and [`handoff/PROPOSAL.md`](handoff/PROPOSAL.md) §12, with the repository differences listed in [README.md](README.md) (build at the root, no Docker requirement, the stability policy). Phases are gated: each exit gate passes before the next phase starts. Current state is in [STATUS.md](STATUS.md).

| Phase | Deliverable | Exit gate | State |
|---|---|---|---|
| 0. Source and decisions | Verified pins, source review, decisions, 71-row field policy, feedback draft | No unlabelled invented semantics | Done; owner review fixes applied |
| 1. Pure profile and core | Private schema, both projections, provenance, exact money, loss reports | Both directions validated; unsupported inputs block | **Done** (gate met 25 October 2026) |
| 2. Local protocol demo | AdCP MCP gateway, private Bridge API, fixture seller, inspector | Real wire flows both ways; no external spend | **Done** (gate met 25 October 2026; see STATUS.md) |
| 3. Reliable transactions | Durable store (native PostgreSQL or PGlite), idempotency, holds/acceptance, reconciliation, upstream training agent as oracle | Transaction and fault gates pass | **Done** (reopened by the 26 October final sweep; re-met 27 October after fixes R2-01 to R2-04; see STATUS.md) |
| 4. IAB SDK compatibility (optional) | REST facade/connector pinned to audited primitives | Independent SDK contract tests | **Done** (reopened by the 26 October final sweep; re-met 27 October after fixes R2-05 and R2-06; see STATUS.md) |
| 5. Partner qualification | One seller and one buyer implementation, bounded sandbox | Jointly reviewed transcripts | **Blocked on the owner** (partner outreach); kit ready in docs/PARTNER_QUALIFICATION.md |

## Phase 1 breakdown

1. TypeScript workspace, pinned dependencies, strict typecheck. **Done.**
2. Exact decimals, RFC 8785 JCS, terms digest, instants, exact-number YAML. **Done.**
3. Field-policy rules ported, with a coverage test tying every manifest rule to a check. **Done.**
4. Both projections, round trip and all Phase 0 regression tests ported; Python harness retired after parity. **Done.**
5. JSON Schema for the private wrapper (D-04) and wrapper validation before evaluation. **Done.**
6. Source artifact ingestion: original bytes, content type, SHA-256, source commit and provenance kept apart from parsed values. **Done.**
7. Full compatibility report: profile and mapping versions, guarantees preserved and missing, required authoritative calls, `bridge.*` diagnostic codes (D-16). **Done.**
8. Direction B request building (`request_proposals`, one-refinement `refine_proposals` constraints) as pure functions validated against the 3.2.7 request schemas. **Done.**
9. Exit review against the Phase 1 gate. **Done**: gate met; open items moved to Phase 2 and 3 in STATUS.md.

## Phase 2 breakdown

1. AdCP MCP binding on the real Streamable HTTP transport, request and response validation against 3.2.7. **Done.**
2. Synthetic native fixture seller, separately implemented from the mapper. **Done.**
3. Direction A: AdCP MCP gateway over an OpenProposal-backed fixture seller. **Done.**
4. Direction B: private Bridge API to a native AdCP seller, with post-conditions and caller-scoped reads. **Done.**
5. Demo runner and wire transcripts (`npm run demo`, `docs/transcripts/`). **Done.**
6. Local inspector (source and target panels, field table, transcript, unknown outcomes). **Done** (`npm run inspector`).
7. Phase 2 exit review: real wire flows both ways, no external spend. **Done**: gate met; the review and the items carried into Phase 3 are in STATUS.md.

## Phase 3 breakdown

1. Async store interface; durable PGlite store with migrations, tenant scoping, compare-and-swap and byte-verified artifacts. **Done** (D-31).
2. Outbox dispatch and `recover()`; crash tests before dispatch, after dispatch and after the remote effect, each on a reopened data directory; timeout fault. **Done** (D-32).
3. Full reconciliation: task polling, exact replay, `get_media_buys` past the window, manual review with an operator route. **Done** (D-33).
4. Roles; rules 42, 45 and 49.a; the deferred list emptied. **Done** (D-35).
5. Re-read of the 3.2.7 idempotency rules (G-1); fail-closed capability check. **Done** (D-34).
6. Upstream training-agent policy and SDK as an `upstream_local` oracle. **Done** (D-36).
7. Phase 3 exit review. **Done**: see STATUS.md.

## Phase 4 breakdown (optional)

1. Read the buyer client's actual wire behaviour, the seller-agent routers and the primitives schemas. **Done** (G-3).
2. IAB REST facade over the same durable core: PG quotes and bookings, schema-validated, gaps refused (D-37, D-38). **Done.**
3. Independent contract test with the unchanged buyer-agent `DealsClient` (D-39). **Done.**

## Phase 5 preparation

1. Seller qualification runner and CLI, local fixtures only. **Done** (`scripts/qualify.ts`).
2. Partner kit: what to ask for, the checks, the outputs. **Done** (`docs/PARTNER_QUALIFICATION.md`).
3. Partner outreach and a sandbox run. **Blocked on the owner**, and held until the final-sweep P1 fixes are accepted.

## Final-sweep review (26 October 2026)

Thirteen findings against 580d250, all fixed with regression tests on 27 October (D-40 to D-45, closure table in STATUS.md).

## Re-check (27 October 2026)

Five bridge findings against b0378f8 (R3-01 to R3-05), fixed locally with regression tests (D-46 to D-50); not pushed until the owner agrees. The console findings went to the sales-agent session. Pairing the bridge with the owner's sandbox seller waits on a mapping decision (D-51).
