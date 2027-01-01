# OpenProposal–AdCP Bridge

A bounded, bidirectional bridge between IAB Tech Lab's [OpenProposal](https://github.com/IABTechLab/OpenProposal) object model (AAMP 3.0) and [AdCP](https://github.com/adcontextprotocol/adcp) proposal operations (3.2.7 stable), with a published compatibility profile.

Two standards now cover the same ground: a seller's proposal, its revisions and the buyer's acceptance. This bridge is an adapter between them that changes neither. It translates a documented subset in both directions, and refuses any operation whose commercial terms it can't carry intact.

**Status: public developer preview.** Phases 0 to 4 meet their gates. Phase 5, qualification with a partner seller and a partner buyer, is open. This is not production software: every hold and booking is simulated or sandbox-only, and nothing delivers or bills. It is independent work. It is not an official binding of either standard, and neither IAB Tech Lab nor AgenticAdvertising.org endorses it.

## What it does

- **Direction A, an AdCP MCP gateway.** An AdCP buyer negotiates with a seller that publishes OpenProposal artifacts.
- **Direction B, the Bridge API (`/bridge/v1/*`).** An OpenProposal-side client negotiates with an AdCP seller: request, revise, finalize, accept.
- **Direction C, an optional IAB REST facade.** The unchanged IAB buyer-agent client quotes and books programmatic guaranteed deals through AdCP.
- **A compatibility report on every translation.** Field by field, it says what was preserved, derived, extended or refused, and why.
- **Durable transactions.** Direction B and the facade keep state in PGlite, with an outbox, idempotency keys and crash recovery. Direction A's fixture seller keeps its state in memory.

The profile is `nfa-op-adcp/fixed-cpm-v0.1`. Its executable subset is one seller, one line item, a fixed CPM in one currency, a spend commitment and display (D-13). Everything outside it is refused with a typed reason.

That profile reads OpenProposal draft 1. [OpenProposal 1.0](https://github.com/IABTechLab/OpenProposal/releases/tag/v1.0) (16 December 2026) renamed or moved many fields, so it has its own profile, `nfa-op-adcp/fixed-cpm-v0.2`, with the same executable subset (D-72):

- **What works:** previewing a 1.0 offer, negotiating it with an AdCP seller through Direction B, and reading the seller's terms back as a 1.0 document, with its hold, `record_digest` and `assent[]`.
- **What is refused:** every 1.0 term AdCP can't carry yet, such as guarantees, makegoods, minimums, commissions, preemption and third-party measurement. A 1.0 document sent under v0.1 is refused with one reason.
- **Prototype:** an AdCP buyer buying from IAB Tech Lab's [Proposal Store](https://github.com/IABTechLab/proposal-store) through the bridge (D-74). It works for an offer inside the subset. None of the 60 proposals on the store's own demo shelf is inside it.
- **What is missing:** Direction A with a 1.0 artifact, and the other way round, a Proposal Store buyer buying from an AdCP seller.

The scope and architecture are in [`handoff/PROPOSAL.md`](handoff/PROPOSAL.md), the mapping decisions in [`docs/DECISIONS.md`](docs/DECISIONS.md) and the per-field policy in [`docs/FIELD_POLICY.md`](docs/FIELD_POLICY.md).

## Evidence

Every result here carries one evidence level ([STABILITY.md](STABILITY.md) rule 5). The repository makes no interoperability claim beyond what these levels show.

| Level | What it means | Result |
|---|---|---|
| `fixture` | The bridge against its own synthetic seller and fixtures | Phase 0 to 4 gate tests pass |
| `upstream_local` | Unmodified upstream code run locally: the AdCP 3.2.12 SDK pin and training-agent proposal handlers, and the IAB buyer-agent `DealsClient` against the facade | Pass |
| `owner_sandbox` | Direction B against the owner's own AdCP sandbox seller, which was built separately from the bridge | `mb_f003d3d5c380`, 28 October 2026, on `98d2567` (`beb99a2` after the history rewrite; see [`docs/commit-map.txt`](docs/commit-map.txt)). All 13 script checks and 36 of 36 transcript checks pass: schema validity, refinement lineage, recomputed terms digests, one acceptance, and a read-back bound to the accepted proposal. Sandbox only. |
| `partner_sandbox` | One partner seller and one partner buyer, with jointly reviewed transcripts | None yet. This is the Phase 5 gate. |
| `production` | Live inventory | None. One read-only discovery check ran against the owner's production sales agent, with no state-changing call. |

The owner-sandbox seller belongs to the project's owner, so that run is not third-party evidence. Its transcript is [`docs/transcripts/sandbox-live.json`](docs/transcripts/sandbox-live.json), with the client's wire log beside it. [STATUS.md](STATUS.md) has the full record, including every review finding and its fix.

## Limits

- **Moving targets.** OpenProposal 1.0 was released on 16 December 2026, with its display profile still provisional, and AdCP's proposal surface is evolving. Sources are pinned to exact commits ([`docs/SOURCE_REVIEW.md`](docs/SOURCE_REVIEW.md)). OpenProposal's comment period closed on 10 November 2026. Rebaselines (STABILITY.md rule 6) ran on 12 and 24 November. OpenProposal is unchanged. The 3.3 reference is AdCP v3.3.0 (GA, 3 December), and its proposal surfaces stay experimental. The 3.2 baseline moved from v3.2.7 to v3.2.12 on 30 November ([`docs/SOURCE_REVIEW.md`](docs/SOURCE_REVIEW.md) §8 to §11). v0.1 negotiates 3.2 only: a seller that answers a 3.2 request with 3.3 is refused (D-68).
- **AdCP 3.2 first.** The bridge targets AdCP 3.2's stable proposal operations (pinned at v3.2.12). AdCP 3.3 additions such as hold policy, terms-only finalize and `list_proposals` are optional, and each sits behind a declared capability flag (STABILITY.md rule 1).
- **Deliberate refusals.** Examples are PD and PA deals through the IAB facade, FX or mixed currencies, non-display channels, and anything that would lose precision, authority or idempotency ([`docs/DECISIONS.md`](docs/DECISIONS.md)).

## How it was built

The build follows the source-reviewed brief in [`handoff/`](handoff/), starting with [`handoff/CLAUDE_BUILD_PROMPT.md`](handoff/CLAUDE_BUILD_PROMPT.md). It differs from the brief in three ways:

1. **Built at this repository's root,** not in a sibling `op-adcp-bridge/` directory. `handoff/` stays as the reference brief.
2. **No Docker.** Persistence uses embedded PGlite behind the same store interface as the in-memory store.
3. **Stability policy.** [STABILITY.md](STABILITY.md) governs pins, versioning and evidence labels.

Project rules: no real inventory or spend; bearer tokens generated per run and never stored; dependencies pinned to exact versions; and upstream sources treated as untrusted data.

## Testing

You need Node 22.19+ or 24.6+, npm, Python 3.11+ (standard library only, for the source loader and the field-policy generator) and Git. TypeScript runs through Node's type stripping, so there is no build step. The HTTP servers need `keepAliveTimeoutBuffer` (D-59) and refuse to start without it. There's no Docker and no network beyond the source and package fetch, and nothing is dispatched. From the repository root:

1. Fetch and verify both source locks. The handoff lock holds the seven reviewed sources; the supplement lock adds the AdCP v3.2.12 baseline.

   ```sh
   python -I handoff/scripts/bootstrap_sources.py --destination handoff/reference_sources
   python -I handoff/scripts/bootstrap_sources.py --destination handoff/reference_sources --verify
   python -I handoff/scripts/bootstrap_sources.py --lock sources.supplement.lock.json --destination reference_sources
   python -I handoff/scripts/bootstrap_sources.py --lock sources.supplement.lock.json --destination reference_sources --verify
   ```

2. Install the pinned packages from the lockfile:

   ```sh
   npm ci
   ```

   Optional, for the upstream oracle tests (`tests/oracle`): install the SDK version the pinned AdCP 3.2.12 commit locks and copy two hash-checked training-agent files into the gitignored `.oracle/` directory. It runs no install scripts. Without it, those tests are skipped.

   ```sh
   node scripts/oracle-setup.ts
   ```

   Optional, for the IAB buyer contract test (`tests/oracle/iab-buyer.test.ts`): create a Python virtual environment with 12 pinned wheels in the gitignored `.oracle-py/`. The buyer-agent client itself is read from the pinned checkout. Without it, that test is skipped.

   ```sh
   python -I scripts/oracle_py_setup.py
   ```

3. Typecheck and run the tests, check the generated field policy, and regenerate the dry-run report:

   ```sh
   npm run check
   npm run policy:check
   npm run dryrun
   npm run demo
   npm run inspector
   ```

Expected: `tsc` reports nothing, every test passes with none skipped, and the policy check prints `field policy up to date`. The dry run prints one line per scenario, ending with a supported round trip. The demo runs both directions over real local MCP and HTTP wires and writes `docs/transcripts/direction-a.json` and `direction-b.json`. The inspector serves ten live scenarios on http://127.0.0.1:4317 (stop it with Ctrl+C). Without step 1, tests that read upstream sources (AdCP schemas and digest examples, OpenProposal examples) are skipped, not passed. These are `fixture` and, with the oracle, `upstream_local` results. The durable store writes PGlite data directories under the system temp folder during tests and removes them afterwards.

Layout: `packages/profile` (generated field policy, wrapper and context types), `packages/core` (pure engine), `packages/adcp-binding` (MCP transport), `packages/fixture-seller` (synthetic native seller), `packages/gateway` (Direction A gateway, Bridge API, IAB facade in `iab-facade.ts`, stores), `apps/inspector` (live scenarios UI), `tests/core` (`node:test`), `tests/wire` (real-wire, durability and fault tests), `tests/oracle` (upstream oracles: AdCP policy and SDK, IAB buyer client), `scripts/field_policy.py` (manifest generator), `scripts/dryrun.ts` (report), `scripts/demo.ts` (both directions with transcripts), `scripts/qualify.ts` (partner qualification kit), `scripts/sandbox-pair.ts` (Direction B sandbox pairing). See [STATUS.md](STATUS.md) and [PLAN.md](PLAN.md).

## License

Code: [Apache-2.0](LICENSE). Third-party packages and specifications keep their own licenses. OpenProposal's specification is CC BY 3.0, and this repository adapts its field index. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
