# Status

Updated 25 October 2026. **Phase 1 (pure profile and core) meets its exit gate**: both directions are validated and unsupported inputs block before any projection or request. Phase 2 has not started. See [PLAN.md](PLAN.md).

## What works

- **Profile** (`packages/profile`):
  - the generated field policy (71 rows, 34 leaf rules);
  - the private wrapper JSON Schema (D-04);
  - types for the wrapper and the verified context, including seller capabilities and connector revision.
- **Core** (`packages/core`). It is pure: no fetch, no dispatch, no credentials.
  - **Ingestion** keeps the original bytes, a SHA-256 artifact id and provenance apart from the parsed values. Limits are fail-closed (D-23).
  - **Primitives:** exact decimals; RFC 8785 JCS in ECMAScript form; the AdCP `terms_digest`; RFC 3339 instants; YAML and OpenProposal JSON parsed with exact numbers.
  - **Wrapper validation** reports errors with RFC 6901 pointers.
  - **OpenProposal → AdCP 3.2:** a draft `CanonicalProposal` for the single-line, fixed-CPM, display, DIRECT_IO subset. Every composition term must be enforced by one product. There is one eligibility check, and confidential rates are withheld.
  - **AdCP → OpenProposal:** a view with digest verification, the purchase-level flight, one acceptance-evidence check and a completeness gate.
  - **Round trip:** a leaf-by-leaf diff. Every difference is declared, either by the fixture list or by the field policy itself.
  - **Compatibility report** in the build prompt's shape. Each blocker has a `bridge.*` code and a resolution, and the report lists guarantees kept and lost and the authoritative calls still needed.
  - **Direction B builders** for `request_proposals` and one-refinement `refine_proposals` (revise or finalize). They gate on declared capabilities, attach post-conditions to the seller's successor, and use per-provider downstream keys.
- **Rule coverage:** every manifest rule with an execution effect is enforced, delegated or explicitly deferred.

## Tests and evidence

| Check | Result | Evidence level |
|---|---|---|
| `tsc --noEmit` (strict) | clean | n/a |
| `node --test` | 107 pass, 0 fail, 0 skipped (sources fetched) | fixture, upstream example |
| AdCP 3.2.7 published digests recomputed | 4 of 4 match | upstream example |
| Golden projection vs 3.2.7 `CanonicalProposal` (AJV, offline) | 0 errors | fixture |
| Built `request_proposals`, revise and finalize vs 3.2.7 request schemas | 0 errors | fixture |
| Upstream OpenProposal examples | all 3 blocked with coded reasons; artifact ids match SOURCE_REVIEW hashes | upstream example |
| Seeded mutations (ignore binding terms; skip product enforcement) | caught | fixture |
| Fresh clone from `origin` | `npm ci`, typecheck and `policy:check` pass; source-dependent tests skip without the checkouts | n/a |

No result is upstream-local, partner-sandbox or production evidence. No upstream code ran, and nothing was dispatched.

## Assumptions

- Node 22.21 with type stripping (D-20); Node 24 not yet tested.
- A synthetic fixture seller, catalog, identities and capabilities (B-7). The evaluation clock is fixed at `2026-10-25T00:00:00Z`.
- AdCP 3.2 only. 3.3.0-beta.0 features are off, and definition pins are required on any 3.3 session (D-01).

## Carried into Phase 2 and later

- Rules 42 and 45 (`reject_input` needs the submitting principal's role, Phase 2) and 49.a (hold capability, Phase 3).
- Accept and decline request builders, and reconciliation (D-15) through the async task path.
- The MCP gateway, the private Bridge API, the fixture seller service, the store, the inspector, and the line-by-line 3.2.7 re-read of idempotency and error rules (SOURCE_REVIEW G-1).
