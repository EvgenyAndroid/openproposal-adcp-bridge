# Stability policy: building on a beta and a draft

Both upstreams are moving. As of 25 October 2026:

| Upstream | State | What can change |
|---|---|---|
| AdCP 3.2 | Generally available (stable) | Only through 3.x compatibility rules |
| AdCP 3.3.0-beta.0 | Beta, "development and staging, not production" | Anything; most new proposal surfaces are experimental |
| OpenProposal 3.0 draft-1 | Public comment closed 22 October 2026 per the pinned repo ([SOURCE_REVIEW](docs/SOURCE_REVIEW.md) A-1); adjudication dates TBD; no schema, no defined operations | Anything, including whether per-field mutability survives |

## Rules

1. **Stable core first.** Build the proposal lifecycle on AdCP 3.2's stable surfaces (`request_proposals`, `refine_proposals`, `accept_proposal`, `decline_proposals`). Treat 3.3 additions (definition pins, hold policy, terms-only finalize, `list_proposals`) as optional, capability-gated features, each behind a declared flag. `list_proposals` is not in AdCP 3.2; it was added in 3.3.0 as experimental (feature id `media_buy.open_opportunities`), so the 3.2 core has no proposal read tool.
2. **Pin exact commits, never branches.** `handoff/sources.lock.json` is the baseline. Changing a pin is its own reviewed change, with recomputed hashes, a note on what changed semantically, and a full conformance run.
3. **Version four things independently:** the source spec commit, the transport/SDK, the bridge profile, and the implementation release. A change in any one reruns the relevant suite.
4. **Don't over-invest in contested draft fields.** OpenProposal's open questions (per-field mutability, `catalog_ref`, the `environments` enum, the format registry) may change. Map them behind the profile layer so a draft-2 change touches one module.
5. **Every claim carries its evidence level:** fixture, upstream-local test, partner sandbox, or live. A beta-backed result is labelled as one.
6. **Plan for a rebaseline after the 22 October 2026 comment close** ([SOURCE_REVIEW](docs/SOURCE_REVIEW.md) A-1). Expect OpenProposal dispositions or a draft-2, and possibly AdCP 3.3 changes. Re-check before any public release.
7. **Never reinterpret an accepted offer under a newer mapping.** Keep old profiles supported until a documented deprecation.
