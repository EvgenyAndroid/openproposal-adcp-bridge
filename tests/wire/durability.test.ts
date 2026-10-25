// Phase 3 transaction and fault gates (build prompt §7): a durable PGlite store, the outbox, crashes at each point of
// the dispatch path, timeouts, the full reconciliation chain, the operator path and roles. Every result is fixture
// evidence: the seller is our separately written fixture, with simulated effects.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { AdcpClient, adcpError, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller, type FixtureSellerConfig } from "@nfa-op-adcp/fixture-seller";
import { MemoryStore, PgStore, startBridgeApi, type BridgeApiConfig, type SellerClient, type Store } from "@nfa-op-adcp/gateway";
import { CTX, GOLDEN_YAML, NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const SELLER_ID = "reg:fixture-native-seller";
const CLIENT_YAML = GOLDEN_YAML.replace('seller_id:    "reg:fixture-seller"', `seller_id:    "${SELLER_ID}"`);
const BRIEF = "Business decision-makers, US, Q4 awareness, fixed CPM.";
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Wraps the real MCP client: loses the next response of a tool after it reached the seller, or answers late. */
class FaultyClient implements SellerClient {
  readonly inner: AdcpClient;
  lose = new Set<string>();
  delayMs = 0;
  /** Answer the next call of a tool with this body instead of reaching the seller. */
  answer = new Map<string, Record<string, unknown>>();
  constructor(inner: AdcpClient) { this.inner = inner; }
  async call(tool: string, args: Record<string, unknown>) {
    const canned = this.answer.get(tool);
    if (canned) { this.answer.delete(tool); return canned; }
    const res = await this.inner.call(tool, args);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.lose.delete(tool)) throw new Error(`simulated response loss after ${tool} reached the seller`);
    return res;
  }
}

async function setup(sellerCfg: Partial<FixtureSellerConfig> = {}, opts: { durable?: boolean; timeoutMs?: number } = {}) {
  const sellerToken = randomUUID(), buyer = randomUUID(), sellerRole = randomUUID(), operator = randomUUID();
  const clock = { now: CTX.evaluated_at };
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } }, ...sellerCfg });
  const sellerSrv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const client = new FaultyClient(await new AdcpClient(sellerSrv.url, sellerToken, SCHEMAS).connect());
  const caps = (await client.call("get_adcp_capabilities", {})) as any;
  const dataDir = opts.durable ? mkdtempSync(join(tmpdir(), "nfa-op-adcp-pg-")) : "";
  if (dataDir) dirs.push(dataDir);
  const openStore = async (): Promise<Store> => (dataDir ? PgStore.open(dataDir) : new MemoryStore());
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
      product_catalog: { native_news_display: { pricing_option_id: "native_cpm_usd", channel: "display", enforces: { properties: ["fixture-native-news"], formats: ["display/300x250"] } } },
      format_map: CTX.format_map,
      seller_capabilities: { adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions, finalize_preserves_terms: true, replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds },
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
    /** Kill the process and start again on the same data directory (durable only). */
    async restart() {
      await api.close();
      await store.close();
      store = await openStore();
      config = cfg(store);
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
const k = (s: string) => `p3-${s}-${"x".repeat(16)}`;
const accept = { command: "accept", expected_revision: 3 };

describe("PgStore (PGlite, no server, no Docker)", () => {
  it("persists across a reopen, refuses a stale revision and claims idempotency atomically", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nfa-op-adcp-pg-"));
    dirs.push(dir);
    let s = await PgStore.open(dir);
    const rec = { bridge_proposal_id: "bp_1", principal: "p", artifact_id: "a", seller_id: "s", revision: 0, snapshots: [], current_proposal_id: "", state: "draft" as const, operations: [] };
    await s.insertProposal(rec);
    assert.equal(await s.replaceProposal({ ...rec, revision: 1 }, 0), true);
    assert.equal(await s.replaceProposal({ ...rec, revision: 2 }, 0), false); // compare-and-swap lost
    assert.deepEqual(await s.claimIdempotency("scope", "f1", "t"), { kind: "new" });
    assert.equal((await s.claimIdempotency("scope", "f1", "t")).kind, "in_flight");
    assert.equal((await s.claimIdempotency("scope", "f2", "t")).kind, "conflict");
    await s.completeIdempotency("scope", 200, { ok: true });
    await s.close();
    s = await PgStore.open(dir);
    assert.equal((await s.getProposal("bp_1"))?.revision, 1);
    assert.deepEqual(await s.claimIdempotency("scope", "f1", "t"), { kind: "replay", status: 200, body: { ok: true } });
    await s.close();
  });
});

describe("crash recovery on a durable store: exactly one effect", { skip: NO_ADCP }, () => {
  for (const point of ["before_dispatch", "after_dispatch", "after_remote_effect"] as const) {
    it(`recovers an accept that crashed ${point.replaceAll("_", " ")}`, async () => {
      const env = await setup({}, { durable: true });
      try {
        const id = await env.committed(point);
        env.config.faults!.crash = point;
        const crashed = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`${point}-accept`));
        assert.equal(crashed.status, 0); // no reply reached the client
        assert.equal(env.buys(), point === "after_remote_effect" ? 1 : 0);
        await env.restart();
        const open = await env.store.openOutbox();
        assert.equal(open.length, 1);
        assert.equal(open[0]!.state, point === "before_dispatch" ? "pending" : "sent");
        const { recovered } = await env.api.recover();
        assert.deepEqual(recovered.map((r) => r.status), ["CONFIRMED"]);
        assert.equal(env.buys(), 1);
        assert.deepEqual(await env.store.openOutbox(), []);
        const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
        assert.equal(read.body.state, "accepted");
        assert.equal(read.body.pending_operation, undefined);
        // The client retries with its key after the crash and gets the settled outcome, with no new seller call.
        const calls = env.client.inner.transcript.length;
        const retry = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`${point}-accept`));
        assert.equal(retry.replayed, true);
        assert.equal(retry.status, 200);
        assert.equal(retry.body.state, "accepted");
        assert.equal(env.client.inner.transcript.length, calls);
        assert.equal(env.buys(), 1);
      } finally {
        await env.close();
      }
    });
  }

  it("after an outage longer than the replay window, checks get_media_buys instead of resending", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("outage");
      env.config.faults!.crash = "after_remote_effect";
      await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("outage-accept"));
      env.clock.now = new Date(Date.parse(CTX.evaluated_at) + 2 * 86400_000).toISOString(); // the declared window is 86 400 s
      await env.restart();
      const accepts = env.client.inner.transcript.filter((e) => e.tool === "accept_proposal").length;
      const { recovered } = await env.api.recover();
      assert.deepEqual(recovered.map((r) => r.status), ["CONFIRMED"]);
      assert.equal(env.client.inner.transcript.filter((e) => e.tool === "accept_proposal").length, accepts); // not resent
      const op = await env.store.getOperation(recovered[0]!.operation_id);
      assert.equal(op?.reconciliation?.[0]?.strategy, "get_media_buys");
      assert.match(String(op?.reconciliation?.[0]?.result), /past the declared replay window/);
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("keeps a client retry in flight until the crashed operation settles", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("inflight");
      env.config.faults!.crash = "after_dispatch";
      await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("inflight-accept"));
      await env.restart();
      const early = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("inflight-accept"));
      assert.equal(early.status, 409);
      assert.equal(early.body.error.code, "bridge.idempotency_in_flight");
      const other = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "decline", expected_revision: 3, reason: "timing" }, k("inflight-decline"));
      assert.equal(other.body.error.code, "bridge.outcome_unknown");
      await env.api.recover();
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });
});

describe("timeouts and the reconciliation chain", { skip: NO_ADCP }, () => {
  it("treats a late answer as unknown, then reconciles by exact replay", async () => {
    const env = await setup({}, { timeoutMs: 40 });
    try {
      const id = await env.committed("timeout");
      env.client.delayMs = 150;
      const late = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("timeout-accept"));
      env.client.delayMs = 0;
      assert.equal(late.status, 502);
      assert.equal(late.body.operation.status, "OUTCOME_UNKNOWN");
      assert.match(late.body.operation.response.transport_error, /no answer within 40 ms/);
      const rec = await env.call("POST", `/bridge/v1/operations/${late.body.operation.operation_id}/reconcile`, {}, k("timeout-rec"));
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.equal(rec.body.replayed_by_seller, true);
      assert.equal(rec.body.state, "accepted");
      assert.equal(rec.body.operation.reconciliation[0].strategy, "exact_replay");
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("keeps a transient or in-flight answer to a replay unknown, never a rejection (security.mdx rule 9)", async () => {
    const env = await setup();
    try {
      const id = await env.committed("transient");
      env.client.lose.add("accept_proposal");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("transient-accept"));
      const opId = lost.body.operation.operation_id;
      env.client.answer.set("accept_proposal", adcpError("IDEMPOTENCY_IN_FLIGHT", "The first request is still executing.", "transient"));
      const busy = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec1"));
      assert.equal(busy.status, 502);
      assert.equal(busy.body.operation.status, "OUTCOME_UNKNOWN");
      env.client.answer.set("accept_proposal", adcpError("SERVICE_UNAVAILABLE", "Try again.", "transient"));
      assert.equal((await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec2"))).body.operation.status, "OUTCOME_UNKNOWN");
      const done = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec3"));
      assert.equal(done.status, 200);
      assert.equal(done.body.state, "accepted");
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("polls get_task_status for a submitted accept", async () => {
    const env = await setup({ async_accept: true, polls_until_complete: 2 });
    try {
      const id = await env.committed("async");
      const sub = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("async-accept"));
      assert.equal(sub.status, 202);
      assert.equal(sub.body.operation.status, "RECONCILING");
      const taskId = sub.body.operation.task_id;
      assert.ok(taskId);
      const opId = sub.body.operation.operation_id;
      const first = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("async-rec1"));
      assert.equal(first.status, 202);
      assert.equal(first.body.operation.reconciliation.at(-1).result, "working");
      const second = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("async-rec2"));
      assert.equal(second.status, 200, JSON.stringify(second.body));
      assert.equal(second.body.state, "accepted");
      assert.deepEqual(second.body.operation.post_condition_failures, []);
      assert.ok(env.client.inner.transcript.filter((e) => e.tool === "get_task_status").every((e) => e.response_schema_valid));
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("past the replay window, finds the accept with get_media_buys", async () => {
    const env = await setup();
    try {
      const id = await env.committed("expired");
      env.client.lose.add("accept_proposal");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("expired-accept"));
      assert.equal(lost.body.operation.status, "OUTCOME_UNKNOWN");
      env.seller.expireReplays();
      const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("expired-rec"));
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.deepEqual(rec.body.operation.reconciliation.map((r: any) => r.strategy), ["get_media_buys"]);
      assert.equal(rec.body.state, "accepted");
      assert.ok(env.client.inner.transcript.some((e) => e.tool === "accept_proposal" && e.response.adcp_error && (e.response.adcp_error as any).code === "IDEMPOTENCY_EXPIRED"));
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("sends what cannot be determined to manual review, and lets an operator resolve it", async () => {
    const env = await setup();
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("review-create"));
      const id = created.body.bridge_proposal_id;
      env.client.lose.add("refine_proposals");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("review-revise"));
      const opId = lost.body.operation.operation_id;
      env.seller.expireReplays();
      const rec = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("review-rec"));
      assert.equal(rec.status, 503);
      assert.equal(rec.body.operation.status, "MANUAL_REVIEW_REQUIRED");

      const queue = await env.call("GET", "/bridge/v1/operator/operations", undefined, undefined, env.tokens.operator);
      assert.ok(queue.body.operations.some((o: any) => o.operation_id === opId));
      const buyerTry = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed", evidence: "x" }, k("review-buyer"));
      assert.equal(buyerTry.status, 403);
      const bad = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed" }, k("review-bad"), env.tokens.operator);
      assert.equal(bad.body.error.code, "bridge.resolution_invalid");
      const ok = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed", evidence: "seller desk confirmed the revision by phone (synthetic)" }, k("review-ok"), env.tokens.operator);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.operation.status, "RESOLVED_BY_OPERATOR");
      const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
      assert.equal(read.body.pending_operation, undefined);
      assert.equal(read.body.revision, 1); // no seller snapshot, so no advance
      const retry = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("review-revise"));
      assert.equal(retry.body.error.code, "bridge.resolved_by_operator");
    } finally {
      await env.close();
    }
  });
});

describe("roles (rules 42, 45)", { skip: NO_ADCP }, () => {
  it("lets only a seller submit seller_rate or floor, and keeps operator routes to operators", async () => {
    const env = await setup();
    try {
      const withRate = CLIENT_YAML.replace(/(\n(\s*)agreed_rate:[^\n]*)/, "$1\n$2seller_rate: 9.5\n$2floor: 8");
      assert.notEqual(withRate, CLIENT_YAML);
      const asBuyer = await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: withRate });
      assert.equal(asBuyer.status, 422, JSON.stringify(asBuyer.body));
      assert.equal(asBuyer.body.error.code, "bridge.field_not_permitted");
      assert.deepEqual(asBuyer.body.error.fields.map((f: any) => f.rule).sort(), ["42", "45"]);
      assert.equal(JSON.stringify(asBuyer.body).includes("9.5"), false); // the value itself is never echoed
      const asSeller = await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: withRate }, undefined, env.tokens.seller);
      assert.equal(asSeller.status, 201, JSON.stringify(asSeller.body));
      const sellerCreate = await env.call("POST", "/bridge/v1/proposals", { artifact_id: asSeller.body.artifact_id, brief: BRIEF }, k("role-create"), env.tokens.seller);
      assert.equal(sellerCreate.status, 403);
      assert.equal((await env.call("GET", "/bridge/v1/operator/operations")).status, 403);
      assert.equal((await env.call("POST", "/bridge/v1/operator/recover", {})).status, 403);
      const caps = await env.call("GET", "/bridge/v1/capabilities");
      assert.deepEqual(caps.body.roles, ["buyer", "seller", "operator"]);
    } finally {
      await env.close();
    }
  });
});
