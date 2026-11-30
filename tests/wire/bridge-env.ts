// Shared Direction B environment for the durability and review-regression tests: the fixture seller over real MCP,
// the Bridge API over real HTTP, an optional durable PGlite store, and fault hooks. Evidence: fixture.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller, type FixtureSellerConfig } from "@nfa-op-adcp/fixture-seller";
import { MemoryStore, PgStore, startBridgeApi, type BridgeApiConfig, type SellerClient, type Store } from "@nfa-op-adcp/gateway";
import { CTX, GOLDEN_YAML, SCHEMAS } from "../core/helpers.ts";

export const SELLER_ID = "reg:fixture-native-seller";
/**
 * The Direction B client artifact: the golden offer, coherent with the native seller's verified catalog (its property and
 * its fixed CPM), so the preview supports it (R3-01: execution now passes the same gate as the preview).
 */
export const CLIENT_YAML = GOLDEN_YAML.replace('seller_id:    "reg:fixture-seller"', `seller_id:    "${SELLER_ID}"`)
  .replaceAll("fixture-news", "fixture-native-news").replaceAll("24.00", "22.00");
export const BRIEF = "Business decision-makers, US, Q4 awareness, fixed CPM.";
export const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Wraps the real MCP client: loses the next response of a tool after it reached the seller, or answers late. */
export class FaultyClient implements SellerClient {
  readonly inner: AdcpClient;
  lose = new Set<string>();
  delayMs = 0;
  /** Answer the next call of a tool with this body instead of reaching the seller. */
  answer = new Map<string, Record<string, unknown>>();
  /** Rewrite the next answer of a tool after it reached the seller (a seller returning tampered terms). */
  transform = new Map<string, (r: Record<string, any>) => Record<string, unknown>>();
  constructor(inner: AdcpClient) { this.inner = inner; }
  async call(tool: string, args: Record<string, unknown>) {
    const canned = this.answer.get(tool);
    if (canned) { this.answer.delete(tool); return canned; }
    const res = await this.inner.call(tool, args);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.lose.delete(tool)) throw new Error(`simulated response loss after ${tool} reached the seller`);
    const tf = this.transform.get(tool);
    if (tf) { this.transform.delete(tool); return tf(structuredClone(res)); }
    return res;
  }
}

export async function setup(sellerCfg: Partial<FixtureSellerConfig> = {}, opts: { durable?: boolean; timeoutMs?: number; wrapStore?: (s: Store) => Store; sellerTerms?: "spend_only" | "budget_and_impressions"; purchaseFormats?: "explicit" | "by_product" } = {}) {
  const sellerToken = randomUUID(), buyer = randomUUID(), sellerRole = randomUUID(), operator = randomUUID();
  const clock = { now: CTX.evaluated_at };
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } }, ...sellerCfg });
  const sellerSrv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const client = new FaultyClient(await new AdcpClient(sellerSrv.url, sellerToken, SCHEMAS).connect());
  const caps = (await client.call("get_adcp_capabilities", {})) as any;
  const dataDir = opts.durable ? mkdtempSync(join(tmpdir(), "nfa-op-adcp-pg-")) : "";
  if (dataDir) dirs.push(dataDir);
  const openStore = async (): Promise<Store> => { const s: Store = dataDir ? await PgStore.open(dataDir) : new MemoryStore(); return opts.wrapStore ? opts.wrapStore(s) : s; };
  const cfg = (store: Store): BridgeApiConfig => ({
    now: () => clock.now, store, dispatch_timeout_ms: opts.timeoutMs, faults: {},
    tokens: new Map([[buyer, "buyer-agent"], [sellerRole, "seller-desk"], [operator, "ops"]]),
    principals: {
      "buyer-agent": { role: "buyer", account: { account_id: "fixture_account_1" }, brand: { domain: "fixture-brand.example" } },
      "seller-desk": { role: "seller" },
      ops: { role: "operator" },
    },
    seller: { seller_id: SELLER_ID, endpoint: sellerSrv.url, client },
    context: {
      connector_revision: "fixture-native-connector@0.2.0 (synthetic)",
      identity_map: { [SELLER_ID]: { adcp_endpoint: sellerSrv.url, seller_name: "Fixture Native Seller (synthetic)" } },
      product_catalog: { native_news_display: { pricing_option_id: "native_cpm_usd", channel: "display", ...(opts.sellerTerms === "budget_and_impressions" ? { delivery_type: "non_guaranteed" as const } : {}), enforces: { properties: ["fixture-native-news"], formats: ["display/300x250"] } } },
      ...(opts.sellerTerms ? { seller_terms: opts.sellerTerms } : {}),
      ...(opts.purchaseFormats ? { purchase_formats: opts.purchaseFormats } : {}),
      format_map: CTX.format_map,
      // D-68: the version is what the seller answered, not an assumption.
      seller_capabilities: { adcp_version: caps.adcp_version, lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions, finalize_preserves_terms: true, replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds },
    },
  });
  let store = await openStore();
  let config = cfg(store);
  let api = await startBridgeApi(config);
  const call = async (method: string, path: string, body?: unknown, key?: string, token = buyer) => {
    try {
      const res = await fetch(api.url + path, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, replayed: res.headers.get("idempotent-replayed") === "true", body: (await res.json()) as any };
    } catch {
      return { status: 0, replayed: false, body: null as any }; // the connection died: no reply
    }
  };
  const env = {
    seller, client, call, clock, tokens: { buyer, seller: sellerRole, operator },
    get api() { return api.api; },
    get config() { return config; },
    get store() { return store; },
    /** Kill the process and start again on the same data directory (durable only), optionally reconfigured. */
    async restart(context: Partial<BridgeApiConfig["context"]> = {}) {
      await api.close();
      await store.close();
      store = await openStore();
      config = cfg(store);
      Object.assign(config.context, context);
      api = await startBridgeApi(config);
    },
    buys: () => seller.effects.filter((e) => e.kind === "simulated_media_buy").length,
    async committed(tag: string) {
      const artifact = (await call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const created = await call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`${tag}-create`));
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.bridge_proposal_id as string;
      assert.equal((await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k(`${tag}-revise`))).status, 200);
      assert.equal((await call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, k(`${tag}-finalize`))).status, 200);
      return id;
    },
    async close() { await api.close(); await store.close(); await client.inner.close(); await sellerSrv.close(); },
  };
  return env;
}
export const k = (s: string) => `p3-${s}-${"x".repeat(16)}`;
