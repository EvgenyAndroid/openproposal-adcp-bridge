// Live bridge-to-sandbox pairing run (D-52): the bridge's Direction B, over real MCP, against the owner's sandbox seller
// at sandbox.sell.nofluffadvisory.com, with the connector opted in to budget_and_impressions and, separately (D-61),
// to by_product formats. Sandbox only: nothing
// there delivers or bills. Run by the owner's instruction (27 October 2026). Writes docs/transcripts/sandbox-live.json.
//   OBSERVE_LOG=docs/transcripts/sandbox-live-wire.jsonl node --import ./scripts/wire-observer.mjs scripts/sandbox-pair.ts
// (the observer keeps an independent wire log of every attempt; plain `node scripts/sandbox-pair.ts` also works).
// The bearer is a public sandbox handle (any demo-* key is a sandbox principal on that host); it is not a secret.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdcpClient } from "@nfa-op-adcp/adcp-binding";
import { termsDigest } from "@nfa-op-adcp/core";
import { schemaSet, validationIssues } from "@nfa-op-adcp/core/adcp-schema";
import { MemoryStore, startBridgeApi } from "@nfa-op-adcp/gateway";
import type { BridgeContext } from "@nfa-op-adcp/profile";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCHEMAS = join(ROOT, "reference_sources", "adcp-3-2", "static", "schemas", "source");
if (!existsSync(SCHEMAS)) throw new Error("Fetch the AdCP 3.2.12 checkout first (README, Testing step 1).");
const ENDPOINT = "https://sandbox.sell.nofluffadvisory.com/mcp"; // the owner's sandbox; no other host
const SANDBOX_KEY = "demo-nfa-bridge-pair-v1";
const SELLER_ID = "reg:nofluffadvisory-sandbox";
const BRIEF = "Run of Essays display on nofluffadvisory.com, fixed CPM. Bridge pairing test, sandbox only.";
const BRAND = { domain: "bridge-pairing.example" };
// D-63: the run is evidence for one exact commit, so a tree with uncommitted tracked changes is refused before any call.
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
if (git("status", "--porcelain", "--untracked-files=no")) throw new Error("Commit or discard tracked changes first: the transcript names the exact commit it ran.");
const BRIDGE_COMMIT = git("rev-parse", "HEAD");
const run = randomBytes(4).toString("hex");
const now = () => new Date().toISOString();
const fail = (msg: string): never => { throw new Error(msg); };

const client = await new AdcpClient(ENDPOINT, SANDBOX_KEY, SCHEMAS).connect(); // strict: a schema-invalid request or answer throws
try {
  const caps = (await client.call("get_adcp_capabilities", { adcp_version: "3.2" })) as any;
  if (caps.adcp_version !== "3.2") fail(`the sandbox did not serve 3.2 (${String(caps.adcp_version)})`);

  // Discover the product this seller proposes for the brief (its curation is deterministic per brief).
  const probe = (await client.call("request_proposals", { adcp_version: "3.2", adcp_major_version: 3, idempotency_key: `nfa-pair-probe-${run}`, brief: BRIEF, brand: BRAND })) as any;
  const p0 = probe.proposals?.[0]?.commercial_terms?.purchases?.[0] ?? fail("no draft from the probe");
  const products = ((await client.call("get_products", { adcp_version: "3.2", buying_mode: "brief", brief: BRIEF })) as any).products as any[];
  const product = products.find((p) => p.product_id === p0.product_id) ?? fail(`product ${p0.product_id} is not in get_products`);
  const cpm: number = p0.pricing.fixed_price;
  const formats: string[] = (product.format_ids ?? []).map((f: any) => `display/${String(f.id).replace(/^display_/, "")}`);

  // The client's artifact, coherent with that product: its property, both formats, the seller's CPM, and the
  // commitment the bridge will negotiate to (36 USD, 2-15 November, so 2,000 impressions at 18 USD CPM).
  const amount = "36.00";
  const yaml = `profile: nfa-op-adcp/fixed-cpm-v0.1
proposal:
  proposal_id:  "nofluff-sandbox/bridge-pairing-${run}"
  version:      1
  seller_id:    "${SELLER_ID}"
  seller_name:  "No Fluff Advisory sandbox seller"
  type:         custom
  status:       published
  valid_from:   "2026-10-27T00:00:00Z"
  valid_until:  "2026-11-30T23:59:59Z"
  brief_ref:    "bridge:brief/sandbox-pair"
  description:  "Bridge pairing test against the owner's sandbox seller. Sandbox only; nothing delivers or bills."
line_items:
  - line_item_id: "pairing-display"
    status:       published
    channel:      display
    properties:   { available: [{ id: "nofluffadvisory-com" }], included: ["nofluffadvisory-com"] }
    formats:      { available: ${JSON.stringify(formats)}, included: ${JSON.stringify(formats)} }
    pricing:
      - cost_method:       CPM
        gross_rate:        ${cpm.toFixed(2)}
        agreed_rate:       ${cpm.toFixed(2)}
        price_valid_until: "2026-11-15T23:59:59Z"
        currency:          USD
    commitment_bounds: { min_budget: ${cpm.toFixed(2)}, max_budget: 1000.00 }
    commitment:
      basis:           spend
      amount:          ${amount}
      currency:        USD
      flight_start:    "2026-11-02T00:00:00Z"
      flight_end:      "2026-11-15T23:59:59Z"
      idempotency_key: "bridge-pairing-${run}"
    hold_status:   { hold_available: true, state: none }
    visibility:    named
    transaction_mechanism: { available: ["DIRECT_IO"], included: ["DIRECT_IO"] }
selections: {}
`;
  const formatMap = Object.fromEntries(formats.map((f, i) => [f, product.format_ids[i]]));
  const context: Omit<BridgeContext, "evaluated_at" | "buyer" | "brief_text"> = {
    connector_revision: "nofluff-sandbox-connector@0.1.0",
    seller_terms: "budget_and_impressions",
    purchase_formats: "by_product", // D-61: the sandbox names no per-purchase formats; its product's are verified
    identity_map: { [SELLER_ID]: { adcp_endpoint: ENDPOINT, seller_name: "No Fluff Advisory sandbox seller" } },
    product_catalog: { [product.product_id]: { pricing_option_id: p0.pricing_option_id, channel: "display", delivery_type: product.delivery_type, enforces: { properties: ["nofluffadvisory-com"], formats } } },
    format_map: formatMap,
    seller_capabilities: {
      adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions,
      finalize_preserves_terms: true, // 3.2.12 finalize copies terms; every finalize is still checked against the source digest
      replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds,
    },
  };
  const token = randomBytes(16).toString("hex");
  const api = await startBridgeApi({
    now, store: new MemoryStore(), dispatch_timeout_ms: 30_000, tokens: new Map([[token, "pairing-buyer"]]),
    principals: { "pairing-buyer": { role: "buyer", account: { brand: BRAND, operator: BRAND.domain } as never, brand: BRAND } },
    seller: { seller_id: SELLER_ID, endpoint: ENDPOINT, client }, context,
  });
  type Entry = { method: string; path: string; status: number; body: any };
  const http: Entry[] = [];
  const call = async (method: string, path: string, body?: unknown, key?: string) => {
    const res = await fetch(api.url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const entry: Entry = { method, path, status: res.status, body: await res.json() };
    http.push(entry);
    return entry;
  };
  try {
    const artifact = (await call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: yaml })).body.artifact_id;
    const preview = await call("POST", "/bridge/v1/projections", { artifact_id: artifact, brief: BRIEF });
    if (preview.body.decision === "unsupported") fail(`preview refused: ${JSON.stringify(preview.body.blocking_reasons)}`);
    const created = await call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, `pair-${run}-create`);
    if (created.status !== 201) fail(`create ${created.status}: ${JSON.stringify(created.body).slice(0, 600)}`);
    const id = created.body.bridge_proposal_id;
    for (const [command, revision] of [["revise", 1], ["finalize", 2], ["accept", 3]] as const) {
      const r = await call("POST", `/bridge/v1/proposals/${id}/commands`, { command, expected_revision: revision }, `pair-${run}-${command}`);
      if (r.status !== 200) fail(`${command} ${r.status}: ${JSON.stringify(r.body.operation?.post_condition_failures ?? r.body).slice(0, 600)}`);
    }
    const final = await call("GET", `/bridge/v1/proposals/${id}`);
    // Independent read-back from the seller: the media buy and the accepted snapshot it recorded.
    const accepted = final.body.snapshots.at(-1);
    // Asked by id (the default listing filters on status). Fetched with a lenient client so a non-conformant answer is
    // recorded with its schema issues instead of stopping the run; the bridge itself always uses the strict client.
    const reader = await new AdcpClient(ENDPOINT, SANDBOX_KEY, SCHEMAS, { strict: false }).connect();
    const mediaBuyId = (final.body.operations && http.findLast((e) => e.path.endsWith("/commands"))?.body?.operation?.response?.media_buy_id) as string | undefined;
    const readBackRequest = { adcp_version: "3.2", media_buy_ids: [mediaBuyId] }; // recorded exactly as sent
    const readBack = (await reader.call("get_media_buys", readBackRequest)) as any;
    await reader.close();
    const readBackIssues = validationIssues(schemaSet(SCHEMAS).validator("/schemas/media-buy/get-media-buys-response.json"), readBack);
    const buy = (readBack.media_buys ?? []).find((b: any) => b.accepted_proposal_id === accepted.proposal_id);
    const t = accepted.commercial_terms, pu = t.purchases[0];
    const viewExt = final.body.view?.projection?.line_items?.[0]?.ext?.nfa_op_adcp;
    const checks = {
      state_accepted: final.body.state === "accepted",
      budget_equals_commitment: t.total_budget.amount === Number(amount) && pu.budget === Number(amount),
      impressions_floor: pu.impressions === Math.floor((Number(amount) * 1000) / cpm),
      exact_flight: pu.start_time === "2026-11-02T00:00:00Z" && pu.end_time === "2026-11-15T23:59:59Z",
      cpm_unchanged: pu.pricing.fixed_price === cpm,
      digest_honest: termsDigest(t) === accepted.terms_digest,
      seller_read_back: !!buy && buy.media_buy_id === mediaBuyId && buy.accepted_proposal_terms_digest === accepted.terms_digest,
      read_back_schema_valid: readBackIssues.length === 0,
      every_response_schema_valid: client.transcript.every((e) => e.response_schema_valid),
      // The OpenProposal view must carry the verified seller terms as the declared extension, field by field.
      view_budget: viewExt?.purchase_budget === Number(amount),
      view_impressions: viewExt?.impressions === pu.impressions,
      view_rounding: viewExt?.impressions_rounding === "floor(budget x 1000 / cpm)",
      view_delivery_type: viewExt?.delivery_type === product.delivery_type && product.delivery_type === "non_guaranteed",
    };
    const findings = readBackIssues.length ? [{ tool: "get_media_buys", issues: readBackIssues, effect: "Exact replay can still recover a lost acceptance within the seller's replay window. Past that window, the bridge's strict client refuses this answer, so the read-back fallback cannot confirm the acceptance and it goes to manual review." }] : [];
    console.log(JSON.stringify({ media_buy_id: mediaBuyId, product: product.product_id, checks, view_extension: viewExt ?? null, findings }, null, 1));
    writeFileSync(join(ROOT, "docs", "transcripts", "sandbox-live.json"), JSON.stringify({
      evidence: "owner_sandbox",
      note: "Live run against the owner's sandbox seller (sandbox.sell.nofluffadvisory.com) on the owner's instruction. Sandbox only: nothing delivers or bills. Owner-operated, independently implemented from the bridge; not a third-party partner. The bearer was a public sandbox handle; the Bridge API token was random per run and is not recorded.",
      ran_at: now(), bridge_commit: BRIDGE_COMMIT, endpoint: ENDPOINT, seller_terms: "budget_and_impressions", purchase_formats: "by_product", product: product.product_id, media_buy_id: mediaBuyId, checks, view_extension: viewExt ?? null, findings,
      // D-63: the connector context, fixed for the whole run (catalog and replay TTL included); the seller answers it
      // was sampled from (capabilities, probe draft, get_products) are in seller_wire.
      connector_context: context,
      bridge_api: http, seller_wire: client.transcript, read_back: { request: readBackRequest, response: readBack, schema_issues: readBackIssues },
    }, null, 2) + "\n");
    if (Object.values(checks).some((v) => v !== true)) process.exitCode = 1;
  } finally {
    await api.close();
  }
} finally {
  await client.close();
}
