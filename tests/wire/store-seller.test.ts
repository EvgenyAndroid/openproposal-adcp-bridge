// The AAMP store prototype (D-74) against a small stand-in store, for the cases a healthy store never shows: lost
// answers, a hold on other terms, a newer version, an order awaiting approval. The stand-in shares the bridge's own
// digest code, so these tests say nothing about interoperability. scripts/store-live.ts does, against IAB Tech Lab's store.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { dec, plain, recordDigest } from "@nfa-op-adcp/core";
import { AampClient, StoreRefusal, StoreSeller, compose, passportHeaders, wholeDays } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const json = (v: unknown) => JSON.stringify(v, (_, x) => (x && typeof x === "object" && x.kind === "dec" ? Number(x.text) : x));
const instant = (day: string, plus = 0) => `${new Date(Date.parse(day) + plus * 86_400_000).toISOString().slice(0, 19)}+00:00`;

const offer = () => ({
  proposal_id: "prop_1", name: "News", version: 1, status: "published", description: "Display on News.", offer_window: { end: "2026-12-01T00:00:00Z" },
  seller: { domain: "news.example", legal_name: "News Media" },
  issued_to: { buyer: { domain: "agency.example", legal_name: "Agency" }, advertiser: { domain: "brand.example", legal_name: "Brand" } },
  line_items: [{
    line_item_id: "l1", name: "News 300x250", status: "published", channel: "display",
    properties: { available: [{ id: "n", name: "News", seller_relationship: "owner", child_audience: "general", ids: [{ type: "domain", value: "news.example" }] }], included: ["n"] },
    formats: { available: ["display/300x250"], included: ["display/300x250"] },
    pricing: [{ pricing_id: "cpm", cost_method: "CPM", gross_rate: 20, currency: "USD" }],
    commitment: { bounds: [{ unit: "spend", min: 1000, max: 90000 }] }, flight: { allowed: { start: "2026-10-01T00:00:00Z", end: "2027-01-01T00:00:00Z" } },
    hold_terms: { available: true, duration: "P7D" }, guarantee: { delivery_type: "non_guaranteed" },
    measurement: { available: [{ id: "seller", measured_by: "seller" }], included: ["seller"], invoiced_on: "seller" },
  }],
});

class StandIn {
  doc: any = offer();
  orders = new Map<string, any>();
  log: string[] = [];
  faults: { rate?: number; holdDigest?: string; loseAccept?: boolean; state?: string; picks?: Record<string, string[]> } = {};
  url = "";
  http!: Server;
  async start() {
    this.http = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const send = (status: number, v: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(json(v)); };
        if (req.url === "/.well-known/openproposal") return send(200, { aamp: "3.0", http: `${this.url}/op/v1`, calls: ["find_proposals", "get_proposal", "quote", "accept", "decline", "proposal_status", "hold", "release_hold"] });
        const said = /^sig1=(.*)$/.exec(String(req.headers["signature-input"]))![1]!;
        const base = ["@method", "@target-uri", "buyer-passport", ...(body ? ["content-digest"] : [])].map((k) => `"${k}": ${k === "@method" ? req.method : k === "@target-uri" ? this.url + req.url : String(req.headers[k])}`).join("\n");
        const good = verify(null, Buffer.from(`${base}\n"@signature-params": ${said}`), publicKey, Buffer.from(String(req.headers.signature).slice(6, -1), "base64"));
        if (!good || (body && req.headers["content-digest"] !== `sha-256=:${createHash("sha256").update(body).digest("base64")}:`)) return send(401, { error: "unauthorized", message: "signature" });
        const verb = req.url!.split("/").slice(5).join("/") || "get", b = body ? JSON.parse(body) : {}, li = this.doc.line_items[0];
        this.log.push(`${req.method} ${req.url === "/op/v1/proposals" ? "find" : verb}`);
        const digest = () => recordDigest(compose(this.doc, { amount: String(b.amount), currency: "USD", start: instant(b.flight_start), end: instant(b.flight_end, 1) }, dec(String(b.amount * 50)), {}), ["l1"]);
        if (req.url === "/op/v1/proposals") return send(200, { proposals: [{ proposal_id: "prop_1" }] });
        if (!req.url!.startsWith("/op/v1/proposals/prop_1")) return send(404, { error: "not_found", message: "no" });
        switch (verb) {
          case "get": return send(200, this.doc);
          case "quote": return send(200, { version: this.doc.version, total: b.amount, lines: [{ line_item_id: "l1", currency: "USD", agreed_rate: this.faults.rate ?? 20, units: b.amount * 50, ...(this.faults.picks ? { selections: this.faults.picks } : {}) }] });
          case "hold": li.hold = { status: "held", version: this.doc.version, record_digest: this.faults.holdDigest ?? digest(), valid_until: "2026-10-30T00:00:00Z" }; return send(201, { state: "held" });
          case "hold/release": delete li.hold; return send(200, {});
          case "accept": {
            if (b.version !== this.doc.version) return send(409, { error: "conflict", details: { reason: "stale_version" } });
            if (b.record_digest !== digest()) return send(409, { error: "conflict", details: { reason: "record_mismatch" } });
            if (!this.orders.has(b.idempotency_key)) this.orders.set(b.idempotency_key, { booking_id: `bkg_${this.orders.size + 1}`, state: this.faults.state ?? "booked" });
            if (this.faults.loseAccept) { this.faults.loseAccept = false; return void res.destroy(); }
            return send(201, this.orders.get(b.idempotency_key));
          }
          case "status": return send(200, { booking: { ...[...this.orders.values()][0], ...(this.faults.state ? { state: this.faults.state } : {}) } });
          default: return send(200, this.doc); // decline
        }
      });
    });
    await new Promise<void>((r) => this.http.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
    return this;
  }
}

const closers: (() => unknown)[] = [];
after(async () => { for (const c of closers.reverse()) await c(); });

async function setup() {
  const clock = { now: CTX.evaluated_at }, store = await new StandIn().start(), token = randomUUID(), other = randomUUID();
  const agent = await new AampClient({ store: store.url, key: privateKey, proof: () => "proof" }).connect();
  const acct = (id: string, domain: string) => ({ account: { account_id: id }, brand: { domain }, domain: "agency.example", store: agent });
  const seller = new StoreSeller({
    now: () => clock.now, accounts: { buyer: acct("a1", "brand.example"), other: acct("a2", "other.example") },
    context: { identity_map: { s: { adcp_endpoint: "x", seller_name: "News", domain: "news.example" } }, format_map: CTX.format_map, product_catalog: { news: { pricing_option_id: "p", channel: "display", enforces: { properties: ["domain:news.example"], formats: ["display/300x250"] } } } },
  });
  const server = await startAdcpMcpServer({ name: "s", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer"], [other, "other"]]) });
  const connect = async (t: string) => { const c = await new AdcpClient(server.url, t, SCHEMAS).connect(); closers.push(() => c.close()); return c; };
  closers.push(() => store.http.close(), () => server.close());
  const client = await connect(token), stranger = await connect(other);
  const call = async (tool: string, body: object, key = randomUUID() as string, as = client) => (await as.call(tool, { adcp_version: "3.2", ...(tool === "get_task_status" ? {} : { idempotency_key: key }), ...body })) as any;
  const refine = async (proposal_id: string, rest: object) => (await call("refine_proposals", { refinements: [{ proposal_id, ...rest }] })).results[0];
  const ask = () => call("request_proposals", { brief: "b", brand: { domain: "brand.example" } });
  const held = async () => (await refine((await ask()).proposals[0].proposal_id, { action: "finalize" }));
  const accept = (p: any, key?: string, as = client, account = "a1") => call("accept_proposal", { account: { account_id: account }, proposal_id: p.proposal_id, proposal_terms_digest: p.terms_digest }, key, as);
  return { clock, store, seller, call, refine, ask, held, accept, stranger };
}
const code = (r: any) => r.adcp_error?.code ?? r.errors?.[0]?.code;

describe("AAMP store prototype", { skip: NO_ADCP }, () => {
  it("drafts at the seller's minimum, from tomorrow, without reserving anything", async () => {
    const e = await setup(), draft = (await e.ask()).proposals?.[0];
    assert.ok(draft, JSON.stringify(e.seller.refused));
    assert.equal(draft.commercial_terms.total_budget.amount, 1000);
    assert.equal(draft.commercial_terms.start_time, "2026-10-26T00:00:00+00:00");
    assert.deepEqual(e.store.log, ["GET find", "GET get", "POST quote"]);
  });

  it("does not offer what the store prices or composes differently from its document", async () => {
    for (const faults of [{ rate: 19 }, { picks: { formats: ["display/728x90"] } }]) {
      const e = await setup();
      e.store.faults = faults;
      assert.equal((await e.ask()).outcome, "rejected");
    }
  });

  it("releases a hold that is bound to other terms", async () => {
    const e = await setup();
    e.store.faults.holdDigest = `sha256:${"0".repeat(64)}`;
    assert.equal((await e.held()).outcome, "unable");
    assert.equal(e.store.log.at(-1), "POST hold/release");
  });

  it("never takes over a hold it did not place, or finalizes a superseded version", async () => {
    const e = await setup(), id = (await e.ask()).proposals[0].proposal_id;
    e.store.doc.version = 2;
    assert.equal((await e.refine(id, { action: "finalize" })).outcome, "unable");
    e.store.doc.version = 1;
    e.store.doc.line_items[0].hold = { status: "held" };
    assert.equal((await e.refine(id, { action: "finalize" })).outcome, "unable");
    assert.ok(!e.store.log.includes("POST hold"));
  });

  it("books once when the store's answer is lost, whatever key the buyer retries with", async () => {
    const e = await setup(), p = (await e.held()).proposal, key = randomUUID();
    e.store.faults.loseAccept = true;
    assert.equal(code(await e.accept(p, key)), "SERVICE_UNAVAILABLE");
    const r = await e.accept(p, randomUUID());
    assert.equal(r.status, "completed", JSON.stringify(r));
    assert.equal(e.store.orders.size, 1);
    assert.equal(code(await e.accept(p, randomUUID())), "INVALID_STATE");
  });

  it("keeps an unresolved accept open past the hold's expiry, and blocks anything else meanwhile", async () => {
    const e = await setup(), p = (await e.held()).proposal;
    e.store.faults.loseAccept = true;
    await e.accept(p);
    e.clock.now = "2026-11-02T00:00:00Z";
    assert.equal((await e.call("decline_proposals", { declines: [{ proposal_id: p.proposal_id, reason: "price" }] })).results[0].outcome, "unable");
    const r = await e.accept(p);
    assert.equal(r.status, "completed", JSON.stringify(r));
    assert.equal(e.store.orders.size, 1);
  });

  it("refuses an accept after the hold lapses, when none was sent", async () => {
    const e = await setup(), p = (await e.held()).proposal;
    e.clock.now = "2026-11-02T00:00:00Z";
    assert.equal(code(await e.accept(p)), "PROPOSAL_EXPIRED");
    assert.equal(e.store.orders.size, 0);
  });

  it("shows an order awaiting approval as a task, and as a purchase only once booked", async () => {
    const e = await setup(), p = (await e.held()).proposal;
    e.store.faults.state = "pending_approval";
    const r = await e.accept(p);
    assert.deepEqual([r.status, r.media_buy_id], ["submitted", undefined]);
    const poll = () => e.call("get_task_status", { task_id: r.task_id, include_result: true, account: { account_id: "a1" } });
    assert.equal((await poll()).status, "working");
    e.store.faults.state = "booked";
    const done = await poll();
    assert.deepEqual([done.status, done.result.media_buy_id], ["completed", r.task_id]);
  });

  it("reports a rejected order as failed", async () => {
    const e = await setup(), p = (await e.held()).proposal;
    e.store.faults.state = "pending_approval";
    const r = await e.accept(p);
    e.store.faults.state = "rejected";
    assert.equal((await e.call("get_task_status", { task_id: r.task_id, include_result: true, account: { account_id: "a1" } })).status, "failed");
  });

  it("refuses an accept after the seller changes the offer, other terms, and another principal", async () => {
    const e = await setup(), p = (await e.held()).proposal;
    assert.equal(code(await e.accept({ ...p, terms_digest: `sha256:${"A".repeat(43)}` })), "CONFLICT");
    assert.equal(code(await e.accept(p, undefined, e.stranger, "a2")), "PROPOSAL_NOT_FOUND");
    e.store.doc.version = 2;
    assert.equal(code(await e.accept(p)), "CONFLICT");
    assert.equal(e.store.orders.size, 0);
  });

  it("declines at the store, and closes every draft of that proposal", async () => {
    const e = await setup(), p = (await e.ask()).proposals[0];
    assert.equal((await e.call("decline_proposals", { declines: [{ proposal_id: p.proposal_id, reason: "price" }] })).results[0].outcome, "declined");
    assert.equal(code(await e.call("refine_proposals", { refinements: [{ proposal_id: p.proposal_id, action: "finalize" }] })), "INVALID_STATE");
  });
});

describe("AAMP client", () => {
  it("sends the passport to the configured store only", async () => {
    const http = createServer((_q, s) => s.end(JSON.stringify({ aamp: "3.0", http: "https://elsewhere.example/op", calls: ["find_proposals", "get_proposal", "quote", "accept", "decline", "proposal_status"] })));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    closers.push(() => http.close());
    await assert.rejects(new AampClient({ store: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, key: privateKey, proof: () => "p" }).connect(), /another origin/);
  });

  it("signs each request once, and reads a refusal as a refusal", async () => {
    const nonce = () => /nonce="([^"]+)"/.exec(passportHeaders(privateKey, "p", "GET", "https://s.example/", "", 1)["signature-input"]!)![1];
    assert.notEqual(nonce(), nonce());
    const store = await new StandIn().start();
    closers.push(() => store.http.close());
    const c = await new AampClient({ store: store.url, key: privateKey, proof: () => "p" }).connect();
    await assert.rejects(c.get("nope"), (e) => e instanceof StoreRefusal && e.status === 404);
    await assert.rejects((await new AampClient({ store: store.url, key: generateKeyPairSync("ed25519").privateKey, proof: () => "p" }).connect()).find(), (e) => e instanceof StoreRefusal && e.status === 401);
    assert.equal((plain(await c.get("prop_1")) as any).version, 1);
  });

  it("maps only whole UTC days", () => {
    assert.deepEqual(wholeDays("2027-01-06T00:00:00Z", "2027-02-03T01:00:00+01:00"), { flight_start: "2027-01-06", flight_end: "2027-02-02" });
    assert.equal(wholeDays("2027-01-06T00:00:00-05:00", "2027-02-03T00:00:00-05:00"), undefined);
    assert.equal(wholeDays("2027-01-06T00:00:00Z", "2027-01-06T00:00:00Z"), undefined);
  });
});
