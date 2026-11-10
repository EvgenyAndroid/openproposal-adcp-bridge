# Third-party notices

This repository's own code is licensed under [Apache-2.0](LICENSE). It distributes source only. It ships no `node_modules`, no compiled bundle and no copy of an upstream repository. The material below belongs to others and keeps its own license.

## Runtime npm packages

`npm ci` installs these from `package-lock.json`. Each package carries its own license file in `node_modules/`.

| Package | Version | License | Used by |
|---|---|---|---|
| [`@electric-sql/pglite`](https://github.com/electric-sql/pglite) | 0.5.8 | Apache-2.0 | `packages/gateway` durable store |
| [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) | 1.32.1 | MIT | `packages/adcp-binding` MCP transport |
| [`ajv`](https://github.com/ajv-validator/ajv) | 8.20.0 | MIT | schema validation |
| [`ajv-formats`](https://github.com/ajv-validator/ajv-formats) | 3.0.1 | MIT | schema validation |
| [`yaml`](https://github.com/eemeli/yaml) | 2.9.1 | ISC | fixture and artifact parsing |
| [`zod`](https://github.com/colinhacks/zod) | 4.6.5 | MIT | peer dependency of the MCP SDK |

PGlite is a WebAssembly build of PostgreSQL. PostgreSQL is distributed under the [PostgreSQL License](https://www.postgresql.org/about/licence/).

The full production tree, 94 packages by name and version (`npm ls --omit=dev --all`), grouped by license:

**MIT** (82): `@hono/node-server@2.1.5`, `@modelcontextprotocol/sdk@1.32.1`, `accepts@2.0.0`, `ajv-formats@3.0.1`, `ajv@8.20.0`, `body-parser@2.4.0`, `bytes@3.1.2`, `call-bind-apply-helpers@1.0.2`, `call-bound@1.0.4`, `content-disposition@2.0.1`, `content-type@1.0.5`, `content-type@2.1.0`, `cookie-signature@1.2.2`, `cookie@0.7.2`, `cors@2.8.6`, `cross-spawn@7.0.6`, `debug@4.4.3`, `depd@2.0.0`, `dunder-proto@1.0.1`, `ee-first@1.1.1`, `encodeurl@2.0.0`, `es-define-property@1.0.1`, `es-errors@1.3.0`, `es-object-atoms@1.1.2`, `escape-html@1.0.3`, `etag@1.8.1`, `eventsource-parser@3.1.1`, `eventsource@3.0.7`, `express-rate-limit@8.7.1`, `express@5.3.0`, `fast-deep-equal@3.1.3`, `finalhandler@2.1.1`, `forwarded@0.2.0`, `fresh@2.0.0`, `function-bind@1.1.2`, `get-intrinsic@1.3.0`, `get-proto@1.0.1`, `gopd@1.2.0`, `has-symbols@1.1.0`, `hasown@2.0.4`, `hono@4.13.14`, `http-errors@2.0.1`, `iconv-lite@0.7.3`, `ip-address@10.7.5`, `ipaddr.js@1.9.1`, `is-promise@4.0.0`, `jose@6.2.13`, `json-schema-traverse@1.0.0`, `math-intrinsics@1.1.0`, `media-typer@1.1.1`, `merge-descriptors@2.0.0`, `mime-db@1.54.0`, `mime-types@3.0.2`, `ms@2.1.3`, `negotiator@1.1.0`, `object-assign@4.1.1`, `object-inspect@1.13.4`, `on-finished@2.4.2`, `parseurl@1.3.3`, `path-key@3.1.1`, `path-to-regexp@8.4.2`, `pkce-challenge@5.0.1`, `proxy-addr@2.0.8`, `range-parser@1.3.0`, `raw-body@3.0.2`, `require-from-string@2.0.2`, `router@2.2.0`, `safer-buffer@2.1.2`, `send@1.2.1`, `serve-static@2.2.1`, `shebang-command@2.0.0`, `shebang-regex@3.0.0`, `side-channel-list@1.0.1`, `side-channel-map@1.0.1`, `side-channel-weakmap@1.0.2`, `side-channel@1.1.1`, `statuses@2.0.2`, `toidentifier@1.0.1`, `type-is@2.1.0`, `unpipe@1.0.0`, `vary@1.1.2`, `zod@4.6.5`

**ISC** (8): `inherits@2.0.4`, `isexe@2.0.0`, `once@1.4.0`, `setprototypeof@1.2.0`, `which@2.0.2`, `wrappy@1.0.2`, `yaml@2.9.1`, `zod-to-json-schema@3.25.2`

**BSD-3-Clause** (2): `fast-uri@3.1.9`, `qs@6.16.1`

**Apache-2.0** (1): `@electric-sql/pglite@0.5.8`

**BSD-2-Clause** (1): `json-schema-typed@8.0.2`

Development only, not needed at runtime: [`typescript`](https://github.com/microsoft/TypeScript) 6.0.3 (Apache-2.0) and [`@types/node`](https://github.com/DefinitelyTyped/DefinitelyTyped) 22.20.5 (MIT).

Optional oracle tooling is installed only on request into the gitignored `.oracle/` and `.oracle-py/` directories, and is not distributed: `@adcp/sdk` 14.0.0-rc.53 with its MCP SDK and `zod` pins (`scripts/oracle/package.json`), and 12 pinned Python wheels (`scripts/oracle_py_setup.py`).

## Upstream specifications and code

The source loader (`handoff/scripts/bootstrap_sources.py`) fetches these at pinned commits into gitignored directories (`handoff/reference_sources/`, `reference_sources/`). The bridge reads them there, for example AdCP and IAB JSON Schemas at test and run time. They are not redistributed here.

| Source | Pinned | License |
|---|---|---|
| [adcontextprotocol/adcp](https://github.com/adcontextprotocol/adcp) | v3.2.7 (`8d1d3244b2`), v3.3.0-beta.0 (`83ce75e5ab`) | Apache-2.0 |
| [IABTechLab/OpenProposal](https://github.com/IABTechLab/OpenProposal) | draft-1 (`44dfaaf618`) | Specification CC BY 3.0; scripts and workflows Apache-2.0 |
| [IABTechLab/iab-agentic-primitives](https://github.com/IABTechLab/iab-agentic-primitives) | v0.5.1 (`ee9ea3c1c6`) | Apache-2.0 |
| [IABTechLab/buyer-agent](https://github.com/IABTechLab/buyer-agent) | `47ac319c9b` | Apache-2.0 |
| [IABTechLab/seller-agent](https://github.com/IABTechLab/seller-agent) | `ba54aac199` | Apache-2.0 |
| [IABTechLab/agentic-direct](https://github.com/IABTechLab/agentic-direct) | `915bda98f4` | Apache-2.0 (root) |
| [IABTechLab/AAMP](https://github.com/IABTechLab/AAMP) | `0f3eaff7a9` | per its LICENSE; audited only |

Full commits and file hashes are in `handoff/sources.lock.json`, `sources.supplement.lock.json` and `docs/SOURCE_REVIEW.md`.

### Material derived from OpenProposal

The OpenProposal Specification by IAB Tech Lab is licensed under the [Creative Commons Attribution 3.0 License](https://creativecommons.org/licenses/by/3.0/). This repository contains material adapted from it at commit `44dfaaf618736219426c311ec997b6d37e94b950`:

- `handoff/openproposal-field-catalog.json`, a field catalog derived from the specification's Appendix A field index;
- the field policy generated from that catalog (`packages/profile/src/field-policy.json`, `docs/field-policy.json`, `docs/FIELD_POLICY.md`);
- field names, object shapes and short quotations in the docs, audits and tests, each cited to its source path.

Changes were made: the catalog restructures the field index as JSON, and the field policy adds this project's mapping decisions. This project is independent. IAB Tech Lab has not reviewed or endorsed it.

### Material derived from AdCP

Tests, fixtures and transcripts contain AdCP message shapes and field names, written to the Apache-2.0 schemas at the pins above. No AdCP schema file is copied into this repository. AgenticAdvertising.org has not reviewed or endorsed this project.

## Trademarks

IAB Tech Lab, OpenProposal, AAMP, AdCP and AgenticAdvertising.org are names or marks of their respective owners. They are used here only to identify the specifications this project implements.
