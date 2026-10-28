// D-62 at the IAB facade: an agent_url (registry trust verification the facade does not perform) is refused, typed,
// before any effect; every reply is checked against its iab-agentic-primitives schema before it is sent; and a deal
// that fails its schema after the seller accepted is reported as a recorded booking for an operator, never as nothing
// or as an invalid success, on both stores. Evidence: fixture seller behind the facade.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { QUOTE, SKIP, setup } from "./iab-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const k = () => randomUUID().replaceAll("-", "");
const holds = (env: Env) => env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length;
/** Fault injection: the named schema rejects everything, as if the facade had produced a body that fails it. */
const breakSchema = (env: Env, name: string) => { const v = (env.live.facade.facade as any).validators; const real = v.get(name); v.set(name, () => false); return () => v.set(name, real); };
const envelope = (env: Env, body: unknown) => assert.ok(env.live.facade.facade.valid("ErrorEnvelope", body), JSON.stringify(body));

describe("D-62: agent_url is refused, not ignored", { skip: SKIP }, () => {
  it("a quote naming an agent_url is refused with a typed 400 before any seller call; null and empty keep the flow", async () => {
    const env = await setup();
    try {
      const body = { idempotency_key: k(), ...QUOTE, agent_url: "https://buyer.example/a2a" };
      assert.ok(env.live.facade.facade.valid("QuoteRequest", body));
      const r = await env.call("POST", "/api/v1/quotes", body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      envelope(env, r.body);
      assert.equal(r.body.detail.error, "unsupported_capability");
      assert.deepEqual(r.body.detail.unsupported.map((u: any) => [u.capability, u.path]), [["agent_url", "$.agent_url"]]);
      assert.equal(env.client.transcript.filter((x) => x.tool === "request_proposals").length, 0, "no seller call");
      for (const agent_url of [null, ""]) {
        const ok = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE, agent_url });
        assert.equal(ok.status, 200, `${JSON.stringify(agent_url)}: ${JSON.stringify(ok.body)}`);
      }
    } finally { await env.close(); }
  });
});

describe("D-62: replies are checked against their schemas before they are sent", { skip: SKIP }, () => {
  it("a quote reply that fails QuoteResponse is replaced by a typed 500; nothing is held or booked; a retry agrees", async () => {
    const env = await setup();
    try {
      const restore = breakSchema(env, "QuoteResponse");
      const req = { idempotency_key: k(), ...QUOTE };
      const r = await env.call("POST", "/api/v1/quotes", req);
      assert.equal(r.status, 500, JSON.stringify(r.body));
      envelope(env, r.body);
      assert.equal(r.body.detail.error, "internal");
      assert.match(r.body.detail.message, /QuoteResponse schema, so it was not sent\. Nothing was booked\./);
      assert.equal(holds(env), 0);
      assert.equal(env.buys(), 0);
      assert.deepEqual((await env.call("POST", "/api/v1/quotes", req)).body, r.body);
      restore();
      const fixed = await env.call("POST", "/api/v1/quotes", req);
      assert.equal(fixed.status, 200, "the stored quote itself was never changed");
      assert.ok(env.live.facade.facade.valid("QuoteResponse", fixed.body));
    } finally { await env.close(); }
  });
});

describe("D-62 follow-ups: the booked-but-invalid reply comes from the record alone", { skip: SKIP }, () => {
  const book = async (env: Env) => {
    const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    return q.body.quote.quote_id as string;
  };
  const flag = async (env: Env, id: string) => ((await env.live.store.getProposal(id))!.ext!.iab as any).response_invalid;

  it("D62-01: a failed operator-flag write does not change the reply; the retry agrees and writes the flag", async () => {
    const env = await setup();
    try {
      const id = await book(env), dealId = `dl_${id.slice(3)}`;
      const store = (env.live.facade.facade as any).cfg.store, real = store.mergeExtIfAbsent;
      let failed = 0;
      store.mergeExtIfAbsent = function (qid: string, ns: string, guard: string, fields: unknown) {
        if (guard === "response_invalid" && failed++ === 0) return Promise.reject(new Error("store unavailable"));
        return real.call(this, qid, ns, guard, fields);
      };
      breakSchema(env, "DealBookingResponse");
      const a = { idempotency_key: k(), quote_id: id };
      const first = await env.call("POST", "/api/v1/deals", a);
      assert.equal(failed, 1, "the flag write was attempted and failed");
      assert.equal(first.status, 500);
      assert.match(first.body.detail.message, new RegExp(`media buy \\S+ .*deal ${dealId}.*Do not book this quote again`));
      assert.equal(await flag(env, id), undefined);
      const retry = await env.call("POST", "/api/v1/deals", a);
      assert.deepEqual([retry.status, retry.body], [first.status, first.body], "a same-key retry returns the same answer");
      assert.equal((await flag(env, id))?.schema, "DealBookingResponse", "and the retry wrote the flag");
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("D62-02: the reply and the flag name the booked quote, not IDs read from the rejected body", async () => {
    const env = await setup();
    try {
      const id = await book(env), other = await book(env), dealId = `dl_${id.slice(3)}`;
      const ok = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: id });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const media = String(ok.body.x_nfa_op_adcp.media_buy_id);
      // The rejected body names another quote's deal and a media buy the seller never returned.
      (env.live.facade.facade as any).validators.set("DealBookingResponse", (b: any) => {
        b.deal.deal_id = `dl_${other.slice(3)}`;
        b.x_nfa_op_adcp.media_buy_id = "mb_not_the_seller";
        return false;
      });
      const r = await env.call("GET", `/api/v1/deals/${dealId}`);
      assert.equal(r.status, 500);
      assert.ok(r.body.detail.message.includes(`media buy ${media} `) && r.body.detail.message.includes(`deal ${dealId},`), r.body.detail.message);
      assert.ok(!r.body.detail.message.includes("mb_not_the_seller"));
      assert.equal((await flag(env, id))?.schema, "DealBookingResponse", "the booked quote is flagged");
      assert.equal(await flag(env, other), undefined, "the quote named in the body is not");
    } finally { await env.close(); }
  });
});

for (const durable of [false, true]) {
  const store = durable ? "PgStore" : "MemoryStore";
  describe(`D-62: a deal that fails its schema after the seller accepted is a recorded booking for review (${store})`, { skip: SKIP }, () => {
    it("the reply names the media buy and deal, the quote stays owned and flagged, replays and GET agree, no second buy", async () => {
      const env = await setup(durable);
      try {
        const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE });
        assert.equal(q.status, 200, JSON.stringify(q.body));
        const id = q.body.quote.quote_id as string, dealId = `dl_${id.slice(3)}`;
        breakSchema(env, "DealBookingResponse");
        const a = { idempotency_key: k(), quote_id: id };
        const booked = await env.call("POST", "/api/v1/deals", a);
        assert.equal(booked.status, 500, JSON.stringify(booked.body));
        envelope(env, booked.body);
        assert.equal(booked.body.detail.error, "internal");
        assert.equal(env.buys(), 1, "the seller accepted: one simulated buy");
        const rec = (await env.live.store.getProposal(id))!;
        const iab = rec.ext!.iab as any;
        assert.equal(rec.state, "accepted");
        assert.ok(String(iab.booking_scope).includes(a.idempotency_key), "the booking key still owns the quote");
        assert.equal(iab.deal.deal.deal_id, dealId, "the deal is recorded");
        assert.ok(iab.response_invalid?.schema === "DealBookingResponse", "flagged for an operator");
        const media = String(iab.deal.x_nfa_op_adcp.media_buy_id);
        assert.match(booked.body.detail.message, new RegExp(`media buy ${media} .*deal ${dealId}.*Do not book this quote again`));
        const check = async () => {
          assert.deepEqual((await env.call("POST", "/api/v1/deals", a)).body, booked.body, "a same-key retry returns the same answer");
          assert.deepEqual((await env.call("GET", `/api/v1/deals/${dealId}`)).body, booked.body, "GET agrees");
          const other = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: id });
          assert.equal(other.status, 409, "another key cannot book it again");
          assert.equal(other.body.detail.error, "contention");
          assert.equal(env.buys(), 1);
        };
        await check();
        if (durable) {
          await env.restart();
          const restore = breakSchema(env, "DealBookingResponse");
          await check();
          restore();
          // With a valid schema again, the recorded deal itself is what every route returns.
          const fixed = await env.call("POST", "/api/v1/deals", a);
          assert.equal(fixed.status, 200);
          assert.deepEqual(fixed.body, iab.deal);
        }
      } finally { await env.close(); }
    });
  });
}
