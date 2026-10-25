# IAB agent implementations: adapter integration audit

Checked: 2026-10-25. This is a source inspection and design recommendation, not an executed interoperability test. Full pinned archives were read locally. No agent service was started and no real booking was attempted.

## 1. Decision

Use the seller's typed REST boundary and shared `iab-agentic-primitives` contract as the first IAB implementation integration. Do not base the transaction core on the conversational MCP tools or the separate `agentic-direct` demonstration.

There are two distinct products:

1. An **OpenProposal object ↔ AdCP operations adapter**, which needs its own explicitly named binding profile because OpenProposal does not supply the missing operations binding.
2. An **IAB buyer/seller implementation connector**, which presents or consumes the existing quote, negotiation and booking REST contract. These agents do not currently exchange OpenProposal. Connecting them is additional work, not proof that OpenProposal is natively integrated in AAMP.

An unchanged IAB buyer can call a bridge only if the bridge exposes the actual IAB REST contract the buyer uses. Sharing MCP transport alone does not make its calls compatible with AdCP.

## 2. Source pins and publication dates

| Source | Inspected reference | Commit | Commit date UTC | Release publication |
|---|---|---|---|---|
| `IABTechLab/buyer-agent` | `v2.4.2` | `8a8dc2af1b2941ffa090c0bf11ca96d56583a5af` | 2026-08-17 22:58:03 | 2026-08-18 20:33:09 |
| `IABTechLab/buyer-agent` | default branch snapshot | `47ac319c9b5e8dd230eab7ae4a3c7406bf101d55` | 2026-10-01 10:28:31 | Not a new tagged release |
| `IABTechLab/seller-agent` | `v2.4.2` | `e5b367d2b780aa4d0e03b6363d744ba3adf2b221` | 2026-08-17 22:59:09 | 2026-08-18 20:33:03 |
| `IABTechLab/seller-agent` | default branch snapshot | `ba54aac199e2df42c7dd1bb6b91b291fe2859cf5` | 2026-10-09 12:14:34 | Not a new tagged release |
| `IABTechLab/agentic-direct` | default branch snapshot | `915bda98f4de986aa0bbafe1d64df52fae974e62` | 2026-01-27 22:33:36 | Latest release endpoint returned 404 |
| `IABTechLab/iab-agentic-primitives` | `v0.5.1` dependency | `ee9ea3c1c612b1be6ae00b75e0ab1b81435f62cc` | 2026-08-10 22:46:13 | Dependency tag, explicitly prerelease |

Sources:

- https://github.com/IABTechLab/buyer-agent/releases/tag/v2.4.2 (2026-08-18). Quote: “Paired release with seller-agent v2.4.2.”
- https://github.com/IABTechLab/seller-agent/releases/tag/v2.4.2 (2026-08-18). Quote: “Idempotency is now also enforced”.
- https://github.com/IABTechLab/buyer-agent/commit/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55 (2026-10-01). Quote: “assert the booked price equals the agreed price”.
- https://github.com/IABTechLab/seller-agent/commit/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5 (2026-10-09). Quote: “allowlist a gitleaks false positive on a test idempotency key”.
- https://github.com/IABTechLab/agentic-direct/commit/915bda98f4de986aa0bbafe1d64df52fae974e62 (2026-01-27). Quote: “Add files via upload”.
- https://github.com/IABTechLab/iab-agentic-primitives/blob/ee9ea3c1c612b1be6ae00b75e0ab1b81435f62cc/README.md (snapshot 2026-08-10). Quote: “The spec is the normative artifact”. The same README marks the package prerelease. Its later sentence claiming empty domain modules is stale relative to the actual package usage and should not guide implementation.

Local archives: `sources/buyer-agent`, `sources/seller-agent`, `sources/agentic-direct`, `sources/buyer-agent-main`, `sources/seller-agent-main`. The first two are release baselines; the `-main` siblings contain the exact fixed SHAs above. Do not silently use a moving branch in builds.

## 3. Actual callable surfaces

### Seller REST paths worth implementing or consuming

| Path and method | Actual role | Adapter action and caveat |
|---|---|---|
| `GET /products` | Typed product catalog with pagination/filter inputs | Map discoverable inventory; keep seller namespace and native product ID. |
| `GET /products/{product_id}` | Product detail | Use for selected product and revalidation. |
| `POST /products/avails` | Availability inquiry | Treat as an availability answer, never a reservation. |
| `POST /api/v1/quotes` | Non-binding quote creation | Supply full typed request and idempotency key; preserve quote ID and expiry. |
| `GET /api/v1/quotes/{quote_id}` | Quote read | Expiry can return 410. Do not silently requote on acceptance. |
| `POST /proposals` | Existing implementation's proposal review flow | Not an OpenProposal submission endpoint. It uses the SDK's own `ProposalRequest`; may invoke CrewAI or deterministic fallback and approval gates. |
| `POST /api/v1/negotiations/messages` | Typed price negotiation | Canonical implementation negotiation boundary; preserve quote/proposal/negotiation correlation. |
| `GET /proposals/{proposal_id}/negotiation` | Negotiation history/status | Current branch authenticates and filters internal pricing guardrails. Tag baseline leaks internal fields. |
| `POST /api/v1/deals` | Book a previously issued quote | Commit-like side effect in this reference implementation, not equivalent to actual external media execution. |
| `GET /api/v1/deals/{deal_id}` | Native deal read | Preserve exact seller status; do not turn `proposed` into `active`. |
| `POST /api/v1/orders` | Create persisted order state record | Can link deal/quote IDs; its own action is not inventory allocation. |
| `POST /api/v1/orders/{order_id}/transition` | State-machine transition | Modelled state transitions do not prove ad-server side effects. Exclude from MVP booking translation unless specifically verified. |
| `/api/v1/change-requests` and review/apply routes | Post-booking change workflows | Defer initially; scope mapping needs another contract beyond new buys. |

Pinned source files, snapshot 2026-10-09:

- Products: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/products.py#L39
- Quotes: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/quotes.py#L27. Quote: “Request a non-binding price quote from the seller.”
- Negotiation: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/negotiation.py#L134. Quote: “Canonical negotiation surface”.
- Booking: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/deals.py#L72
- Orders: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/orders.py#L22
- Order behavior: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/services/order_service.py#L29. Quote: “A provided id must already be in storage”.
- Changes: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/change_requests.py#L18

### MCP and A2A are not interchangeable here

The seller mounts Streamable HTTP at `/mcp/` and legacy SSE at `/mcp-sse/sse`. Its MCP `request_quote(product_id, deal_type='PD', impressions=0)` has fewer inputs than the REST request: it fills dates and target CPM with `None`, builds a public buyer context, and calls the service. It is not a drop-in equivalent of the typed buyer-to-seller quote operation. Many MCP tools are operator/admin tools. Never expose them as buyer tools through the bridge.

Source: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/mcp_server.py#L629 (snapshot 2026-10-09). Quote: “Request a non-binding price quote for a product.”

The seller's inbound A2A interface is **not implemented**. Its A2A page explicitly says this; the agent card advertises only `opendirect21`. The presence of an outbound `A2AClient` must not be counted as an inbound seller server.

Sources:

- https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/docs/api/a2a.md (snapshot 2026-10-09). Quote: “Status: designed, not implemented”.
- https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/routers/registry.py#L58 (snapshot 2026-10-09). Quote: “Advertise only protocols with a served inbound surface.”

### Buyer integration seams

`DealsClient` consumes the quote/deal REST routes. `NegotiationClient` consumes `/proposals` and `/api/v1/negotiations/messages`. `OpenDirectClient` consumes `/products` and `/products/avails`; it also contains legacy account/order/line API methods, which must be treated separately from the new Deals API path. `UnifiedClient` wraps MCP and A2A but can convert tool requests into natural-language text in its A2A branch. That is not a deterministic business contract.

The buyer itself serves `/bookings`, `/bookings/{job_id}`, approval routes, product search, reports, events and MCP. That service is a campaign orchestrator, not a generic seller-facing OpenProposal endpoint. Its own API jobs dictionary is in memory; the bridge must own durable transaction state independently.

Sources, snapshot 2026-10-01:

- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/clients/deals_client.py#L159
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/negotiation/client.py#L152
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/clients/opendirect_client.py#L238
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/clients/unified_client.py#L177
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/interfaces/api/main.py#L140. Quote: “In-memory job storage”.

## 4. Contract facts the mapper must preserve

The shared wire contract is `iab-agentic-primitives` v0.5.1. Treat its `spec/` schemas as the normative dependency, and regenerate types from the pinned source. The following shapes were cross-checked against the seller's checked-in OpenAPI document and routes. The OpenAPI description of negotiation context says exactly one context, but the buyer's current source explains that its validator requires at least one and accepts a quote ID alongside a proposal ID. Inspect the pinned validator rather than hard-coding the stale prose.

| Type | Relevant fields or values | Rule for the bridge |
|---|---|---|
| `Money` | strict integer `amount_micros`, currency string | Never run money math through binary float in bridge logic. Preserve currency. |
| `QuoteRequest` | required `idempotency_key`, `product_id`, `deal_type`; optional impressions, flight dates, target CPM, buyer identity, agent URL, rate-card ID, media type, linear-TV parameters, audience plan, consent context | A field accepted by the model may still not be honored by the seller mapper. Verify behavior before advertising support. |
| `QuoteResponse` | `{quote: Quote}` | Do not flatten into the SDK's internal response shape at the public edge. |
| `Quote` | seller quote ID; pricing, terms, optional availability, expiry, buyer tier, seller ID | Non-binding; availability and expiry are not holds. |
| `NegotiationMessage` | required idempotency key and action; proposal/quote/negotiation context; optional expected round, buyer price, buyer identity, rationale | `counter` and `final_offer` need price. Retain all correlations. Reject stale local revision before sending. |
| `NegotiationAction` | `accept`, `counter`, `reject`, `final_offer` | An accepted negotiation is not a booked media buy. |
| `NegotiationStatus` | `active`, `accepted`, `rejected`, `expired` | Retain native negotiation state separately from business order state. |
| `DealBookingRequest` | required `idempotency_key`, `quote_id`; identity, notes, audience plan, consent context | A booking cannot be derived from only a proposal ID. |
| `DealBookingResponse` | `{deal: Deal}`, optional audience-plan snapshot and match summary | Preserve seller-issued deal ID and native status. |
| `QuoteStatus` | `available`, `booked`, `expired`, `declined` | `booked` describes quote consumption, not necessarily active delivery. |
| `DealType` | `PG`, `PD`, `PA` | Do not equate PD/PA with guaranteed inventory. |
| `DealStatus` | proposed, negotiating, accepted, booked, active, makegood_pending, partially_cancelled, completed, rejected, failed, cancelled, expired | Do not collapse into a single accepted boolean. |

Sources:

- https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/docs/api/openapi.json (snapshot 2026-10-09; components/schema records).
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/src/ad_buyer/clients/contract_mappers.py#L468 (snapshot 2026-10-01). Quote: “a proposal-led negotiation can carry the `quote_id`”.

### Supported subset must be narrower than schema acceptance

The seller mapper only lists digital and CTV as supported media types. It converts incoming `Money` to a bare float amount. The quote's internal request builder forwards product, deal type, impressions, dates, target CPM and a subset of buyer identity. It does not forward every optional public schema field. Therefore the bridge must not interpret a successful 200 as proof that all requested constraints were honored. Start with USD, digital inventory, CPM pricing, one product and explicit dates; add any wider support only after trace-based conformance tests.

Source: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/interfaces/api/contract_mappers.py#L61 (snapshot 2026-10-09). Quote: “Conversion happens here and nowhere else.” Inspect especially `SUPPORTED_MEDIA_TYPES`, `quote_request_to_internal`, `deal_booking_request_to_internal` and `_quote_pricing_to_shared`.

A calendar date in this implementation is not automatically an AdCP instant. The adapter profile must specify the time zone and inclusive/exclusive flight boundaries, or reject a translation when the requested times cannot be represented exactly. Do not silently truncate timestamps into dates.

## 5. Booking and execution are separate

In the inspected seller main source, `deal_service.book_deal`:

1. Loads the referenced quote and rejects absent, expired or non-available quotes.
2. Looks for an accepted negotiation attached to that quote and applies its agreed CPM.
3. Validates an audience plan when supplied.
4. Mints a `DEMO-...` deal ID with native status `PROPOSED`.
5. Populates activation instructions and OpenRTB parameters.
6. Marks the quote `booked`, persists the deal and emits an event.

This is demonstrable reference-implementation state mutation. The function does not itself reserve external inventory or prove a campaign is transacting in a DSP. External ad-server/SSP integrations are separate. A demo must label this stage “reference seller booking”; production evidence requires confirmation from the actual seller execution backend and, separately, spend/delivery evidence.

Source: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/src/ad_seller/services/deal_service.py#L250 (snapshot 2026-10-09). Short code quote: `status=DealBookingStatus.PROPOSED`.

No matching hold-acquire/release operation was found in the inspected quote/deal/negotiation paths. A quote's TTL is not a guarantee of held inventory. The adapter must reject `inventory_hold` promises unless a separately configured backend actually implements them. A terms-only path still requires documented authority for binding those terms; it is not safe to manufacture that authority from an SDK quote.

Order creation stores a state-machine record with deal/quote links. A later order-state transition is also not proof that inventory was reserved. The production connector needs a distinct execution acknowledgment carrying the real vendor reference and observed state.

## 6. Required fixes and operational safeguards

Use fixed main SHAs for the compatibility test lane, while retaining tag snapshots to reproduce differences. Do not call these fixes part of a new release: the packages still identify as 2.4.2.

| Upstream change | Date | Why this matters to a bridge |
|---|---|---|
| Buyer #132 attaches seller credentials to booking calls | 2026-09-16 | Prevents authenticated discovery followed by anonymous transaction calls. |
| Buyer #130 closes LLM booking access in research crews | 2026-09-17 | Research must not accidentally mutate bookings. |
| Buyer #133 carries quote ID and checks requoted price in micros | 2026-10-01 | Price equality is mandatory, not just price below budget. |
| Seller #77 requires verified buyer for deal booking | 2026-09-15 | A leaked quote ID must not authorize a different buyer's booking. |
| Seller #95 removes internal negotiation floor/budget from status reads | 2026-09-30 | Do not preserve accidental confidential fields in normalized objects. |
| Seller #96 correlates accepted negotiations to booking quote | 2026-10-01 | Prevents successful negotiation followed by booking at list price. |
| Seller #97 removes floor disclosure in chat/counters | 2026-10-01 | A legal OpenProposal disclosed floor and internal seller floor are different things. |

Exact sources:

- https://github.com/IABTechLab/buyer-agent/commit/788eb94eb1d95b5ceedbe5e39034287d22c3a45d
- https://github.com/IABTechLab/buyer-agent/commit/785aed7d81ef908221b8fb750d8df6280692b1b1
- https://github.com/IABTechLab/buyer-agent/commit/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55
- https://github.com/IABTechLab/seller-agent/commit/cf44c2730036f4c1f0561f368cff21f519f41921
- https://github.com/IABTechLab/seller-agent/commit/c5bbbc7c7820af08034fac71cea4766903057f0d
- https://github.com/IABTechLab/seller-agent/commit/14a69aab795732e62f0a708e15793588856fea52
- https://github.com/IABTechLab/seller-agent/commit/b405a61393fcbb0cbb7627bf4eeda4c983742c5c

These fixes do not remove the bridge's own obligations:

- Persist a tenant, buyer, seller, native quote ID, native proposal ID, native negotiation ID, native deal ID and AdCP proposal lineage together. IDs are not interchangeable.
- Use backend-specific buyer credentials. Never forward an inbound bearer credential to a different issuer or seller. Keep operator credentials out of the data plane.
- Use a durable outbox and operation journal. Current quote/negotiation/deal routes catch storage errors around idempotency lookup/write and continue; this is not a basis for claiming exactly-once execution under failures.
- Serialize mutations per transaction and reconcile timeouts. A timed-out request can have succeeded remotely. Do not issue a fresh idempotency key to “retry.”
- Retain the same outbound operation key and exact payload for a retry; different payload requires an explicit new revision and key.
- Keep bridge revision checks independent of native `round_number`. Static inspection found the field in the public schema but no `message.round_number` check in the inspected negotiation route. Do not depend on an unverified contention guarantee.
- Require per-object ownership at the bridge edge even where native status reads only check authenticated access.
- Treat currency, capability, expiry, consent and executable price as hard constraints. Fail closed on an unsupported required field rather than dropping it.

## 7. Authentication and trust

Seller buyer credentials and operator credentials have separate roles. REST accepts `Authorization: Bearer <api_key>` or `X-Api-Key`. Current booking requires an API-key record, re-verifies buyer tier, and checks quote ownership/tier. Registry trust levels cap pricing visibility; a registry listing is not delegated purchasing authority. The bridge needs a configured mapping from authenticated principals to seller-issued credentials and allowed advertiser/seat identities.

Source: https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/docs/api/authentication.md (snapshot 2026-10-09). Quote: “No control-plane rights.”

Buyer inbound auth now uses operator keys; outbound credentials are per seller. There is no safe “universal API key.” For tests, mint local fixture credentials and restrict the fixture servers to loopback. For a deployed bridge, bind principal, tenant and seller endpoint before any network request; protect outbound fetches from redirects to private networks or unapproved origins.

## 8. `agentic-direct` is a transport demonstration

This separate TypeScript/Express application reads `server/opendirect.json`, generates MCP tools, and runs buyer/seller A2A routes. It uses the A2A JavaScript SDK's request handler and an in-memory task store. MCP is exposed at `/mcp/sse`; A2A is mounted beneath `/a2a/buyer` and `/a2a/seller`, with root and `/jsonrpc` POST routes and standard agent-card discovery.

The current MCP handler **always returns a generated mock response**. The executor uses an LLM to choose tools; it is not an OpenProposal translator and not a production media backend. Its README's advertised OAuth schemes do not establish authentication enforcement. Do not treat an agent card's security declaration as implemented authorization.

Sources, snapshot 2026-01-27:

- https://github.com/IABTechLab/agentic-direct/blob/915bda98f4de986aa0bbafe1d64df52fae974e62/server/src/mcp/mcp-server.ts#L124. Quote: “Generate mock response for demonstration”.
- https://github.com/IABTechLab/agentic-direct/blob/915bda98f4de986aa0bbafe1d64df52fae974e62/server/src/a2a/router.ts#L49
- https://github.com/IABTechLab/agentic-direct/blob/915bda98f4de986aa0bbafe1d64df52fae974e62/server/src/server.ts#L77
- https://github.com/IABTechLab/agentic-direct/blob/915bda98f4de986aa0bbafe1d64df52fae974e62/server/src/a2a/executor.ts

If used at all, use it as an isolated demonstration of transport parsing. Put the bridge's deterministic typed operation handler on a fresh MCP/A2A service. Never route transaction authorization through free text or LLM tool selection.

## 9. Build and test seams

The IAB buyer/seller implementations are Python 3.11+, Pydantic 2, FastAPI, httpx, CrewAI, MCP and uv-locked dependencies. Seller storage supports SQLite plus optional PostgreSQL/Redis; the buyer uses SQLAlchemy and SQLite with optional production backends. Both depend on `iab-agentic-primitives[client]` v0.5.1 from GitHub. Their code is Apache-2.0 licensed.

Sources:

- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/pyproject.toml
- https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/pyproject.toml
- https://github.com/IABTechLab/buyer-agent/blob/47ac319c9b5e8dd230eab7ae4a3c7406bf101d55/LICENSE
- https://github.com/IABTechLab/seller-agent/blob/ba54aac199e2df42c7dd1bb6b91b291fe2859cf5/LICENSE

Agentic Direct is Node 20+ / TypeScript with Express, the MCP SDK, A2A SDK, Zod and OpenAI SDK. Its root `LICENSE.txt` says Apache-2.0 while `server/package.json` says ISC. Record this discrepancy before copying implementation code. A clean implementation using documented interfaces avoids needing that code as a dependency. License observations here are source facts, not legal conclusions.

Use these upstream tests as requirements and comparison fixtures; this audit did not run them:

- Buyer `tests/unit/test_negotiation_quote_correlation.py`: correct quote IDs on moves.
- Buyer `tests/unit/test_orchestrator_negotiation.py`: agreed price versus final price.
- Buyer `tests/unit/test_deals_client.py`: typed wire responses and errors.
- Seller `tests/unit/test_negotiation_quote_correlation.py`: accepted negotiation reaches booked quote, ownership checks.
- Seller `tests/unit/test_negotiation_message_endpoint.py`: actions, idempotency and response envelope.
- Seller `tests/unit/test_deal_booking_endpoints.py`: quote/deal path.
- Seller `tests/unit/test_negotiation_status_disclosure.py`: confidential seller fields filtered.
- Seller `tests/unit/test_trust_tier_verification.py`: no self-asserted privilege gain.
- Seller `tests/unit/test_quote_availability_grounding.py`: availability comes from evidence, not model text.
- Seller `tests/unit/test_rate_card_pricing.py`: configured pricing rules actually drive outputs.

For the bridge's first IAB integration, use `httpx.ASGITransport` against a pinned seller app with an isolated real database and no external provider credentials. Distinguish this from a fully containerized end-to-end run. Tests that mock services or stub broken flow imports are unit integration evidence, not proof of production behavior. Then run a networked fixture lane with the actual REST clients and recorded requests/responses. Keep external provider execution opt-in and separate from all default commands.

## 10. What was not found

- No `OpenProposal`, `open.proposal`, `AdCP` or `adcontextprotocol` text matches were found in the buyer/seller release snapshots, their current main snapshots, or Agentic Direct using a case-insensitive local recursive search.
- No seller inbound A2A implementation was found; the current repository explicitly labels it unimplemented.
- No native OpenProposal operation, hold acquisition/release API, or established bidirectional OpenProposal↔AdCP contract was found in these implementation repositories.
- No measured claim of unchanged IAB buyer ↔ AdCP seller interoperability was established by this audit.
- No running integration, production spend, license clearance or independent certification was performed or established here.

Search scope: the five local full archives listed above; public GitHub release metadata; branch commit metadata; buyer/seller tag-to-main comparisons; the shared contract README and tag metadata. Absence within this bounded search does not prove no private implementation exists.
