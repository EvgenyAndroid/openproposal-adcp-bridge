# OpenProposal–AdCP Bridge

A bounded, bidirectional bridge between IAB Tech Lab's [OpenProposal](https://github.com/IABTechLab/OpenProposal) object model (AAMP 3.0, public-comment draft) and [AdCP](https://github.com/adcontextprotocol/adcp) proposal operations, with a published compatibility profile.

**Status: private developer preview. Phases 0 to 4 meet their gates on fixture and upstream-local evidence, after the 26 October final-sweep fixes; Phase 5 needs partners.** The pure TypeScript core, an AdCP MCP gateway (Direction A), the private Bridge API (Direction B), the optional IAB REST facade (Direction C) and a synthetic native seller run on local ports. Direction A's OpenProposal-backed fixture seller keeps its state in memory. Direction B and the IAB facade keep theirs in a durable PGlite store, with an outbox and crash recovery. There is no live endpoint, and every hold and booking is simulated. See [STATUS.md](STATUS.md). The source-reviewed build package is in [`handoff/`](handoff/). It is independent work, not an official IAB Tech Lab or AgenticAdvertising.org binding, and it carries no endorsement from either body.

## What it will do

- Translate a documented subset of OpenProposal and AdCP proposal semantics in both directions.
- Report, field by field, what was preserved, derived, extended, or refused.
- Refuse to dispatch any operation whose commercial guarantees it can't enforce.

The full scope, architecture and delivery phases are in [`handoff/PROPOSAL.md`](handoff/PROPOSAL.md).

## Building it

The build follows [`handoff/CLAUDE_BUILD_PROMPT.md`](handoff/CLAUDE_BUILD_PROMPT.md), with these repository-level overrides:

1. **Build at this repository's root, not in a sibling `op-adcp-bridge/` directory.** The `handoff/` folder stays as the reference brief.
2. **Local persistence avoids Docker for now.** Use a native PostgreSQL install or embedded PGlite behind the same store interface. Docker Compose can be added later as an option, not a requirement.
3. **No publishing.** No pushes to public remotes, no issues or comments on upstream trackers, no outreach and no real inventory. Anything outward-facing waits for the owner's explicit go-ahead.
4. **Stability policy.** Follow [STABILITY.md](STABILITY.md): both upstreams are moving targets.

Fetch the pinned upstream sources with the loader before building:

```sh
cd handoff
python scripts/bootstrap_sources.py --plan
python scripts/bootstrap_sources.py
python scripts/bootstrap_sources.py --verify
```

## Testing

Phase 1 is a pure TypeScript core plus its tests. You need Node 22.19+ or 24.6+ (TypeScript runs through Node's type stripping, so there is no build step; the HTTP servers need `keepAliveTimeoutBuffer`, D-59, and refuse to start without it), npm, Python 3.11+ (standard library only, for the source loader and the field-policy generator) and Git. No Docker, no network beyond the source and package fetch, and nothing is dispatched. From the repository root:

1. Fetch and verify both source locks. The handoff lock holds the seven reviewed sources; the supplement lock adds the AdCP v3.2.7 baseline.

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

   Optional, for the upstream oracle tests (`tests/oracle`): install the AdCP 3.2.7 SDK pin and copy two hash-checked training-agent files into the gitignored `.oracle/` directory. It runs no install scripts. Without it, those tests are skipped.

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

Expected: `tsc` reports nothing, every test passes with none skipped, `field policy up to date`, the dry run prints one line per scenario ending with a supported round trip, and the demo runs both directions over real local MCP and HTTP wires, writing `docs/transcripts/direction-a.json` and `direction-b.json`; the inspector serves ten live scenarios on http://127.0.0.1:4317 (stop it with Ctrl+C). Without step 1, tests that read upstream sources (AdCP schemas and digest examples, OpenProposal examples) are skipped, not passed. Every result is fixture, upstream-example or (with the oracle) `upstream_local` evidence (`STABILITY.md` rule 5); none is a partner or live result. The durable store writes PGlite data directories under the system temp folder during tests and removes them afterwards.

Layout: `packages/profile` (generated field policy, wrapper and context types), `packages/core` (pure engine), `tests/core` (`node:test`; `review.test.ts` holds the 25 October review regressions), `scripts/field_policy.py` (manifest generator), `scripts/dryrun.ts` (report), `packages/adcp-binding` (MCP transport), `packages/fixture-seller` (synthetic native seller), `packages/gateway` (Direction A gateway, Bridge API, store), `tests/wire` (real-wire, durability and fault tests), `tests/oracle` (upstream oracles: AdCP policy and SDK, IAB buyer client), `scripts/oracle-setup.ts` and `scripts/oracle_py_setup.py`, `packages/gateway/src/iab-facade.ts` (optional IAB REST facade), `scripts/qualify.ts` (partner qualification), `scripts/demo.ts` (both directions with transcripts), `apps/inspector` (live scenarios UI). See [STATUS.md](STATUS.md) and [PLAN.md](PLAN.md).

## License

Code: [Apache-2.0](LICENSE). Third-party specifications keep their own licenses and attribution (OpenProposal's specification is CC BY 3.0); see `THIRD_PARTY_NOTICES.md` once the build adds it.
