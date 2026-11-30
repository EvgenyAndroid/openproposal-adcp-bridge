# Partner qualification (Phase 5 preparation)

Phase 5 needs one partner seller and one partner buyer in a bounded sandbox, with jointly reviewed transcripts (PROPOSAL §12). Recruiting partners is outreach, which this build does not do. **This phase is blocked on the owner.** Everything below is ready for that conversation and has been run only against local fixtures.

## What we ask a seller partner for

- A **sandbox** AdCP 3.2 MCP endpoint over HTTPS, with no real inventory or spend behind it.
- A sandbox bearer token scoped to one test account and brand. It goes in `NFA_QUALIFY_TOKEN` and is never written to disk, logs or transcripts.
- Written agreement to run the sandbox lifecycle (requests, refinements, a finalize that places a hold, then a decline). Accept, which creates a media buy, is a separate opt-in.

## What we run

```sh
NFA_QUALIFY_TOKEN=... node scripts/qualify.ts --endpoint https://sandbox.partner.example/mcp
NFA_QUALIFY_TOKEN=... node scripts/qualify.ts --endpoint https://sandbox.partner.example/mcp --sandbox I-HAVE-PARTNER-AGREEMENT
```

The default mode is **read-only**: `tools/list` and `get_adcp_capabilities` only. Sandbox mode runs the lifecycle and declines at the end, so the hold is released and nothing is booked. `--accept` accepts instead. The runner refuses non-HTTPS remote endpoints and credentials or query strings in the URL. A loopback endpoint is labelled `fixture` evidence. A remote endpoint is labelled `partner_sandbox` only in sandbox mode (by agreement); a read-only run against it is `production (read-only discovery)`.

| Check | Mode | Rule |
|---|---|---|
| `get_adcp_capabilities` served and schema-valid (3.2.12) | both | capabilities schema |
| Asked pinned to 3.2, the seller answers 3.2, not a higher release | both | D-68; N-11 |
| Major version 3 declared | both | N-11 |
| `replay_ttl_seconds` declared, 3600 to 604800 | both | security.mdx rule 7; D-34 (the bridge refuses to mutate without it) |
| Four lifecycle tools listed and served | both | proposal-negotiation.mdx |
| `total_budget` and `flight` refinement dimensions | both | D-24 |
| Major 4 request refused with `VERSION_UNSUPPORTED` | sandbox | N-11 |
| Exact replay returns `replayed: true`; a changed payload returns `IDEMPOTENCY_CONFLICT` | sandbox | security.mdx rules 2, 4, 5 |
| Revise meets the commitment exactly (budget, single-purchase exact flight) | sandbox | post-conditions `revise.total_budget`, `revise.flight_exact` |
| Finalize commits without repricing and returns a hold deadline | sandbox | D-03, N-04 |
| Decline (default) or accept with the committed digest (`--accept`) | sandbox | decline/accept task references |
| Every response schema-valid | both | 3.2.12 response schemas |

A seller can fail a check and still be usable for less. For example, a seller that widens the flight works for clients without an exact flight. The bridge enforces the same rules at runtime regardless of the qualification result.

## What comes back

Each run writes a JSON transcript to `.qualify/` (gitignored): the evidence label, the endpoint host, every check and every MCP request and response. No headers or tokens are recorded. Transcripts are reviewed with the partner before anything is shared or committed (the "jointly reviewed transcripts" gate).

## First live run (25 October 2026)

Read-only, against the owner's own AdCP sales agent at `https://sell.nofluffadvisory.com/mcp` (production, public discovery only, `demo-*` bearer). No state-changing call was made.

| Check | Result |
|---|---|
| `get_adcp_capabilities` served; response valid against 3.2.7 | pass |
| Major version 3 | pass |
| `replay_ttl_seconds` declared | pass (604800) |
| Proposal lifecycle tools | **fail**: none of `request_proposals`, `refine_proposals`, `accept_proposal`, `decline_proposals` |
| `total_budget` and `flight` refinement dimensions | **fail**: none declared |

The agent serves AdCP 3.1 media-buy tools (`get_products`, `create_media_buy` and others); 3.2 sits behind its `SERVE_ADCP_3_2` flag, which is off in production. The bridge's Direction B transacts only through the 3.2 proposal lifecycle, so this agent cannot be a Direction B counterparty until it serves those tools. It is also a live site with real inventory, so sandbox mode is not run against it. The owner's signals agent (`adcp.signal-stack.io`) speaks the AdCP signals protocol, which the bridge does not use. It is not a counterparty for any bridge direction.

## Live pairing run (27 October 2026)

On the owner's instruction, `scripts/sandbox-pair.ts` ran the bridge's Direction B against the owner's sandbox seller (`https://sandbox.sell.nofluffadvisory.com/mcp`, sandbox only, `demo-*` key), with the connector opted in to `budget_and_impressions` (D-52). The current transcript is the rerun of 28 October on `98d2567`, after D-61 to D-63 were verified, with the format opt-in `purchase_formats: "by_product"` set separately (D-61) and one fixed connector context recorded with the exact commit. It booked sandbox media buy `mb_f003d3d5c380`, and every check passed with no findings: budget, floor-rounded impressions, exact flight, CPM, digests of every snapshot, refinement lineage, schema validity of every request and response, the schema-valid read-back of the buy, and each view extension field. The independent reviewer checked that run and `98d2567` with no blocking finding. The previous rerun, after the seller's fix, booked `mb_ccaa04c9ba47` (transcript in git history at `98d2567`). The first run (`mb_6df15c9e1c00`, transcript at `62d5a19`) had found that `get_media_buys` at 3.2 omitted the required `available_actions`, which blocked the read-back fallback past the replay window. The seller fixed and deployed it, and both bookings now read back schema-valid. Evidence: owner sandbox, independently implemented, not a third-party partner. Transcript: `docs/transcripts/sandbox-live.json`.

## Buyer side

A buyer partner uses the private Bridge API (`/bridge/v1/*`, D-28) against a bridge instance we run. The Bridge API is a project interface, not an IAB or AdCP endpoint. Their qualification is the Direction B flow in `tests/wire/direction-b.test.ts` and `tests/wire/durability.test.ts`, run with their client. A buyer on the IAB buyer-agent SDK can take part unchanged through the Phase 4 IAB REST facade, PG deals only (D-37).

## Not claimed

A passing run is evidence about one sandbox at one time. It is not production qualification, and it does not establish interoperability beyond the checks listed.
