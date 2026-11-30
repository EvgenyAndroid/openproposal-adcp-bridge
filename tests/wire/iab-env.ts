// Shared local environment for the IAB facade tests: fixture seller over MCP, BridgeApi's durable path, the facade.
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { BridgeApi, MemoryStore, PgStore, startIabFacade, type BridgeApiConfig, type Store } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, ROOT, SCHEMAS } from "../core/helpers.ts";

export const PRIMITIVES = join(ROOT, "handoff", "reference_sources", "iab-agentic-primitives", "spec", "jsonschema");
export const SKIP = NO_ADCP || (existsSync(PRIMITIVES) ? false : "iab-agentic-primitives checkout not fetched");
const SELLER_ID = "reg:fixture-native-seller";
export const QUOTE = { product_id: "native_news_display", deal_type: "PG", impressions: 1_000_000, flight_start: "2026-11-02", flight_end: "2026-12-21", target_cpm: { amount_micros: 20_000_000, currency: "USD" } };

/**
 * `impressions` (default true): the fixture declares and honours the 3.2.12 impressions refinement dimension, so a PG
 * quote can rest on a seller-contracted volume. `delivery`: the connector-verified delivery type of the product.
 */
export async function setup(durable = false, opts: { impressions?: boolean; delivery?: "guaranteed" | "non_guaranteed" } = {}) {
  const sellerToken = randomUUID(), apiKey = randomUUID();
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", impressions_dimension: opts.impressions ?? true, accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const client = await new AdcpClient(srv.url, sellerToken, SCHEMAS).connect();
  const caps = (await client.call("get_adcp_capabilities", {})) as any;
  const dir = durable ? mkdtempSync(join(tmpdir(), "nfa-iab-")) : "";
  const context = { seller_capabilities: { adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions, finalize_preserves_terms: true, replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds } };
  const faults: NonNullable<BridgeApiConfig["faults"]> = {};
  // The connector's view of the seller: the real MCP client, plus a hook to rewrite the next answer of a tool after
  // it reached the seller (a seller returning terms that differ from what it was asked for).
  const transform = new Map<string, (r: Record<string, any>) => Record<string, unknown>>();
  const seam = {
    async call(tool: string, args: Record<string, unknown>) {
      const r = await client.call(tool, args);
      const f = transform.get(tool);
      if (f) { transform.delete(tool); return f(structuredClone(r)); }
      return r;
    },
  };
  const start = async () => {
    const store: Store = durable ? await PgStore.open(dir) : new MemoryStore();
    const api = new BridgeApi({ now: () => CTX.evaluated_at, store, tokens: new Map(), principals: {}, seller: { seller_id: SELLER_ID, endpoint: srv.url, client: seam }, context: { ...CTX, ...context } as never, faults });
    const facade = await startIabFacade({
      now: () => CTX.evaluated_at, store, api, primitives_schema_dir: PRIMITIVES,
      keys: new Map([[apiKey, { principal: "iab-buyer", account: { account_id: "fixture_account_1" }, brand: { domain: "fixture-brand.example" } }]]),
      seller: { seller_id: SELLER_ID, endpoint: srv.url, organization_id: "fixture-native-seller-org" },
      products: [{ product_id: "native_news_display", name: "Fixture news display (synthetic)", delivery_type: opts.delivery ?? "guaranteed" }], flight_utc_offset: "-05:00", context,
    });
    return { store, api, facade };
  };
  let live = await start();
  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    try {
      const res = await fetch(live.facade.url + path, { method, headers: { "content-type": "application/json", ...(auth ? { "x-api-key": apiKey } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as any };
    } catch {
      return { status: 0, body: null as any };
    }
  };
  return {
    seller, client, call, faults, apiKey, transform,
    get url() { return live.facade.url; },
    get live() { return live; },
    buys: () => seller.effects.filter((e) => e.kind === "simulated_media_buy").length,
    async restart() { await live.facade.close(); await live.store.close(); live = await start(); },
    async close() { await live.facade.close(); await live.store.close(); await client.close(); await srv.close(); if (dir) rmSync(dir, { recursive: true, force: true }); },
  };
}
