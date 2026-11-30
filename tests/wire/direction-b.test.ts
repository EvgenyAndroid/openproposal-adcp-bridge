// Direction B over real wires: a Bridge Profile client -> HTTP Bridge API -> MCP -> the separately implemented native
// fixture seller. Evidence: fixture (simulated holds and bookings).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { MemoryStore, startBridgeApi } from "@nfa-op-adcp/gateway";
import { CTX, GOLDEN_YAML, NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const SELLER_ID = "reg:fixture-native-seller";
const CLIENT_YAML = GOLDEN_YAML.replace('seller_id:    "reg:fixture-seller"', `seller_id:    "${SELLER_ID}"`)
  .replaceAll("fixture-news", "fixture-native-news").replaceAll("24.00", "22.00"); // coherent with the native seller's catalog and CPM (R3-01)
const BRIEF = "Business decision-makers, US, Q4 awareness, fixed CPM.";

async function setup(flight_policy: "exact" | "widen") {
  const sellerToken = randomUUID(), clientToken = randomUUID(), otherToken = randomUUID();
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy, accounts: { "bridge-gateway": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  const sellerSrv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[sellerToken, "bridge-gateway"]]) });
  const client = await new AdcpClient(sellerSrv.url, sellerToken, SCHEMAS).connect();
  const caps = (await client.call("get_adcp_capabilities", {})) as any;
  const api = await startBridgeApi({
    now: () => CTX.evaluated_at, store: new MemoryStore(),
    tokens: new Map([[clientToken, "buyer-agent"], [otherToken, "other-agent"]]),
    principals: {
      "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: { domain: "fixture-brand.example" } },
      "other-agent": { account: { account_id: "fixture_account_2" }, brand: { domain: "other.example" } },
    },
    seller: { seller_id: SELLER_ID, endpoint: sellerSrv.url, client },
    context: {
      connector_revision: "fixture-native-connector@0.1.0 (synthetic)",
      identity_map: { [SELLER_ID]: { adcp_endpoint: sellerSrv.url, seller_name: "Fixture Native Seller (synthetic)" } },
      product_catalog: { native_news_display: { pricing_option_id: "native_cpm_usd", channel: "display", enforces: { properties: ["fixture-native-news"], formats: ["display/300x250"] } } },
      format_map: CTX.format_map,
      seller_capabilities: {
        adcp_version: "3.2", lifecycle_tools: caps.media_buy.lifecycle_tools, supported_dimensions: caps.media_buy.proposal_refinement.supported_dimensions,
        finalize_preserves_terms: true, // connector configuration; every finalize is still checked against the source digest
        replay_ttl_seconds: caps.adcp.idempotency.replay_ttl_seconds,
      },
    },
  });
  const call = async (method: string, path: string, body?: unknown, key?: string, token: string = clientToken) => {
    const res = await fetch(api.url + path, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, replayed: res.headers.get("idempotent-replayed") === "true", body: (await res.json()) as any };
  };
  const ingest = async (yaml: string) => (await call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: yaml })).body.artifact_id as string;
  return { seller, client, call, ingest, otherToken, close: async () => { await api.close(); await client.close(); await sellerSrv.close(); } };
}
const k = (s: string) => `dirb-${s}-${"x".repeat(16)}`;

describe("Direction B: Bridge API to a native AdCP seller", { skip: NO_ADCP }, () => {
  let env: Awaited<ReturnType<typeof setup>>;
  before(async () => { env = await setup("exact"); });
  after(async () => { await env?.close(); });

  it("advertises itself as a project interface over a non-durable store", async () => {
    const r = await env.call("GET", "/bridge/v1/capabilities");
    assert.equal(r.status, 200);
    assert.equal(r.body.store.durable, false);
    assert.deepEqual(r.body.sellers[0].supported_dimensions, ["total_budget", "flight"]);
  });

  it("requests, revises to the client's commitment, finalizes and accepts once", async () => {
    const artifact = await env.ingest(CLIENT_YAML);
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("create"));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.bridge_proposal_id;
    // #6: version is the depth in the stored, checked parent chain, not a has-parent flag.
    assert.equal(created.body.view.projection.proposal.version, 1);

    const rev = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("revise"));
    assert.equal(rev.status, 200, JSON.stringify(rev.body.operation));
    assert.deepEqual(rev.body.operation.post_condition_failures, []);
    const view = rev.body.view.projection;
    assert.equal(view.line_items[0].commitment.amount, 80000);
    assert.equal(view.line_items[0].commitment.flight_start, "2026-11-02T00:00:00-05:00");
    assert.equal(view.line_items[0].commitment.flight_end, "2026-12-21T23:59:59-05:00");
    assert.equal(view.proposal.version, 2);

    const fin = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, k("finalize"));
    assert.equal(fin.status, 200, JSON.stringify(fin.body.operation));
    assert.equal(fin.body.state, "committed");
    assert.equal(fin.body.view.projection.line_items[0].hold_status.state, "held");
    assert.equal(fin.body.view.projection.proposal.version, 3); // draft -> revised -> committed

    const accBody = { command: "accept", expected_revision: 3 };
    const acc = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accBody, k("accept"));
    assert.equal(acc.status, 200, JSON.stringify(acc.body.operation));
    assert.equal(acc.body.state, "accepted");
    assert.equal(acc.body.view.projection.proposal.status, "agreed");
    assert.equal(acc.body.view.projection.proposal.version, 3); // acceptance keeps the committed proposal_id

    const callsBefore = env.client.transcript.length;
    const again = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accBody, k("accept"));
    assert.equal(again.replayed, true);
    assert.deepEqual(again.body, acc.body);
    assert.equal(env.client.transcript.length, callsBefore); // replay makes no seller call
    assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_media_buy").length, 1);

    const conflict = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "decline", expected_revision: 4, reason: "timing" }, k("accept"));
    assert.equal(conflict.body.error.code, "bridge.idempotency_conflict");
    const done = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "decline", expected_revision: 4, reason: "timing" }, k("late-decline"));
    assert.equal(done.body.error.code, "bridge.not_live");
    for (const e of env.client.transcript) assert.ok(e.response_schema_valid, `${e.tool}: ${JSON.stringify(e.response).slice(0, 200)}`);
    // D-14: the seller only ever sees keys derived per provider, never the client's own keys.
    const sent = env.client.transcript.map((e) => e.request.idempotency_key).filter(Boolean);
    assert.ok(sent.length > 0 && sent.every((x) => String(x).startsWith("nfa-op-adcp:") && !String(x).startsWith("dirb-")));
  });

  it("refuses a stale revision and requires an idempotency key", async () => {
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await env.ingest(CLIENT_YAML), brief: BRIEF }, k("create2"));
    const id = created.body.bridge_proposal_id;
    const stale = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 7 }, k("stale"));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "bridge.revision_conflict");
    const noKey = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 });
    assert.equal(noKey.body.error.code, "bridge.idempotency_key_required");
  });

  it("rejects an unenforceable artifact before dispatch: zero seller calls", async () => {
    // A date-only flight fails the source policy (48.d), so even the request is refused before dispatch (R3-01).
    const artifact = await env.ingest(CLIENT_YAML.replace('flight_start:    "2026-11-02T00:00:00-05:00"', 'flight_start:    "2026-11-02"'));
    const before = env.client.transcript.length;
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("create3"));
    assert.equal(created.status, 422);
    assert.equal(created.body.operation.status, "REJECTED_PRE_DISPATCH");
    assert.equal(created.body.operation.dispatched, false);
    assert.equal(created.body.operation.report.pre_dispatch_result, "PRE_MUTATION_UNSUPPORTED");
    assert.ok(created.body.operation.report.blocking_reasons.some((b: any) => b.rule === "48.d"));
    assert.equal(env.client.transcript.length, before);
  });

  it("keeps each caller's proposals and operations private", async () => {
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await env.ingest(CLIENT_YAML), brief: BRIEF }, k("create4"));
    const read = await env.call("GET", `/bridge/v1/proposals/${created.body.bridge_proposal_id}`);
    assert.equal(read.status, 200);
    assert.ok(!("wrapper" in read.body));
    const anon = await env.call("GET", `/bridge/v1/proposals/${created.body.bridge_proposal_id}`, undefined, undefined, "not-a-token");
    assert.equal(anon.status, 401);
    const other = await env.call("GET", `/bridge/v1/proposals/${created.body.bridge_proposal_id}`, undefined, undefined, env.otherToken);
    assert.equal(other.status, 404); // another authenticated caller cannot even confirm it exists
    const otherOp = await env.call("GET", `/bridge/v1/operations/${created.body.operation_id}`, undefined, undefined, env.otherToken);
    assert.equal(otherOp.status, 404);
  });
});

describe("Direction B: a seller that widens the flight", { skip: NO_ADCP }, () => {
  let env: Awaited<ReturnType<typeof setup>>;
  before(async () => { env = await setup("widen"); });
  after(async () => { await env?.close(); });

  it("refuses the successor on its exact-flight post-condition and keeps the revision", async () => {
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await env.ingest(CLIENT_YAML), brief: BRIEF }, k("w-create"));
    const id = created.body.bridge_proposal_id;
    const rev = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("w-revise"));
    assert.equal(rev.status, 422);
    assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED");
    assert.deepEqual(rev.body.operation.post_condition_failures, ["revise.flight_exact"]);
    assert.equal(rev.body.revision, 1);
    const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
    assert.equal(read.body.snapshots.length, 1);
  });
});
