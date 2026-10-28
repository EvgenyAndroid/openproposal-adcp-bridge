// R8-10, R8-11, R8-14 at the IAB facade: unverifiable buyer identity is refused before any effect; booking ownership
// and deal materialization are single-winner under forced interleavings (both stores); pagination is validated.
// Evidence: fixture seller behind the facade; barriers wrap the store instance, no timing races.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CTX, ROOT } from "../core/helpers.ts";
import { QUOTE, SKIP, setup } from "./iab-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const k = () => randomUUID().replaceAll("-", "");
const holds = (env: Env) => env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length;
const quote = async (env: Env, extra: Record<string, unknown> = {}) => {
  const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k(), ...QUOTE, ...extra });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  return q.body.quote.quote_id as string;
};
/** Distinct, increasing facade timestamps, so two materializations of one deal can never look alike by accident. */
const tick = (env: Env) => { let t = Date.parse(CTX.evaluated_at); (env.live.facade.facade as any).cfg.now = () => new Date(t += 1000).toISOString(); };

/** Holds the first `n` store calls matching `pred` until all `n` have arrived (the same-read boundary). */
function gather(store: any, method: string, n: number, pred: (args: any[], result: any) => boolean) {
  const real = store[method].bind(store);
  let seen = 0, open!: () => void, entered!: () => void;
  const all = new Promise<void>((r) => { open = r; }), first = new Promise<void>((r) => { entered = r; });
  store[method] = async (...args: any[]) => {
    const result = await real(...args);
    if (seen < n && pred(args, result)) { if (++seen === 1) entered(); if (seen === n) open(); await all; }
    return result;
  };
  return { first };
}

/** Pauses the first store write matching `pred` (before it runs) until released (the delayed-write boundary). */
function delay(store: any, methods: string[], pred: (method: string, args: any[]) => boolean) {
  let armed = true, entered!: () => void, release!: () => void;
  const e = new Promise<void>((r) => { entered = r; }), go = new Promise<void>((r) => { release = r; });
  for (const m of methods) {
    if (typeof store[m] !== "function") continue;
    const real = store[m].bind(store);
    store[m] = async (...args: any[]) => {
      if (armed && pred(m, args)) { armed = false; entered(); await go; }
      return real(...args);
    };
  }
  return { entered: e, release };
}
// The old facade wrote ownership/deal through replaceProposal; the fixed one through mergeExtIfAbsent. Both are watched.
const writes = (field: "booking_scope" | "deal") => (m: string, a: any[]) =>
  m === "mergeExtIfAbsent" ? a[2] === field : field === "deal" ? !!a[0]?.ext?.iab?.deal : !!a[0]?.ext?.iab?.booking_scope && !a[0]?.ext?.iab?.deal;

describe("R8-10: buyer identity the facade cannot verify is refused, typed, before any effect", { skip: SKIP }, () => {
  const identityA = { advertiser_id: "advertiser-A", advertiser_name: "Advertiser A", campaign_id: "campaign-A" };
  const identityB = { advertiser_id: "advertiser-B", advertiser_name: "Advertiser B", campaign_id: "campaign-B" };

  it("a quote revealing advertiser/campaign identity is refused before any seller call", async () => {
    const env = await setup();
    try {
      const body = { idempotency_key: k(), ...QUOTE, buyer_identity: identityA };
      assert.ok(env.live.facade.facade.valid("QuoteRequest", body));
      const r = await env.call("POST", "/api/v1/quotes", body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.ok(env.live.facade.facade.valid("ErrorEnvelope", r.body));
      assert.equal(r.body.detail.error, "unsupported_capability");
      assert.deepEqual(r.body.detail.unsupported.map((u: any) => [u.capability, u.path]), [["buyer_identity", "$.buyer_identity"]]);
      assert.equal(env.client.transcript.filter((x) => x.tool === "request_proposals").length, 0);
    } finally { await env.close(); }
  });

  it("a booking whose identity differs from the quote's (none) is refused before finalize or accept; the quote stays bookable", async () => {
    const env = await setup();
    try {
      const id = await quote(env);
      const body = { idempotency_key: k(), quote_id: id, buyer_identity: identityB };
      assert.ok(env.live.facade.facade.valid("DealBookingRequest", body));
      const r = await env.call("POST", "/api/v1/deals", body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.detail.error, "unsupported_capability");
      assert.equal(r.body.detail.unsupported[0].capability, "buyer_identity");
      assert.equal(holds(env), 0);
      assert.equal(env.buys(), 0);
      assert.equal(((await env.live.store.getProposal(id))!.ext!.iab as any).booking_scope, undefined);
      const ok = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: id });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("an empty or all-null identity (the buyer mapper's exclude_none shape of an empty payload) keeps the bounded flow", async () => {
    const env = await setup();
    try {
      const id = await quote(env, { buyer_identity: {} });
      const d = await env.call("POST", "/api/v1/deals", { idempotency_key: k(), quote_id: id, buyer_identity: { seat_id: null, advertiser_id: null } });
      assert.equal(d.status, 200, JSON.stringify(d.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  // The unchanged upstream DealsClient + contract_mappers (_to_wire_buyer_identity) produce the identity on the wire.
  const PY = join(ROOT, ".oracle-py", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const NO_PY = existsSync(join(ROOT, ".oracle-py", "VERIFIED.json")) ? false : "buyer contract client not set up (python -I scripts/oracle_py_setup.py)";
  const DRIVER = String.raw`
import asyncio, json, os, sys, types
root, url, product = sys.argv[1], sys.argv[2], sys.argv[3]
buyer_src = os.path.join(root, "handoff", "reference_sources", "buyer-agent", "src")
sys.path[:0] = [os.path.join(root, "handoff", "reference_sources", "iab-agentic-primitives", "src"), buyer_src]
for name, sub in [("ad_buyer", ""), ("ad_buyer.clients", "clients"), ("ad_buyer.models", "models")]:
    m = types.ModuleType(name); m.__path__ = [os.path.join(buyer_src, "ad_buyer", sub) if sub else os.path.join(buyer_src, "ad_buyer")]; sys.modules[name] = m
from ad_buyer.clients.deals_client import DealsClient, DealsClientError
from ad_buyer.models.deals import BuyerIdentityPayload, DealBookingRequest, QuoteRequest
def fail(e): return {"status_code": e.status_code, "error_code": e.error_code, "unsupported": e.unsupported}
async def main():
    out = {}
    async with DealsClient(url, api_key=os.environ["NFA_IAB_KEY"]) as c:
        q = dict(product_id=product, deal_type="PG", impressions=1_000_000, flight_start="2026-11-02", flight_end="2026-12-21", target_cpm=20.0)
        try: await c.request_quote(QuoteRequest(**q, buyer_identity=BuyerIdentityPayload(advertiser_id="advertiser-A", agency_id="agency-A")))
        except DealsClientError as e: out["identity_quote"] = fail(e)
        quote = await c.request_quote(QuoteRequest(**q, buyer_identity=BuyerIdentityPayload()))
        try: await c.book_deal(DealBookingRequest(quote_id=quote.quote_id, buyer_identity=BuyerIdentityPayload(advertiser_id="advertiser-B")))
        except DealsClientError as e: out["identity_booking"] = fail(e)
        out["deal"] = (await c.book_deal(DealBookingRequest(quote_id=quote.quote_id))).model_dump(mode="json")
    print(json.dumps(out))
asyncio.run(main())
`;
  it("through the unchanged buyer-agent DealsClient and contract mapper: typed refusals, then one booking", { skip: NO_PY }, async () => {
    const env = await setup();
    try {
      const run = spawn(PY, ["-I", "-c", DRIVER, ROOT, env.url, "native_news_display"], { env: { ...process.env, NFA_IAB_KEY: env.apiKey } });
      let stdout = "", stderr = "";
      run.stdout.on("data", (b) => { stdout += String(b); });
      run.stderr.on("data", (b) => { stderr += String(b); });
      const code = await new Promise<number | null>((r) => run.on("close", r));
      assert.equal(code, 0, stderr.slice(-2000));
      const out = JSON.parse(stdout.trim().split("\n").at(-1)!);
      for (const f of ["identity_quote", "identity_booking"]) {
        assert.deepEqual([out[f]?.status_code, out[f]?.error_code, out[f]?.unsupported?.[0]?.capability], [400, "unsupported_capability", "buyer_identity"], f);
      }
      assert.equal(out.deal.status, "booked");
      assert.equal(env.buys(), 1);
      assert.equal(holds(env), 1);
    } finally { await env.close(); }
  });
});

for (const durable of [false, true]) {
  const store = durable ? "PgStore" : "MemoryStore";

  describe(`R8-11: booking ownership is claimed exclusively and the deal materializes once (${store})`, { skip: SKIP }, () => {
    it("two booking keys that read the same unclaimed quote: exactly one owns it, the other gets a typed 409", async () => {
      const env = await setup(durable);
      try {
        const id = await quote(env);
        gather(env.live.store, "getProposal", 2, ([pid], rec) => pid === id && !!rec && !(rec.ext?.iab as any)?.booking_scope);
        const ka = k(), kb = k();
        const [a, b] = await Promise.all([ka, kb].map((key) => env.call("POST", "/api/v1/deals", { idempotency_key: key, quote_id: id })));
        assert.deepEqual([a!.status, b!.status].sort(), [200, 409], JSON.stringify([a!.body, b!.body]));
        const [win, lose, winKey] = a!.status === 200 ? [a!, b!, ka] : [b!, a!, kb];
        assert.equal(lose.body.detail.error, "contention");
        assert.ok(env.live.facade.facade.valid("ErrorEnvelope", lose.body));
        const rec = (await env.live.store.getProposal(id))!.ext!.iab as any;
        assert.ok(String(rec.booking_scope).includes(winKey), "the stored owner is the key that booked");
        // The loser stays refused; the winner replays the one deal.
        assert.equal((await env.call("POST", "/api/v1/deals", { idempotency_key: winKey === ka ? kb : ka, quote_id: id })).status, 409);
        assert.deepEqual((await env.call("POST", "/api/v1/deals", { idempotency_key: winKey, quote_id: id })).body, win.body);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    it("a claim delayed past another key's claim loses with 409, never overwriting the owner", async () => {
      const env = await setup(durable);
      try {
        const id = await quote(env);
        const d = delay(env.live.store, ["replaceProposal", "mergeExtIfAbsent"], writes("booking_scope"));
        const ka = k(), kb = k();
        const a = env.call("POST", "/api/v1/deals", { idempotency_key: ka, quote_id: id });
        await d.entered; // A read the unclaimed quote and is about to claim it
        const b = await env.call("POST", "/api/v1/deals", { idempotency_key: kb, quote_id: id });
        assert.equal(b.status, 200, JSON.stringify(b.body));
        d.release();
        const late = await a;
        assert.equal(late.status, 409, JSON.stringify(late.body));
        assert.equal(late.body.detail.error, "contention");
        assert.ok(String(((await env.live.store.getProposal(id))!.ext!.iab as any).booking_scope).includes(kb));
        assert.equal((await env.call("POST", "/api/v1/deals", { idempotency_key: ka, quote_id: id })).status, 409);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    it("same-key attempts that both read the accepted quote without a deal: POST, POST, replay and GET are one record", async () => {
      const env = await setup(durable);
      try {
        const id = await quote(env);
        tick(env);
        const g = gather(env.live.store, "getProposal", 2, ([pid], rec) => pid === id && rec?.state === "accepted" && !(rec.ext?.iab as any)?.deal);
        const req = { idempotency_key: k(), quote_id: id };
        const first = env.call("POST", "/api/v1/deals", req);
        await g.first; // the first attempt is past acceptance; the retry's own read is the second held one
        const second = env.call("POST", "/api/v1/deals", req);
        const [a, b] = await Promise.all([first, second]);
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.deepEqual(b.body, a.body);
        assert.deepEqual((await env.call("POST", "/api/v1/deals", req)).body, a.body);
        assert.deepEqual((await env.call("GET", `/api/v1/deals/${a.body.deal.deal_id}`)).body, a.body);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    // C-03 (closure review of 03890c8): the reviewer's schedule. A quote write delayed past a same-key retry and past
    // booking A's committed claim used to replace the whole ext record, erasing A's ownership so B booked too.
    it("C-03: a delayed quote write past a retry and a committed booking claim keeps A the owner; B gets 409", async () => {
      const env = await setup(durable);
      try {
        const s = env.live.store as any;
        const d = delay(s, ["replaceProposal", "mergeExtIfAbsent"], (m, a) => m === "mergeExtIfAbsent" ? a[2] === "quote" : !!a[0]?.ext?.iab?.quote);
        const qreq = { idempotency_key: k(), ...QUOTE };
        const firstQuote = env.call("POST", "/api/v1/quotes", qreq);
        await d.entered; // the first attempt is about to write its quote
        const retry = await env.call("POST", "/api/v1/quotes", qreq);
        assert.equal(retry.status, 200, JSON.stringify(retry.body));
        const id = retry.body.quote.quote_id as string;
        // Booking A commits its claim, then pauses before its caller continues.
        const merge = s.mergeExtIfAbsent.bind(s);
        let paused!: () => void, resume!: () => void;
        const atClaim = new Promise<void>((r) => { paused = r; }), go = new Promise<void>((r) => { resume = r; });
        let armed = true;
        s.mergeExtIfAbsent = async (...a: any[]) => { const r = await merge(...a); if (armed && a[2] === "booking_scope") { armed = false; paused(); await go; } return r; };
        const ka = k(), kb = k();
        const bookA = env.call("POST", "/api/v1/deals", { idempotency_key: ka, quote_id: id, notes: "booking A" });
        await atClaim;
        d.release();
        try {
          const late = await firstQuote;
          assert.equal(late.status, 200, JSON.stringify(late.body));
          assert.deepEqual(late.body, retry.body, "every quote attempt returns the persisted winner");
          const mid = (await env.live.store.getProposal(id))!.ext!.iab as any;
          assert.ok(String(mid.booking_scope).includes(ka), "the delayed quote write did not erase A's claim");
          assert.deepEqual(mid.quote, retry.body);
          const b = await env.call("POST", "/api/v1/deals", { idempotency_key: kb, quote_id: id });
          assert.equal(b.status, 409, JSON.stringify(b.body));
          assert.equal(b.body.detail.error, "contention");
          assert.ok(env.live.facade.facade.valid("ErrorEnvelope", b.body));
        } finally { resume(); } // a failed assertion above must not leave booking A paused
        const a = await bookA;
        assert.equal(a.status, 200, JSON.stringify(a.body));
        const fin = (await env.live.store.getProposal(id))!.ext!.iab as any;
        assert.ok(String(fin.booking_scope).includes(ka));
        assert.equal(fin.notes, "booking A");
        assert.deepEqual(fin.deal, a.body);
        assert.deepEqual(a.body.deal.terms, retry.body.quote.terms);
        assert.equal(env.buys(), 1);
        assert.equal(holds(env), 1);
        const replays = async () => {
          assert.deepEqual((await env.call("POST", "/api/v1/deals", { idempotency_key: ka, quote_id: id, notes: "booking A" })).body, a.body);
          assert.equal((await env.call("POST", "/api/v1/deals", { idempotency_key: kb, quote_id: id })).status, 409);
          assert.deepEqual((await env.call("GET", `/api/v1/deals/${a.body.deal.deal_id}`)).body, a.body);
          assert.deepEqual((await env.call("POST", "/api/v1/quotes", qreq)).body, retry.body);
        };
        await replays();
        if (durable) { await env.restart(); await replays(); }
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    // Verification of 933b0fd: a delayed initial insert used to replace the booked record in MemoryStore (PgStore's
    // unique key refused it). Both stores must refuse it now.
    it("a delayed initial quote insert, released after a same-key retry and booking A, cannot replace the booked record", async () => {
      const env = await setup(durable);
      let armed = true, entered!: () => void, release!: () => void;
      const atInsert = new Promise<void>((r) => { entered = r; }), go = new Promise<void>((r) => { release = r; });
      try {
        const s = env.live.store as any, insert = s.insertProposal.bind(s);
        s.insertProposal = async (...a: any[]) => { if (armed) { armed = false; entered(); await go; } return insert(...a); };
        const qreq = { idempotency_key: k(), ...QUOTE };
        const delayed = env.call("POST", "/api/v1/quotes", qreq);
        await atInsert;
        const retry = await env.call("POST", "/api/v1/quotes", qreq);
        assert.equal(retry.status, 200, JSON.stringify(retry.body));
        const id = retry.body.quote.quote_id as string;
        const a = { idempotency_key: k(), quote_id: id }, b = { idempotency_key: k(), quote_id: id };
        const bookA = await env.call("POST", "/api/v1/deals", a);
        assert.equal(bookA.status, 200, JSON.stringify(bookA.body));
        const booked = await env.live.store.getProposal(id);
        release();
        const late = await delayed;
        assert.equal(late.status, 503, JSON.stringify(late.body));
        assert.deepEqual(await env.live.store.getProposal(id), booked, "the booked record is unchanged");
        const check = async () => {
          assert.deepEqual((await env.call("GET", `/api/v1/deals/${bookA.body.deal.deal_id}`)).body, bookA.body);
          assert.deepEqual((await env.call("POST", "/api/v1/deals", a)).body, bookA.body);
          assert.equal((await env.call("POST", "/api/v1/deals", b)).status, 409);
        };
        await check();
        if (durable) { await env.restart(); await check(); }
        assert.equal(env.buys(), 1);
      } finally { release(); await env.close(); }
    });

    it("a deal write delayed past a same-key retry's: the retry's persisted deal is what every reply and GET return", async () => {
      const env = await setup(durable);
      try {
        const id = await quote(env);
        tick(env);
        const d = delay(env.live.store, ["replaceProposal", "mergeExtIfAbsent"], writes("deal"));
        const req = { idempotency_key: k(), quote_id: id };
        const first = env.call("POST", "/api/v1/deals", req);
        await d.entered;
        const retry = await env.call("POST", "/api/v1/deals", req);
        assert.equal(retry.status, 200, JSON.stringify(retry.body));
        d.release();
        const a = await first;
        assert.deepEqual(a.body, retry.body);
        assert.deepEqual((await env.call("POST", "/api/v1/deals", req)).body, retry.body);
        assert.deepEqual((await env.call("GET", `/api/v1/deals/${retry.body.deal.deal_id}`)).body, retry.body);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });
  });
}

describe("R8-14: product-list pagination is validated, typed", { skip: SKIP }, () => {
  it("fractional, non-finite, negative and out-of-bounds limit/offset answer 400; valid pages pass the pinned schema", async () => {
    const env = await setup();
    try {
      for (const qs of ["limit=1.5&offset=0.5", "offset=0.5", "limit=1.5", "offset=Infinity", "limit=Infinity", "limit=NaN", "offset=-1", "limit=-5", "limit=0", "limit=501", "offset=1e3", "limit=", "offset=9007199254740992"]) {
        const r = await env.call("GET", `/products?${qs}`, undefined, false);
        assert.equal(r.status, 400, `${qs}: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.detail.error, "validation", qs);
        assert.ok(env.live.facade.facade.valid("ErrorEnvelope", r.body), qs);
      }
      for (const [qs, limit, offset, count] of [["", 100, 0, 1], ["limit=1&offset=0", 1, 0, 1], ["limit=500&offset=1", 500, 1, 0], ["offset=0", 100, 0, 1]] as const) {
        const r = await env.call("GET", `/products${qs ? `?${qs}` : ""}`, undefined, false);
        assert.equal(r.status, 200, qs);
        assert.ok(env.live.facade.facade.valid("ProductListResponse", r.body), qs);
        assert.deepEqual([r.body.limit, r.body.offset, r.body.products.length, r.body.total_count], [limit, offset, count, 1], qs);
      }
    } finally { await env.close(); }
  });
});
