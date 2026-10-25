# Status

Updated 25 October 2026. Phase 1 (pure profile and core) is in progress; see [PLAN.md](PLAN.md).

## What works

- **Profile package** (`packages/profile`): the generated field policy (71 rows, 34 leaf rules, byte-identical to `docs/field-policy.json`), the profile id, and types for the private wrapper and the fixture context.
- **Core package** (`packages/core`), pure: no fetch, no dispatch, no credentials.
  - Exact decimals; ECMAScript-form RFC 8785 JCS; the AdCP `terms_digest`; RFC 3339 instants; YAML with exact numbers.
  - OpenProposal → AdCP 3.2 draft `CanonicalProposal` for the single-line, fixed-CPM, display, DIRECT_IO subset, with a field report and named blocking reasons.
  - AdCP → OpenProposal view with digest verification, purchase-level flight, acceptance-evidence and completeness checks.
  - Leaf-by-leaf round trip with declared losses.
- **Rule coverage:** every manifest rule with an execution effect is enforced directly, delegated to a named check, or deferred with a reason.
- **Dry run** (`npm run dryrun`) writes `docs/dryrun/report.json`.

## Tests and evidence

| Check | Result | Evidence level |
|---|---|---|
| `tsc --noEmit` (strict) | clean | n/a |
| `node --test` | 63 pass, 0 fail, 0 skipped (sources fetched) | fixture, upstream example |
| AdCP 3.2.7 published digests recomputed | 4 of 4 match | upstream example |
| Golden projection vs AdCP 3.2.7 `CanonicalProposal` schema (AJV, offline) | 0 errors | fixture |
| Upstream OpenProposal examples | all 3 blocked, each with named rules | upstream example |
| Parity with the retired Python harness | identical decisions, blockers, verdicts, values; 8 cosmetic differences | fixture, upstream example |
| Seeded mutations (ignore binding terms; skip product enforcement) | both caught | fixture |

No result here is upstream-local, partner-sandbox or production evidence. No upstream code ran; nothing was dispatched.

## Assumptions

- Node 22.21 with type stripping (D-20); Node 24 not yet tested.
- Synthetic fixture seller, catalog and identities (B-7). The evaluation clock is fixed at `2026-10-25T00:00:00Z` in the fixture context.
- AdCP 3.2 only. 3.3.0-beta.0 features stay off; definition pins are required on any 3.3 session, so v0.1 does not negotiate 3.3 (D-01).

## Open in Phase 1

- Private wrapper JSON Schema and validation before evaluation (PLAN step 5).
- Source artifact ingestion with original bytes and provenance (step 6).
- The full compatibility report: versions, guarantees, required calls, `bridge.*` codes (step 7).
- Direction B request building against the 3.2.7 request schemas (step 8).
- Deferred rules: 42 and 45 (`reject_input` needs the submitting principal's role, Phase 2), 49.a (hold capability, Phase 3).

## Not started

Gateway, connectors, store, inspector, reconciliation and any live endpoint (Phases 2–5).
