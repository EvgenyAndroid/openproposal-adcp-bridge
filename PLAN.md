# Plan

Work sequence from [`handoff/CLAUDE_BUILD_PROMPT.md`](handoff/CLAUDE_BUILD_PROMPT.md) §12 and [`handoff/PROPOSAL.md`](handoff/PROPOSAL.md) §12, with the repository overrides in [README.md](README.md) (build at the root, no Docker requirement, no publishing). Phases are gated: each exit gate passes before the next phase starts. Current state is in [STATUS.md](STATUS.md).

| Phase | Deliverable | Exit gate | State |
|---|---|---|---|
| 0. Source and decisions | Verified pins, source review, decisions, 71-row field policy, feedback draft | No unlabelled invented semantics | Done; owner review fixes applied |
| 1. Pure profile and core | Private schema, both projections, provenance, exact money, loss reports | Both directions validated; unsupported inputs block | **Done** (gate met 25 October 2026) |
| 2. Local protocol demo | AdCP MCP gateway, private Bridge API, fixture seller, inspector | Real wire flows both ways; no external spend | **Done** (gate met 25 October 2026; see STATUS.md) |
| 3. Reliable transactions | Durable store (native PostgreSQL or PGlite), idempotency, holds/acceptance, reconciliation, upstream training agent as oracle | Transaction and fault gates pass | Next |
| 4. IAB SDK compatibility (optional) | REST facade/connector pinned to audited primitives | Independent SDK contract tests | Not started |
| 5. Partner qualification | One seller and one buyer implementation, bounded sandbox | Jointly reviewed transcripts | Not started |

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
