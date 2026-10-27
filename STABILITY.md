# Stability policy: building on a beta and a draft

Both upstreams are moving. As of 25 October 2026:

| Upstream | State | What can change |
|---|---|---|
| AdCP 3.2 | Generally available (stable) | Only through 3.x compatibility rules |
| AdCP 3.3.0-beta.0 | Beta, "development and staging, not production" | Anything; most new proposal surfaces are experimental |
| OpenProposal 3.0 draft-1 | Public comment until 10 November 2026 (IAB Tech Lab announcement of 23 October 2026; the pinned repo still shows the original 22 October date, see [SOURCE_REVIEW](docs/SOURCE_REVIEW.md) A-1); no schema, no defined operations | Anything, including whether per-field mutability survives |

## Rules

1. **Stable core first.** Build the proposal lifecycle on AdCP 3.2's stable surfaces (`request_proposals`, `refine_proposals`, `accept_proposal`, `decline_proposals`). Treat 3.3 additions (hold policy, terms-only finalize, `list_proposals`) as optional, capability-gated features, each behind a declared flag. Definition pins are not one of them. In a session negotiated at 3.3 or later, pins are required on new-buy and amendment proposals whenever a purchase carries a covered reference, and no local flag can waive that (D-01). So the bridge negotiates 3.3 only once it can author and verify every required pin; v0.1 sessions are 3.2 only. `list_proposals` is not in AdCP 3.2; it is experimental in 3.3.0-beta.0 (feature id `media_buy.open_opportunities`) and stays behind the 3.3 capability check. AdCP 3.2 has no general proposal-listing operation. Accepted proposal snapshots are available through `get_media_buys`. Finalize keeps the same version split: in 3.2 it creates an inventory hold, and terms-only commitment is a separately negotiated 3.3 feature.
2. **Pin exact commits, never branches.** `handoff/sources.lock.json` is the baseline. Changing a pin is its own reviewed change, with recomputed hashes, a note on what changed semantically, and a full conformance run.
3. **Version four things independently:** the source spec commit, the transport/SDK, the bridge profile, and the implementation release. A change in any one reruns the relevant suite.
4. **Don't over-invest in contested draft fields.** OpenProposal's open questions (per-field mutability, `catalog_ref`, the `environments` enum, the format registry) may change. Map them behind the profile layer so a draft-2 change touches one module.
5. **Every claim carries its evidence level:** fixture, upstream-local test, partner sandbox, or live. A beta-backed result is labelled as one.
6. **Plan for a rebaseline after 10 November.** Expect OpenProposal dispositions or a draft-2, and possibly AdCP 3.3 changes. Re-check before any public release.
7. **Never reinterpret an accepted offer under a newer mapping.** Keep old profiles supported until a documented deprecation.
