// An AdCP 3.2 buyer buys from IAB Tech Lab's Proposal Store through the bridge, all on this machine. Start the store with
// scripts/aamp_store.py, then: node scripts/store-live.ts [--write]. Evidence: upstream_local. The shelf, the buyer and
// the registry are test doubles; the store is unmodified upstream code, and its ad server is its own sandbox.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { termsDigest } from "@nfa-op-adcp/core";
import { AampClient, StoreSeller } from "@nfa-op-adcp/gateway";

const ROOT = fileURLToPath(new URL("../", import.meta.url)), SCHEMAS = join(ROOT, "reference_sources", "adcp-3-2", "static", "schemas", "source");
const STORE = process.env.STORE_URL ?? "http://127.0.0.1:8491", REGISTRY = process.env.REGISTRY_URL ?? "http://127.0.0.1:8492";
const log: { check: string; result: unknown }[] = [];
const ok = (check: string, result: unknown = true) => { log.push({ check, result }); console.log(`ok  ${check}`); };

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const agent = (client: string, domain = "fixture-agency.example") => new AampClient({
  store: STORE, key: privateKey,
  proof: async () => ((await (await fetch(`${REGISTRY}/test-proof`, { method: "POST", body: JSON.stringify({ x: publicKey.export({ format: "jwk" }).x, domain, client }) })).json()) as { proof: string }).proof,
  // a5f5985 answers the calls but not the discovery document AAMP section 2 describes.
  undiscovered: { http: "/op/v1", calls: ["find_proposals", "get_proposal", "quote", "accept", "decline", "proposal_status", "hold", "release_hold"] },
}).connect();

const store = await agent("fixture-brand.example");
const formats = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "profile", "context.json"), "utf8")).format_map;
const seller = new StoreSeller({
  now: () => new Date().toISOString(),
  accounts: { buyer: { account: { account_id: "acct_1" }, brand: { domain: "fixture-brand.example" }, domain: "fixture-agency.example", store } },
  context: {
    identity_map: { "city-news": { adcp_endpoint: "local", seller_name: "City News Media", domain: "city-news.example" } }, format_map: formats,
    product_catalog: { city_news_display: { pricing_option_id: "city_cpm_usd", channel: "display", enforces: { properties: ["domain:city-news.example"], formats: ["display/300x250"] } } },
  },
});
const token = randomUUID();
const server = await startAdcpMcpServer({ name: "store-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer"]]) });
const buyer = await new AdcpClient(server.url, token, SCHEMAS).connect(); // validates every answer against AdCP 3.2.12
const call = async (tool: string, body: Record<string, unknown>, key = randomUUID()) => (await buyer.call(tool, { adcp_version: "3.2", idempotency_key: key, ...body })) as any;
const refine = async (proposal_id: string, rest: object) => (await call("refine_proposals", { refinements: [{ proposal_id, ...rest }] })).results[0];
const day = (n: number) => new Date((Math.floor(Date.now() / 86_400_000) + n) * 86_400_000).toISOString().replace(".000Z", "Z");

try {
  const asked = await call("request_proposals", { brief: "Display, US readers.", brand: { domain: "fixture-brand.example" } });
  assert.equal(asked.outcome, "proposed", JSON.stringify(asked));
  assert.equal(asked.proposals.length, 1);
  const draft = asked.proposals[0];
  assert.equal(draft.commercial_terms.total_budget.amount, 10000);
  ok("the store's offer arrives as an AdCP draft at the seller's own minimum", draft.commercial_terms);
  assert.deepEqual(seller.refused.map((r) => r.report.blocking_reasons.map((b) => b.pointer)), [["/proposal/line_items/0/guarantee/delivery_type"]]);
  ok("the guaranteed offer on the same shelf is not shown, and the reason is recorded");

  const odd = await refine(draft.proposal_id, { action: "revise", constraints: { flight: { start_no_later_than: day(5).replace("T00", "T05"), end_no_earlier_than: day(33) } } });
  assert.deepEqual([odd.outcome, odd.unsatisfied_constraints], ["unable", ["flight"]]);
  ok("a flight that is not whole UTC days is refused before the store sees it");
  const under = await refine(draft.proposal_id, { action: "revise", constraints: { total_budget: { min: 500, max: 500, currency: "USD" } } });
  assert.equal(under.outcome, "unable");
  ok("a budget under the seller's minimum is refused");

  const revised = (await refine(draft.proposal_id, { action: "revise", constraints: { total_budget: { min: 48000, max: 48000, currency: "USD" }, flight: { start_no_later_than: day(5), end_no_earlier_than: day(33) } } })).proposals?.[0];
  assert.ok(revised);
  const pur = revised.commercial_terms.purchases[0];
  assert.deepEqual([revised.commercial_terms.total_budget.amount, pur.start_time, pur.end_time, pur.pricing.fixed_price], [48000, day(5), day(33), 24]);
  ok("budget and flight revised exactly, at the store's quoted rate", revised.commercial_terms);

  const fin = await refine(revised.proposal_id, { action: "finalize" });
  assert.equal(fin.outcome, "finalized", JSON.stringify(fin));
  const held = fin.proposal;
  assert.equal(held.terms_digest, revised.terms_digest);
  const about = seller.inspect(held.proposal_id)!;
  const line = ((await store.get(about.store_id)) as any).line_items[0];
  assert.deepEqual([line.hold.status, line.hold.record_digest, line.hold.valid_until], ["held", about.record_digest, held.expires_at]);
  ok("the store holds the line, and its record_digest is the one the bridge worked out", line.hold);

  const body = { account: { account_id: "acct_1" }, proposal_id: held.proposal_id, proposal_terms_digest: held.terms_digest }, key = randomUUID();
  const bad = await call("accept_proposal", { ...body, proposal_terms_digest: termsDigest({}) });
  assert.equal(bad.adcp_error?.code ?? bad.errors?.[0]?.code, "CONFLICT");
  ok("an accept on other terms is refused");
  const bought = await call("accept_proposal", body, key), again = await call("accept_proposal", body, key);
  assert.equal(bought.status, "completed", JSON.stringify(bought));
  assert.deepEqual([again.media_buy_id, again.replayed], [bought.media_buy_id, true]);
  const order = ((await store.status(about.store_id)) as any).booking;
  assert.deepEqual([order.state, order.booking_id, Number(order.total.text), order.flight_start, order.flight_end], ["booked", bought.media_buy_id, 48000, day(5).slice(0, 10), day(32).slice(0, 10)]);
  ok("accepted once: the store booked $48,000 for the same dates", { booking_id: order.booking_id, state: order.state });
  const agreed = (await store.get(about.store_id)) as any;
  assert.equal(agreed.status, "agreed");
  assert.deepEqual(agreed.assent.map((a: any) => [a.role, a.record_digest]), [["commitment", about.record_digest], ["acceptance", about.record_digest]]);
  ok("the store's assent[] holds both entries, with the bridge's digest", agreed.assent.map((a: any) => a.role));

  await assert.rejects((await agent("other-brand.example")).get(about.store_id));
  ok("another client's agent cannot read the proposal");
  if (process.argv.includes("--write")) writeFileSync(join(ROOT, "docs", "transcripts", "proposal-store-local.json"), `${JSON.stringify({ evidence: "upstream_local", store: "IABTechLab/proposal-store a5f5985", ran_at: new Date().toISOString(), checks: log }, (_, v) => (typeof v === "bigint" ? String(v) : v), 2)}\n`);
  console.log(`${log.length} checks passed`);
} finally {
  await buyer.close();
  await server.close();
}
