// Direction C (Phase 4, optional): the IAB REST facade over real HTTP, BridgeApi's durable path, real MCP and the
// fixture seller. Responses are validated against the pinned iab-agentic-primitives v0.5.1 JSON Schemas. Evidence: fixture.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { budgetFor, toMicros } from "@nfa-op-adcp/gateway";
import { QUOTE, SKIP, setup } from "./iab-env.ts";

const k = () => randomUUID().replaceAll("-", "");

describe("IAB REST facade (Direction C) over a native AdCP seller", { skip: SKIP }, () => {
  let env: Awaited<ReturnType<typeof setup>>;
  before(async () => { env = await setup(); });
  after(async () => { await env?.close(); });

  it("lists the connector's products in the primitives shape", async () => {
    const r = await env.call("GET", "/products?limit=10&offset=0", undefined, false);
    assert.equal(r.status, 200);
    assert.ok(env.live.facade.facade.valid("ProductListResponse", r.body));
    assert.equal(r.body.products[0].product_id, "native_news_display");
  });

  it("quotes PG at the seller's fixed CPM with an exact budget and flight, then books once", async () => {
    const qkey = k();
    const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: qkey, ...QUOTE });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.ok(env.live.facade.facade.valid("QuoteResponse", q.body));
    assert.deepEqual(q.body.quote.pricing.final_cpm, { amount_micros: 22_000_000, currency: "USD" });
    assert.equal(q.body.x_nfa_op_adcp.total_budget, 22000);
    assert.deepEqual(q.body.x_nfa_op_adcp.flight, { start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" });
    const calls = env.client.transcript.length;
    assert.deepEqual((await env.call("POST", "/api/v1/quotes", { idempotency_key: qkey, ...QUOTE })).body, q.body); // replay
    assert.equal(env.client.transcript.length, calls);
    assert.equal((await env.call("POST", "/api/v1/quotes", { idempotency_key: qkey, ...QUOTE, impressions: 2_000_000 })).body.detail.error, "idempotency_conflict");

    const dkey = k();
    const d = await env.call("POST", "/api/v1/deals", { idempotency_key: dkey, quote_id: q.body.quote.quote_id });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.ok(env.live.facade.facade.valid("DealBookingResponse", d.body));
    assert.equal(d.body.deal.status, "booked");
    assert.equal(d.body.deal.openrtb_params, undefined); // no OpenRTB deal id is invented
    assert.equal(d.body.x_nfa_op_adcp.terms_digest, q.body.x_nfa_op_adcp.terms_digest);
    assert.equal(env.buys(), 1);
    assert.deepEqual((await env.call("POST", "/api/v1/deals", { idempotency_key: dkey, quote_id: q.body.quote.quote_id })).body, d.body);
    const again = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: q.body.quote.quote_id });
    assert.equal(again.status, 409);
    assert.equal(again.body.detail.error, "contention");
    assert.deepEqual((await env.call("GET", `/api/v1/deals/${d.body.deal.deal_id}`)).body, d.body);
    assert.equal(env.buys(), 1);
    for (const e of env.client.transcript) assert.ok(e.response_schema_valid, e.tool);
  });

  it("refuses what it cannot carry, in the primitives error envelope", async () => {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ ...QUOTE, deal_type: "PD" }, 400, "unsupported_capability"],
      [{ ...QUOTE, audience_plan: { plan_id: "ap-1" } }, 400, "unsupported_capability"],
      [{ ...QUOTE, media_type: "ctv" }, 400, "unsupported_capability"],
      [{ ...QUOTE, flight_start: undefined }, 400, "validation"],
      [{ ...QUOTE, impressions: undefined }, 400, "validation"],
      [{ ...QUOTE, product_id: "nope" }, 404, "not_found"],
    ];
    const calls = env.client.transcript.length;
    for (const [body, status, code] of cases) {
      const r = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...body });
      assert.equal(r.status, status, JSON.stringify(body));
      assert.equal(r.body.detail.error, code);
      assert.ok(env.live.facade.facade.valid("ErrorEnvelope", r.body));
    }
    assert.equal(env.client.transcript.length, calls); // refused before any seller call
    assert.deepEqual((await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE, audience_plan: { plan_id: "x" } })).body.detail.unsupported.map((u: any) => u.capability), ["audience_plan"]);
    assert.equal((await env.call("POST", "/api/v1/negotiations/messages", { idempotency_key: k() })).status, 501);
    assert.equal((await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE }, false)).status, 401);
  });

  it("never rounds money: sub-micro CPMs and inexact budgets are refused", () => {
    assert.equal(toMicros(22), 22_000_000n);
    assert.equal(toMicros(22.123456), 22_123_456n);
    assert.equal(toMicros(22.1234567), undefined);
    assert.equal(budgetFor(1_000_000, 22_000_000n), 22000);
    assert.equal(budgetFor(1, 22_000_001n), undefined);
  });
});

describe("IAB facade crash recovery on a durable store", { skip: SKIP }, () => {
  it("a booking that crashed after the seller accepted resumes on the buyer's retry: one media buy", async () => {
    const env = await setup(true);
    try {
      const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
      const body = { idempotency_key: k(), quote_id: q.body.quote.quote_id };
      // The finalize succeeds; the accept reaches the seller and is executed, then the process dies before recording it.
      const origCall = env.client.call.bind(env.client);
      env.client.call = async (tool, args) => { const r = await origCall(tool, args); if (tool === "accept_proposal") env.faults.crash = "after_remote_effect"; return r; };
      const crashed = await env.call("POST", "/api/v1/deals", body);
      env.client.call = origCall;
      assert.equal(crashed.status, 0);
      assert.equal(env.buys(), 1);
      await env.restart();
      const retry = await env.call("POST", "/api/v1/deals", body); // the buyer's transport retry: same key
      assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.equal(retry.body.deal.status, "booked");
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });
});
