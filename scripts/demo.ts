// Phase 2 local demo: both directions over real local wires, with transcripts. Nothing leaves 127.0.0.1; every
// seller is a synthetic fixture and every hold or booking is simulated. Run from the repo root: npm run demo
// Writes docs/transcripts/direction-a.json and docs/transcripts/direction-b.json.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { parseOpYaml, plain } from "@nfa-op-adcp/core";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { MemoryStore, OpBackedSeller, startBridgeApi } from "@nfa-op-adcp/gateway";
import type { BridgeContext, Wrapper } from "@nfa-op-adcp/profile";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCHEMAS = join(ROOT, "reference_sources", "adcp-3-2", "static", "schemas", "source");
if (!existsSync(SCHEMAS)) throw new Error("Fetch the AdCP 3.2.12 checkout first (README, Testing step 1).");
const CTX = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "profile", "context.json"), "utf8")) as BridgeContext;
const GOLDEN = readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct.yaml"), "utf8");
const OUT = join(ROOT, "docs", "transcripts");
const now = () => CTX.evaluated_at;
const BRAND = { domain: "fixture-brand.example" };
const key = (s: string) => `demo-${s}-${"0".repeat(16)}`;
const label = { evidence: "fixture", note: "Local demo on 127.0.0.1. Synthetic sellers; every hold and booking is simulated; no real inventory or spend. Tokens were random per run and are not recorded." };

/** The Direction B client artifact, coherent with the native seller's catalog (property) and CPM, so the source-policy gate supports it (R3-01). */
const clientArtifact = (sellerId: string) => GOLDEN.replace('seller_id:    "reg:fixture-seller"', `seller_id:    "${sellerId}"`)
  .replaceAll("fixture-news", "fixture-native-news").replaceAll("24.00", "22.00");

async function directionA() {
  const token = randomUUID();
  const { buyer: _b, brief_text: _t, evaluated_at: _e, ...context } = CTX;
  const seller = new OpBackedSeller({ now, offer: parseOpYaml(GOLDEN) as Wrapper, context, accounts: { "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: BRAND } } });
  const srv = await startAdcpMcpServer({ name: "nfa-op-adcp-gateway", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
  const c = await new AdcpClient(srv.url, token, SCHEMAS).connect();
  const tools = await c.tools();
  await c.call("get_adcp_capabilities", {});
  const req = await c.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("a-req"), brief: "Business decision-makers, US, Q4.", brand: BRAND });
  const draft = (req.proposals as any[])[0];
  const rev = await c.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("a-rev"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: 120000, max: 120000, currency: "USD" } } }] });
  const revised = (rev.results as any[])[0].proposals[0];
  await c.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("a-big"), refinements: [{ proposal_id: revised.proposal_id, action: "revise", constraints: { total_budget: { min: 900000, max: 900000, currency: "USD" } } }] });
  const fin = await c.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("a-fin"), refinements: [{ proposal_id: revised.proposal_id, action: "finalize" }] });
  const committed = (fin.results as any[])[0].proposal;
  const acc = { adcp_version: "3.2", idempotency_key: key("a-acc"), account: { account_id: "fixture_account_1" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest };
  await c.call("accept_proposal", acc);
  await c.call("accept_proposal", acc); // exact retry: replayed, no second booking
  await c.close();
  await srv.close();
  return {
    ...label, direction: "A: AdCP MCP client -> bridge gateway (seller agent) -> OpenProposal-backed fixture seller", tools,
    issued_draft_report: plain(seller.inspect(draft.proposal_id)?.report), hold_receipt: seller.inspect(committed.proposal_id)?.hold,
    effects: seller.effects, wire: c.transcript,
  };
}

async function directionB() {
  const sellerToken = randomUUID(), clientToken = randomUUID();
  const seller = new FixtureSeller({ now, accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const client = await new AdcpClient(srv.url, sellerToken, SCHEMAS).connect();
  const caps = (await client.call("get_adcp_capabilities", {})) as any;
  const sellerId = "reg:fixture-native-seller";
  const api = await startBridgeApi({
    now, store: new MemoryStore(), tokens: new Map([[clientToken, "buyer-agent"]]),
    principals: { "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: BRAND } },
    seller: { seller_id: sellerId, endpoint: srv.url, client },
    context: {
      connector_revision: "fixture-native-connector@0.1.0 (synthetic)",
      identity_map: { [sellerId]: { adcp_endpoint: srv.url, seller_name: "Fixture Native Seller (synthetic)" } },
      product_catalog: { native_news_display: { pricing_option_id: "native_cpm_usd", channel: "display", enforces: { properties: ["fixture-native-news"], formats: ["display/300x250"] } } },
      format_map: CTX.format_map,
      seller_capabilities: { adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions, finalize_preserves_terms: true, replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds },
    },
  });
  const http: { method: string; path: string; idempotency_key?: string; status: number; replayed: boolean; body: unknown }[] = [];
  const call = async (method: string, path: string, body?: unknown, k?: string) => {
    const res = await fetch(api.url + path, { method, headers: { authorization: `Bearer ${clientToken}`, "content-type": "application/json", ...(k ? { "idempotency-key": k } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const out = { method, path, ...(k ? { idempotency_key: k } : {}), status: res.status, replayed: res.headers.get("idempotent-replayed") === "true", body: await res.json() };
    http.push({ ...out, ...(body === undefined ? {} : { request: body }) });
    return out.body as any;
  };
  await call("GET", "/bridge/v1/capabilities");
  const artifact = (await call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: clientArtifact(sellerId) })).artifact_id;
  await call("POST", "/bridge/v1/projections", { artifact_id: artifact });
  const created = await call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: "Business decision-makers, US, Q4 awareness, fixed CPM." }, key("b-create"));
  const id = created.bridge_proposal_id;
  await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, key("b-revise"));
  await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, key("b-finalize"));
  await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "accept", expected_revision: 3 }, key("b-accept"));
  await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "accept", expected_revision: 3 }, key("b-accept")); // replay
  await call("GET", `/bridge/v1/proposals/${id}`);
  await api.close();
  await client.close();
  await srv.close();
  return { ...label, direction: "B: Bridge Profile client -> Bridge API (HTTP) -> bridge -> MCP -> native fixture seller", bridge_api: http, seller_wire: client.transcript, seller_effects: seller.effects };
}

mkdirSync(OUT, { recursive: true });
const a = await directionA();
const b = await directionB();
writeFileSync(join(OUT, "direction-a.json"), JSON.stringify(a, null, 2) + "\n");
writeFileSync(join(OUT, "direction-b.json"), JSON.stringify(b, null, 2) + "\n");
const valid = (w: { response_schema_valid: boolean }[]) => `${w.filter((x) => x.response_schema_valid).length}/${w.length} schema-valid`;
console.log(`Direction A: ${a.wire.length} MCP calls (${valid(a.wire)}); effects: ${a.effects.map((e) => e.kind).join(", ")}`);
console.log(`Direction B: ${b.bridge_api.length} Bridge API calls, ${b.seller_wire.length} MCP calls to the seller (${valid(b.seller_wire)}); seller effects: ${b.seller_effects.map((e) => e.kind).join(", ")}`);
console.log("Transcripts: docs/transcripts/direction-a.json, docs/transcripts/direction-b.json (fixture evidence; nothing real happened)");
