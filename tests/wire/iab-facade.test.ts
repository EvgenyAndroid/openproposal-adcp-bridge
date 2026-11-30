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
    // #8: the buyer sees before quoting that the PG deal carries no OpenRTB deal id.
    assert.equal(r.body.products[0].ext.nfa_op_adcp.openrtb_deal_id, "not_issued");
    assert.match(r.body.products[0].description, /no OpenRTB deal id is issued/);
  });

  it("quotes PG at the seller's fixed CPM with an exact budget and flight, then books once", async () => {
    const qkey = k();
    const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: qkey, ...QUOTE });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.ok(env.live.facade.facade.valid("QuoteResponse", q.body));
    assert.deepEqual(q.body.quote.pricing.final_cpm, { amount_micros: 22_000_000, currency: "USD" });
    assert.equal(q.body.x_nfa_op_adcp.total_budget, 22000);
    assert.equal(q.body.x_nfa_op_adcp.openrtb_deal_id, "not_issued"); // #8: said at quote time, before booking
    assert.match(q.body.quote.pricing.rationale, /no OpenRTB deal id is issued/);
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

describe("R2-05: a PG quote rests on a seller-contracted impression volume", { skip: SKIP }, () => {
  it("refuses PG, typed, when the seller cannot contract a volume or the product is not guaranteed", async () => {
    for (const opts of [{ impressions: false }, { delivery: "non_guaranteed" as const }]) {
      const env = await setup(false, opts);
      try {
        const r = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
        assert.equal(r.status, 400, JSON.stringify(opts));
        assert.equal(r.body.detail.error, "unsupported_capability");
        assert.equal(env.client.transcript.filter((e) => e.tool !== "get_adcp_capabilities").length, 0);
      } finally { await env.close(); }
    }
  });

  it("quotes the seller's contracted volume and checks it at quote, finalize and acceptance", async () => {
    const env = await setup();
    try {
      const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
      assert.equal(q.status, 200, JSON.stringify(q.body));
      assert.equal(q.body.quote.terms.impressions, 1_000_000);
      assert.equal(q.body.x_nfa_op_adcp.contracted_impressions, 1_000_000);
      const revise = env.client.transcript.find((e) => e.tool === "refine_proposals")!;
      assert.deepEqual((revise.request as any).refinements[0].constraints.impressions, { min: 1_000_000 });
      assert.equal((revise.response as any).results[0].proposals[0].commercial_terms.purchases[0].impressions, 1_000_000);
    } finally { await env.close(); }
  });

  it("a seller that drops or changes the contracted volume cannot produce a quote or a booking", async () => {
    const env = await setup();
    try {
      env.transform.set("refine_proposals", (r) => { delete r.results[0].proposals[0].commercial_terms.purchases[0].impressions; return r; });
      const dropped = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
      assert.equal(dropped.status, 422);
      assert.match(dropped.body.detail.message, /iab\.impressions_exact/);

      const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
      env.transform.set("accept_proposal", (r) => { r.accepted_proposal.commercial_terms.purchases[0].impressions = 10; return r; });
      const d = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: q.body.quote.quote_id });
      assert.notEqual(d.status, 200);
      assert.equal(d.body.detail.error, "contention");
      assert.match(d.body.detail.message, /operator/);
    } finally { await env.close(); }
  });
});

describe("R2-06: quote creation resumes after a crash with its original downstream keys", { skip: SKIP }, () => {
  for (const step of ["request_proposals", "refine_proposals"] as const) {
    it(`a crash after the ${step} remote effect: restart, recover, retry the same key`, async () => {
      const env = await setup(true);
      try {
        const body = { idempotency_key: k(), ...QUOTE };
        const orig = env.client.call.bind(env.client);
        env.client.call = async (tool, args) => { const r = await orig(tool, args); if (tool === step) env.faults.crash = "after_remote_effect"; return r; };
        assert.equal((await env.call("POST", "/api/v1/quotes", body)).status, 0);
        env.client.call = orig;
        await env.restart();
        await env.live.api.recover();
        const retry = await env.call("POST", "/api/v1/quotes", body);
        assert.equal(retry.status, 200, JSON.stringify(retry.body));
        const again = await env.call("POST", "/api/v1/quotes", body);
        assert.deepEqual(again.body, retry.body);
        // Exactly two seller proposals: the draft and the revision. Resumed steps replayed; none ran twice.
        assert.equal(env.seller.effects.filter((e) => e.kind === "proposal_created").length, 2);
        const keys = env.client.transcript.filter((e) => e.tool === step).map((e) => (e.request as any).idempotency_key);
        assert.ok(keys.length >= 1 && new Set(keys).size === 1, `one key per step: ${keys.join(", ")}`);
      } finally { await env.close(); }
    });
  }

  it("concurrent identical quote requests make one logical quote", async () => {
    const env = await setup();
    try {
      const body = { idempotency_key: k(), ...QUOTE };
      const results = await Promise.all([env.call("POST", "/api/v1/quotes", body), env.call("POST", "/api/v1/quotes", body)]);
      const ok = results.filter((r) => r.status === 200);
      assert.ok(ok.length >= 1);
      assert.ok(results.every((r) => r.status === 200 || r.status === 503), JSON.stringify(results.map((r) => r.body)));
      const final = await env.call("POST", "/api/v1/quotes", body);
      for (const r of ok) assert.equal(r.body.quote.quote_id, final.body.quote.quote_id);
      assert.equal(env.seller.effects.filter((e) => e.kind === "proposal_created").length, 2);
    } finally { await env.close(); }
  });
});

describe("R2-03 at the facade: one booking per quote under concurrency", { skip: SKIP }, () => {
  it("two bookings of one quote with different keys: one deal, one media buy", async () => {
    const env = await setup();
    try {
      const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
      const [a, b] = await Promise.all([
        env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: q.body.quote.quote_id }),
        env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: q.body.quote.quote_id }),
      ]);
      assert.deepEqual([a.status, b.status].filter((s) => s === 200).length, 1, JSON.stringify([a.body, b.body]));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });
});
