// Round-8 review regressions (R8-07, R8-08, R8-09, F-01, F-02) for Direction A and the fixture seller, over the real
// MCP wire. Evidence: fixture (simulated holds and bookings).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { OpBackedSeller } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS, golden } from "../core/helpers.ts";

const BRAND = { domain: "fixture-brand.example" };
const ACCOUNT = { account_id: "fixture_account_1" };
let n = 0;
const key = (s: string) => `r8a-${s}-${++n}-${"x".repeat(16)}`;
const LATER = "2026-10-28T01:00:00Z"; // past the 72h hold, before draft expiry
const BUDGET = { total_budget: { min: 120000, max: 120000, currency: "USD" } };

describe("R8 Direction A: refinement semantics", { skip: NO_ADCP }, () => {
  const token = randomUUID();
  let now = CTX.evaluated_at;
  const { buyer: _b, brief_text: _t, evaluated_at: _e, ...context } = CTX;
  const seller = new OpBackedSeller({ now: () => now, offer: golden(), context, accounts: { "buyer-agent": { account: ACCOUNT, brand: BRAND } } });
  let server: Awaited<ReturnType<typeof startAdcpMcpServer>>;
  let client: AdcpClient;
  const call = (tool: string, args: Record<string, unknown>, k = key(tool)) => client.call(tool, { adcp_version: "3.2", idempotency_key: k, ...args });
  const refine = (r: Record<string, unknown>, k?: string) => call("refine_proposals", { refinements: [r] }, k);
  const draft = async () => ((await call("request_proposals", { brief: "Business decision-makers, US, Q4.", brand: BRAND })).proposals as any[])[0];
  const count = (kind: string) => seller.effects.filter((e) => e.kind === kind).length;

  before(async () => {
    server = await startAdcpMcpServer({ name: "r8-direction-a", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
    client = await new AdcpClient(server.url, token, SCHEMAS).connect();
  });
  after(async () => {
    for (const e of client?.transcript ?? []) assert.ok(e.response_schema_valid, `${e.tool}: ${JSON.stringify(e.response).slice(0, 300)}`);
    await client?.close();
    await server?.close();
  });

  it("R8-07: revising an accepted proposal (cancellation or amendment) is refused before any draft is minted", async () => {
    now = CTX.evaluated_at;
    const committed = ((await refine({ proposal_id: (await draft()).proposal_id, action: "finalize" })).results as any[])[0].proposal;
    const acc = await call("accept_proposal", { account: ACCOUNT, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest });
    assert.equal(acc.status, "completed");
    const [issued, held, booked] = [count("proposal_issued_as_seller_agent"), count("simulated_inventory_hold"), count("simulated_order_booked")];
    const cancel = await refine({ proposal_id: committed.proposal_id, action: "revise", change_kind: "cancellation", constraints: { total_budget: { min: 110000, max: 110000, currency: "USD" } } });
    assert.equal(cancel.status, "failed");
    assert.equal((cancel.adcp_error as any).code, "UNSUPPORTED_FEATURE");
    const amend = await refine({ proposal_id: committed.proposal_id, action: "revise", constraints: { total_budget: { min: 110000, max: 110000, currency: "USD" } } });
    assert.equal((amend.adcp_error as any).code, "UNSUPPORTED_FEATURE");
    const cancelOnly = await refine({ proposal_id: committed.proposal_id, action: "revise", change_kind: "cancellation", ask: "Cancel the order." });
    assert.equal((cancelOnly.adcp_error as any).code, "UNSUPPORTED_FEATURE");
    assert.deepEqual([count("proposal_issued_as_seller_agent"), count("simulated_inventory_hold"), count("simulated_order_booked")], [issued, held, booked]);
    assert.equal(seller.inspect(committed.proposal_id)!.hold!.simulated, true); // the original order is untouched
  });

  it("R8-08: a fresh-key second finalize of a held draft fails with task-level INVALID_STATE; exact replay replays; expiry frees it", async () => {
    now = CTX.evaluated_at;
    const d = await draft();
    const k1 = key("fin1");
    const first = await refine({ proposal_id: d.proposal_id, action: "finalize" }, k1);
    assert.equal((first.results as any[])[0].outcome, "finalized");
    const held = count("simulated_inventory_hold");
    const second = await refine({ proposal_id: d.proposal_id, action: "finalize" });
    assert.equal(second.status, "failed");
    assert.equal((second.adcp_error as any).code, "INVALID_STATE");
    const replay = await refine({ proposal_id: d.proposal_id, action: "finalize" }, k1);
    assert.equal(replay.replayed, true);
    assert.equal((replay.results as any[])[0].proposal.proposal_id, (first.results as any[])[0].proposal.proposal_id);
    assert.equal(count("simulated_inventory_hold"), held);
    now = LATER;
    const third = await refine({ proposal_id: d.proposal_id, action: "finalize" });
    assert.equal((third.results as any[])[0].outcome, "finalized");
    assert.equal(count("simulated_inventory_hold"), held + 1);
    now = CTX.evaluated_at;
  });

  it("R8-09: product_changes, alternatives and criteria are refused before mutation, not silently dropped", async () => {
    now = CTX.evaluated_at;
    const d = await draft();
    const issued = count("proposal_issued_as_seller_agent");
    for (const [field, value] of [["product_changes", { fixture_news_display: "omit" }], ["alternatives", { count: 2 }], ["criteria", { product_ids: ["fixture_news_display"] }], ["remove_media_buy_frequency_cap", true]] as const) {
      const r = await refine({ proposal_id: d.proposal_id, action: "revise", constraints: BUDGET, [field]: value });
      assert.equal(r.status, "failed", field);
      assert.equal((r.adcp_error as any).code, "UNSUPPORTED_FEATURE", field);
      assert.equal((r.adcp_error as any).field, `refinements[0].${field}`);
    }
    assert.equal(count("proposal_issued_as_seller_agent"), issued);
  });

  it("D-65: AdCP 3.3 installment_changes (experimental) is refused before mutation, not silently dropped", async () => {
    now = CTX.evaluated_at;
    const d = await draft();
    const issued = count("proposal_issued_as_seller_agent");
    // A lenient client, so the request reaches the gateway; the strict client would refuse to send it.
    const lenient = await new AdcpClient(server.url, token, SCHEMAS, { strict: false }).connect();
    try {
      const r = await lenient.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("inst"), refinements: [{ proposal_id: d.proposal_id, action: "revise", constraints: BUDGET, installment_changes: [{ product_id: "fixture_news_display", installment_ids: ["2026-11"] }] }] }) as Record<string, unknown>;
      assert.equal(r.status, "failed");
      assert.ok(["VALIDATION_ERROR", "UNSUPPORTED_FEATURE"].includes((r.adcp_error as any).code), JSON.stringify(r.adcp_error));
    } finally {
      await lenient.close();
    }
    assert.equal(count("proposal_issued_as_seller_agent"), issued);
  });

  it("R8-09: an uninterpreted ask alongside typed constraints is partial, not revised", async () => {
    now = CTX.evaluated_at;
    const d = await draft();
    const r = ((await refine({ proposal_id: d.proposal_id, action: "revise", constraints: BUDGET, ask: "Prefer premium placements." })).results as any[])[0];
    assert.deepEqual([r.outcome, r.reason_code], ["partial", "uninterpreted"]);
    assert.equal(r.proposals[0].commercial_terms.total_budget.amount, 120000); // typed constraints still hold
  });
});

describe("R8 fixture seller: finalize, ownership, replay and task status", { skip: NO_ADCP }, () => {
  const [victimToken, otherToken] = [randomUUID(), randomUUID()];
  let now = "2026-10-25T00:00:00Z";
  const accounts = { victim: { account_id: "victim-account", brand_domain: "fixture-brand.example" }, other: { account_id: "other-account", brand_domain: "fixture-brand.example" } };
  const seller = new FixtureSeller({ now: () => now, accounts });
  const asyncSeller = new FixtureSeller({ now: () => now, accounts, async_accept: true });
  let server: Awaited<ReturnType<typeof startAdcpMcpServer>>;
  let asyncServer: Awaited<ReturnType<typeof startAdcpMcpServer>>;
  let victim: AdcpClient, other: AdcpClient, asyncClient: AdcpClient;
  const body = (args: Record<string, unknown>, k = key("fx")) => ({ adcp_version: "3.2", idempotency_key: k, ...args });
  const draft = async (c = victim) => ((await c.call("request_proposals", body({ brief: "Synthetic Q4 display.", brand: BRAND }))).proposals as any[])[0];
  const finalize = async (id: string, c = victim, k?: string) => c.call("refine_proposals", body({ refinements: [{ proposal_id: id, action: "finalize" }] }, k));
  const holds = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_inventory_hold").length;

  before(async () => {
    const tokens = new Map([[victimToken, "victim"], [otherToken, "other"]]);
    server = await startAdcpMcpServer({ name: "r8-fixture", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens });
    asyncServer = await startAdcpMcpServer({ name: "r8-fixture-async", version: "0.1.0", schemaDir: SCHEMAS, tools: asyncSeller.tools(), tokens });
    victim = await new AdcpClient(server.url, victimToken, SCHEMAS).connect();
    other = await new AdcpClient(server.url, otherToken, SCHEMAS).connect();
    asyncClient = await new AdcpClient(asyncServer.url, victimToken, SCHEMAS).connect();
  });
  after(async () => {
    for (const e of [...(victim?.transcript ?? []), ...(other?.transcript ?? []), ...(asyncClient?.transcript ?? [])]) assert.ok(e.response_schema_valid, `${e.tool}: ${JSON.stringify(e.response).slice(0, 300)}`);
    await victim?.close();
    await other?.close();
    await asyncClient?.close();
    await server?.close();
    await asyncServer?.close();
  });

  it("R8-08: a fresh-key second finalize of a held draft fails with task-level INVALID_STATE; exact replay replays; expiry frees it", async () => {
    now = "2026-10-25T00:00:00Z";
    const d = await draft();
    const k1 = key("fxfin1");
    const first = await finalize(d.proposal_id, victim, k1);
    assert.equal((first.results as any[])[0].outcome, "finalized");
    const held = holds(seller);
    const second = await finalize(d.proposal_id);
    assert.equal(second.status, "failed");
    assert.equal((second.adcp_error as any).code, "INVALID_STATE");
    const replay = await finalize(d.proposal_id, victim, k1);
    assert.equal(replay.replayed, true);
    assert.equal(holds(seller), held);
    now = LATER;
    assert.equal(((await finalize(d.proposal_id)).results as any[])[0].outcome, "finalized");
    assert.equal(holds(seller), held + 1);
    now = "2026-10-25T00:00:00Z";
  });

  it("F-01: another account cannot accept or decline a proposal issued to a different account", async () => {
    now = "2026-10-25T00:00:00Z";
    const committed = ((await finalize((await draft()).proposal_id)).results as any[])[0].proposal;
    const stolen = await other.call("accept_proposal", body({ account: { account_id: "other-account" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest }));
    assert.equal(stolen.status, "failed");
    assert.equal((stolen.adcp_error as any).code, "PROPOSAL_NOT_FOUND");
    assert.equal(seller.effects.filter((e) => e.kind === "simulated_media_buy").length, 0);
    const second = await draft();
    const dec = await other.call("decline_proposals", body({ declines: [{ proposal_id: second.proposal_id, reason: "timing" }] }));
    assert.equal((dec.results as any[])[0].outcome, "unable");
    assert.equal(((await finalize(second.proposal_id)).results as any[])[0].outcome, "finalized"); // still the victim's
    const acc = await victim.call("accept_proposal", body({ account: { account_id: "victim-account" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest }));
    assert.equal(acc.status, "completed");
  });

  it("F-02: exact replay of a successful revision still replays after the source is declined", async () => {
    now = "2026-10-25T00:00:00Z";
    const d = await draft();
    const k = key("fxrev");
    const rev = { refinements: [{ proposal_id: d.proposal_id, action: "revise", constraints: { total_budget: { min: 60000, max: 60000, currency: "USD" } } }] };
    const original = await victim.call("refine_proposals", body(rev, k));
    assert.equal((original.results as any[])[0].outcome, "revised");
    await victim.call("decline_proposals", body({ declines: [{ proposal_id: d.proposal_id, reason: "timing" }] }));
    const replay = await victim.call("refine_proposals", body(rev, k));
    assert.equal(replay.replayed, true);
    assert.equal((replay.results as any[])[0].proposals[0].proposal_id, (original.results as any[])[0].proposals[0].proposal_id);
    const fresh = await victim.call("refine_proposals", body(rev));
    assert.equal((fresh.adcp_error as any).code, "INVALID_STATE"); // a new execution still sees the decline
  });

  it("get_task_status omits result unless include_result is true", async () => {
    now = "2026-10-25T00:00:00Z";
    const d = ((await asyncClient.call("request_proposals", body({ brief: "Async.", brand: BRAND }))).proposals as any[])[0];
    const committed = ((await asyncClient.call("refine_proposals", body({ refinements: [{ proposal_id: d.proposal_id, action: "finalize" }] }))).results as any[])[0].proposal;
    const sub = await asyncClient.call("accept_proposal", body({ account: { account_id: "victim-account" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest }));
    assert.equal(sub.status, "submitted");
    const bare = await asyncClient.call("get_task_status", { task_id: sub.task_id });
    assert.equal(bare.status, "completed");
    assert.equal("result" in bare, false);
    const full = await asyncClient.call("get_task_status", { task_id: sub.task_id, include_result: true });
    assert.equal((full.result as any).accepted_proposal.proposal_id, committed.proposal_id);
  });
});
