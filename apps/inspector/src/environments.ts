// Live local environments for the inspector and wire tests: real MCP and HTTP on 127.0.0.1, synthetic sellers, random
// per-run tokens. Nothing here reaches any other host.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdcpClient, startAdcpMcpServer, type WireEntry } from "@nfa-op-adcp/adcp-binding";
import { parseOpYaml } from "@nfa-op-adcp/core";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { MemoryStore, OpBackedSeller, PgStore, startBridgeApi, type BridgeApiConfig, type SellerClient, type Store } from "@nfa-op-adcp/gateway";
import type { BridgeContext, Wrapper } from "@nfa-op-adcp/profile";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const SCHEMAS = join(ROOT, "reference_sources", "adcp-3-2", "static", "schemas", "source");
export const CTX = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "profile", "context.json"), "utf8")) as BridgeContext;
export const GOLDEN_YAML = readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct.yaml"), "utf8");
export const NATIVE_SELLER_ID = "reg:fixture-native-seller";
export const CLIENT_YAML = GOLDEN_YAML.replace('seller_id:    "reg:fixture-seller"', `seller_id:    "${NATIVE_SELLER_ID}"`)
  .replaceAll("fixture-news", "fixture-native-news").replaceAll("24.00", "22.00"); // coherent with the native seller's catalog and CPM (R3-01)
export const BRAND = { domain: "fixture-brand.example" };
const now = () => CTX.evaluated_at;

/**
 * FAULT INJECTION for tests and the inspector only: the seller executes the call, then the response is dropped on the
 * way back, which is the ambiguity reconciliation must resolve. Never used outside a local fixture environment.
 */
export class LossySellerClient implements SellerClient {
  private readonly inner: AdcpClient;
  private readonly lose = new Set<string>();
  readonly lost: WireEntry[] = [];
  constructor(inner: AdcpClient) {
    this.inner = inner;
  }
  loseNextResponse(tool: string) {
    this.lose.add(tool);
  }
  async call(tool: string, args: Record<string, unknown>) {
    const res = await this.inner.call(tool, args);
    if (this.lose.delete(tool)) {
      this.lost.push(this.inner.transcript.at(-1)!);
      throw new Error(`simulated response loss after ${tool} reached the seller`);
    }
    return res;
  }
}

export async function startDirectionA() {
  const token = randomUUID();
  const { buyer: _b, brief_text: _t, evaluated_at: _e, ...context } = CTX;
  const seller = new OpBackedSeller({ now, offer: parseOpYaml(GOLDEN_YAML) as Wrapper, context, accounts: { "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: BRAND } } });
  const srv = await startAdcpMcpServer({ name: "nfa-op-adcp-gateway", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
  const client = await new AdcpClient(srv.url, token, SCHEMAS).connect();
  return { seller, client, url: srv.url, close: async () => { await client.close(); await srv.close(); } };
}

export interface HttpEntry { method: string; path: string; idempotency_key?: string; request?: unknown; status: number; replayed: boolean; body: any }

/** With `data_dir`, the Bridge API runs on a durable PGlite store there and can be killed and restarted. */
export async function startDirectionB(opts: { flight_policy?: "exact" | "widen"; data_dir?: string } = {}) {
  const sellerToken = randomUUID(), clientToken = randomUUID(), otherToken = randomUUID();
  const seller = new FixtureSeller({ now, flight_policy: opts.flight_policy ?? "exact", accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: BRAND.domain } } });
  const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const mcp = await new AdcpClient(srv.url, sellerToken, SCHEMAS).connect();
  const lossy = new LossySellerClient(mcp);
  const caps = (await mcp.call("get_adcp_capabilities", {})) as any;
  const open = async (): Promise<Store> => (opts.data_dir ? PgStore.open(opts.data_dir) : new MemoryStore());
  const faults: NonNullable<BridgeApiConfig["faults"]> = {};
  let store = await open();
  const start = (s: Store) => startBridgeApi({
    now, store: s, faults,
    tokens: new Map([[clientToken, "buyer-agent"], [otherToken, "other-agent"]]),
    principals: {
      "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: BRAND },
      "other-agent": { account: { account_id: "fixture_account_2" }, brand: { domain: "other.example" } },
    },
    seller: { seller_id: NATIVE_SELLER_ID, endpoint: srv.url, client: lossy },
    context: {
      connector_revision: "fixture-native-connector@0.1.0 (synthetic)",
      identity_map: { [NATIVE_SELLER_ID]: { adcp_endpoint: srv.url, seller_name: "Fixture Native Seller (synthetic)" } },
      product_catalog: { native_news_display: { pricing_option_id: "native_cpm_usd", channel: "display", enforces: { properties: ["fixture-native-news"], formats: ["display/300x250"] } } },
      format_map: CTX.format_map,
      seller_capabilities: {
        adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions,
        finalize_preserves_terms: true, // connector configuration; every finalize is still checked against the source digest
        replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds,
      },
    },
  });
  let api = await start(store);
  const http: HttpEntry[] = [];
  const call = async (method: string, path: string, body?: unknown, key?: string, token: string = clientToken) => {
    let entry: HttpEntry;
    try {
      const res = await fetch(api.url + path, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      entry = { method, path, ...(key ? { idempotency_key: key } : {}), ...(body === undefined ? {} : { request: body }), status: res.status, replayed: res.headers.get("idempotent-replayed") === "true", body: await res.json() };
    } catch {
      // The connection died without a reply (a simulated crash).
      entry = { method, path, ...(key ? { idempotency_key: key } : {}), ...(body === undefined ? {} : { request: body }), status: 0, replayed: false, body: null };
    }
    http.push(entry);
    return entry;
  };
  /** Kill the Bridge API process state and start again on the same data directory. */
  const restart = async () => {
    await api.close();
    await store.close();
    store = await open();
    api = await start(store);
  };
  const ingest = async (yaml: string) => (await call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: yaml })).body.artifact_id as string;
  return {
    seller, mcp, lossy, http, call, ingest, otherToken, faults, restart,
    get api() { return api.api; },
    get store() { return store; },
    close: async () => { await api.close(); await store.close(); await mcp.close(); await srv.close(); },
  };
}
