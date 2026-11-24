# Stability policy: building on a beta and a draft

Both upstreams are moving. The table was written on 25 October 2026 and updated on 24 November 2026. The rebaselines under rule 6 are recorded in [SOURCE_REVIEW](docs/SOURCE_REVIEW.md) §8 (12 November) and §9 (24 November).

| Upstream | State | What can change |
|---|---|---|
| AdCP 3.2 | Generally available (stable) | Only through 3.x compatibility rules |
| AdCP 3.3 (pinned at v3.3.0-rc.3) | Release candidate; upstream says main takes fixes only until GA, planned for 3 December 2026 | A normative fix before GA; most new proposal surfaces stay experimental |
| OpenProposal 3.0 draft-1 | Public comment closed 10 November 2026, with no dispositions or draft-2 as of 24 November (IAB Tech Lab announcement of 23 October 2026; the pinned repo still shows the original 22 October date, see [SOURCE_REVIEW](docs/SOURCE_REVIEW.md) A-1); no schema, no defined operations | Anything, including whether per-field mutability survives |

## Rules

1. **Stable core first.** Build the proposal lifecycle on AdCP 3.2's stable surfaces (`request_proposals`, `refine_proposals`, `accept_proposal`, `decline_proposals`). Treat 3.3 additions (hold policy, terms-only finalize, `list_proposals`) as optional, capability-gated features, each behind a declared flag. Definition pins were never one of them. In 3.3.0-beta.0 and beta.1 they were required on new-buy and amendment proposals whenever a purchase carried a covered reference, and no local flag could waive that (D-01). Upstream withdrew them from 3.3 at beta.2 and plans them for 4.0 (adcp#8537); v3.3.0-rc.3 has none. v0.1 sessions are 3.2 only, and a proposal that carries pins is still inspection-only. The 3.3 reference is pinned at v3.3.0-rc.3 (D-65); negotiating 3.3 sessions is later work. `list_proposals` is not in AdCP 3.2; it is experimental in 3.3 (feature id `media_buy.open_opportunities`) and stays behind the 3.3 capability check. AdCP 3.2 has no general proposal-listing operation. Accepted proposal snapshots are available through `get_media_buys`. Finalize keeps the same version split: in 3.2 it creates an inventory hold, and terms-only commitment is a separately negotiated 3.3 feature.
2. **Pin exact commits, never branches.** `handoff/sources.lock.json` is the baseline. Changing a pin is its own reviewed change, with recomputed hashes, a note on what changed semantically, and a full conformance run.
3. **Version four things independently:** the source spec commit, the transport/SDK, the bridge profile, and the implementation release. A change in any one reruns the relevant suite.
4. **Don't over-invest in contested draft fields.** OpenProposal's open questions (per-field mutability, `catalog_ref`, the `environments` enum, the format registry) may change. Map them behind the profile layer so a draft-2 change touches one module.
5. **Every claim carries its evidence level:** fixture, upstream-local test, partner sandbox, or live. A beta-backed result is labelled as one.
6. **Plan for a rebaseline after 10 November.** Expect OpenProposal dispositions or a draft-2, and possibly AdCP 3.3 changes. Re-check before any public release. Done 12 November 2026 (SOURCE_REVIEW §8, D-64), and again on 24 November 2026 with the 3.3 re-pin to v3.3.0-rc.3 (§9, D-65).
7. **Never reinterpret an accepted offer under a newer mapping.** Keep old profiles supported until a documented deprecation.
