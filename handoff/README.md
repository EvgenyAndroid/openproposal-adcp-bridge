# OpenProposal–AdCP Bridge: proposal and Claude CLI handoff

**Prepared 25 October 2026 for Evgeny Popov / No Fluff Advisory.**

This is a source-reviewed proposal and build package. It is not a finished adapter. The recommendation is a bounded bidirectional bridge with a published compatibility profile. A universal lossless translator and a first-to-market claim are not established by the source evidence.

## Read first

- [PROPOSAL.md](PROPOSAL.md): product, scope, architecture, operation crosswalk, guarantees, delivery plan and launch claims.
- [CLAUDE_BUILD_PROMPT.md](CLAUDE_BUILD_PROMPT.md): detailed instructions to implement and test the local preview.
- [VALIDATION.md](VALIDATION.md): what was actually checked for this handoff and what was not run.
- [SOURCE_MAP.md](SOURCE_MAP.md): exact reading order and source paths.
- [sources.lock.json](sources.lock.json): seven immutable repository pins and SHA-256 hashes for reviewed files.
- [openproposal-field-catalog.json](openproposal-field-catalog.json): all 71 draft field-table rows, with scope, section, type and marker.
- `audits/`: detailed OpenProposal, AdCP and IAB SDK code reviews, architecture and prior art.

## Run with Claude CLI

1. Extract the ZIP into a new folder. Open a terminal in that folder.
2. Confirm Python 3.11+ and Git are installed. The loader uses only Python's standard library and Git.
3. Inspect the planned sources:

   ```sh
   python scripts/bootstrap_sources.py --plan
   ```

4. Fetch the pinned references, then verify them:

   ```sh
   python scripts/bootstrap_sources.py
   python scripts/bootstrap_sources.py --verify
   ```

   Use `python3` if that is your Python command. On Windows, `py -3` also works if it selects Python 3.11 or later. The loader creates `reference_sources/`, uses a sparse AdCP checkout to avoid large unrelated assets, checks exact commits and hashes, and writes `SOURCE_VERIFICATION.json`. It does not install dependencies, run upstream software or make bookings. It refuses to overwrite a non-Git directory, a changed source checkout or a different origin/commit.

5. Start your installed Claude CLI with `claude`. Paste this instruction:

   > Read CLAUDE_BUILD_PROMPT.md in full, then PROPOSAL.md, sources.lock.json, SOURCE_MAP.md, openproposal-field-catalog.json and the audits. Build the described local developer preview in a new sibling op-adcp-bridge directory. Use the pinned reference_sources checkouts. Execute the implementation and validation stages; do not stop at a plan. Preserve unrelated files, record all unsupported semantics, and do not publish or transact with real inventory.

The full prompt is deliberately a file rather than one very long shell argument. It should remain available as context throughout the build. No new Claude CLI flag or API integration is required by this package.

## Source handling

The research loaded actual GitHub source, schemas and tests. It did not just review repository descriptions. The original research workspace is not needed: the supplied loader was exercised against all seven source pins and recreates the reference inputs.

Downloaded source is not included in the ZIP. This keeps the handoff small, avoids copying unrelated assets and preserves upstream Git/licensing context. The loader provides exact source, rather than a hand-edited excerpt. OpenProposal uses its licensed main snapshot, not the published tag's placeholder-license snapshot. Do not silently replace that choice with the tag.

For a single repository, use `--only adcp` or another ID in the lockfile. `--destination PATH` changes the reference directory. Existing checkouts are verified rather than reset. To change a baseline, edit the lock in a separate reviewed change, recompute file hashes, document semantic changes and rerun conformance. A moving branch is not a build baseline.

## Important boundaries

- OpenProposal supplies a draft object model. This project's action API and profile conventions are private extensions until adopted elsewhere.
- IAB buyer/seller REST compatibility is a separate connector, not an automatic consequence of OpenProposal support.
- AdCP terms, idempotency, definition pins, holds, error rules and seller authority must be preserved, not approximated.
- Fixture success, upstream-local tests, partner sandbox and live spend are distinct evidence levels.
- A company already claims a broader AdCP–AAMP bridge. No released OpenProposal-specific bidirectional adapter was found in the documented search, but that does not prove market priority.

The proposal gives a credible route to a useful product without relying on those claims.
