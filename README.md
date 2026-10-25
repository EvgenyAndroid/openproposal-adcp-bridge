# OpenProposal–AdCP Bridge

A bounded, bidirectional bridge between IAB Tech Lab's [OpenProposal](https://github.com/IABTechLab/OpenProposal) object model (AAMP 3.0, public-comment draft) and [AdCP](https://github.com/adcontextprotocol/adcp) proposal operations, with a published compatibility profile.

**Status: private developer preview. Nothing here is built yet.** This repository holds the source-reviewed build package in [`handoff/`](handoff/). It is independent work, not an official IAB Tech Lab or AgenticAdvertising.org binding, and it carries no endorsement from either body.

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

The Phase 0 field policy and its dry-run harness are tested with Python 3.11+ and Git; no Docker, no network beyond the source fetch, and nothing is dispatched. From the repository root:

1. Fetch and verify both source locks. The handoff lock holds the seven reviewed sources; the supplement lock adds the AdCP v3.2.7 baseline.

   ```sh
   python -I handoff/scripts/bootstrap_sources.py --destination handoff/reference_sources
   python -I handoff/scripts/bootstrap_sources.py --destination handoff/reference_sources --verify
   python -I handoff/scripts/bootstrap_sources.py --lock sources.supplement.lock.json --destination reference_sources
   python -I handoff/scripts/bootstrap_sources.py --lock sources.supplement.lock.json --destination reference_sources --verify
   ```

2. Install the pinned test dependencies (a virtual environment is recommended):

   ```sh
   python -m pip install -r requirements-dev.txt
   ```

3. Check that the generated field policy matches its generator, regenerate the dry-run report, and run the tests:

   ```sh
   python -I scripts/field_policy.py --check
   python -I scripts/policy_dryrun.py
   python -I -m unittest discover -s tests/phase0 -v
   ```

Expected: `field policy up to date`, and all tests pass with none skipped. Without step 1, tests that read upstream sources (AdCP schemas and digest examples, OpenProposal examples) are skipped, not passed. Every result is fixture or upstream-example evidence (`STABILITY.md` rule 5); none is a partner or live result.

## License

Code: [Apache-2.0](LICENSE). Third-party specifications keep their own licenses and attribution (OpenProposal's specification is CC BY 3.0); see `THIRD_PARTY_NOTICES.md` once the build adds it.
