// Direction A over the real MCP wire: an AdCP buyer client -> the bridge acting as seller agent for an
// OpenProposal-backed fixture seller. Evidence: fixture (simulated holds and bookings).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { evaluateAdcp, termsDigest } from "@nfa-op-adcp/core";
import { OpBackedSeller } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS, golden } from "../core/helpers.ts";

const BRAND = { domain: "fixture-brand.example" };
const key = (s: string) => `dira-${s}-${"x".repeat(16)}`;

describe("Direction A: AdCP MCP gateway over an OpenProposal-backed seller", { skip: NO_ADCP }, () => {
  const token = randomUUID();
  const { buyer: _b, brief_text: _t, evaluated_at: _e, ...context } = CTX;
  const seller = new OpBackedSeller({
    now: () => CTX.evaluated_at, offer: golden(), context,
    accounts: { "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: BRAND } },
  });
  let server: Awaited<ReturnType<typeof startAdcpMcpServer>>;
  let client: AdcpClient;

  before(async () => {
    server = await startAdcpMcpServer({ name: "nfa-op-adcp-gateway", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
    client = await new AdcpClient(server.url, token, SCHEMAS).connect();
  });
  after(async () => {
    await client?.close();
    await server?.close();
  });

  it("issues an OpenProposal-backed draft, revises, finalizes with a hold receipt and accepts once", async () => {
    const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("req"), brief: "Business decision-makers, US, Q4.", brand: BRAND });
    assert.equal(req.outcome, "proposed");
    const draft = (req.proposals as any[])[0];
    assert.equal(draft.commercial_terms.purchases[0].product_id, "fixture_news_display");
    assert.equal(draft.terms_digest, termsDigest(draft.commercial_terms));
    const issued = seller.inspect(draft.proposal_id)!;
    assert.equal(issued.report.decision, "supported_with_declared_extension");

    const rev = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("rev"), refinements: [{
      proposal_id: draft.proposal_id, action: "revise",
      constraints: { total_budget: { min: 120000, max: 120000, currency: "USD" }, flight: { start_no_later_than: "2026-11-09T00:00:00-05:00", end_no_earlier_than: "2026-12-14T23:59:59-05:00" } } }] });
    const succ = (rev.results as any[])[0];
    assert.equal(succ.outcome, "revised");
    const revised = succ.proposals[0];
    assert.equal(revised.parent_proposal_id, draft.proposal_id);
    assert.equal(revised.commercial_terms.total_budget.amount, 120000);
    assert.equal(revised.commercial_terms.purchases[0].start_time, "2026-11-09T00:00:00-05:00");

    const fin = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("fin"), refinements: [{ proposal_id: revised.proposal_id, action: "finalize" }] });
    const committed = (fin.results as any[])[0].proposal;
    assert.equal(committed.proposal_status, "committed");
    assert.equal(committed.terms_digest, revised.terms_digest);
    assert.ok(seller.inspect(committed.proposal_id)!.hold?.simulated);

    const accBody = { adcp_version: "3.2", idempotency_key: key("acc"), account: { account_id: "fixture_account_1" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest };
    const acc = await client.call("accept_proposal", accBody);
    assert.equal(acc.status, "completed");
    const replay = await client.call("accept_proposal", accBody);
    assert.equal(replay.replayed, true);
    assert.equal(replay.media_buy_id, acc.media_buy_id);
    assert.equal(seller.effects.filter((e) => e.kind === "simulated_order_booked").length, 1); // one effect, replay returns it

    // The accepted snapshot carries seller evidence, so the reverse projection may say `agreed`.
    const view = evaluateAdcp("accepted", acc.accepted_proposal as any, CTX, "fixture", "fixture://seller/mcp").op_view as any;
    assert.equal(view.proposal.status, "agreed");
    assert.equal(view.line_items[0].hold_status.state, "converted");

    for (const e of client.transcript) assert.ok(e.response_schema_valid, `${e.tool}: ${JSON.stringify(e.response).slice(0, 300)}`);
  });

  it("answers an unsatisfiable or unsupported revision with typed results, not a silent change", async () => {
    const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("req2"), brief: "Second brief.", brand: BRAND });
    const id = (req.proposals as any[])[0].proposal_id;
    const big = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("big"), refinements: [{ proposal_id: id, action: "revise", constraints: { total_budget: { min: 900000, max: 900000, currency: "USD" } } }] });
    assert.deepEqual([(big.results as any[])[0].outcome, (big.results as any[])[0].reason_code, (big.results as any[])[0].unsatisfied_constraints], ["unable", "constraint_unsatisfiable", ["total_budget"]]);
    const cpm = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("cpm"), refinements: [{ proposal_id: id, action: "revise", constraints: { cpm: { max: 10, currency: "USD" } } }] });
    assert.equal((cpm.results as any[])[0].reason_code, "unsupported_dimension");
    const two = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("two"), refinements: [
      { proposal_id: id, action: "revise", constraints: { total_budget: { max: 90000, currency: "USD" } } },
      { proposal_id: (await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("req3"), brief: "Third.", brand: BRAND }) as any).proposals[0].proposal_id, action: "revise", constraints: { total_budget: { max: 90000, currency: "USD" } } }] });
    assert.equal((two.adcp_error as any).code, "UNSUPPORTED_FEATURE"); // declared one-refinement preview limit
    for (const e of client.transcript) assert.ok(e.response_schema_valid, `${e.tool}: ${JSON.stringify(e.response).slice(0, 300)}`);
  });

  it("refuses another brand and a declined proposal", async () => {
    const other = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("brand"), brief: "x", brand: { domain: "someone-else.example" } });
    assert.equal((other.adcp_error as any).code, "PERMISSION_DENIED");
    const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("req4"), brief: "Fourth.", brand: BRAND });
    const id = (req.proposals as any[])[0].proposal_id;
    await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: key("dec"), declines: [{ proposal_id: id, reason: "timing" }] });
    const after = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("after"), refinements: [{ proposal_id: id, action: "finalize" }] });
    assert.equal((after.adcp_error as any).code, "INVALID_STATE");
  });
});
