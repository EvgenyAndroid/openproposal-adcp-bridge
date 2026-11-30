// Real MCP wire: the synthetic fixture seller on 127.0.0.1, called through the MCP SDK client. Evidence: fixture.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const NOW = "2026-10-25T00:00:00Z";
const BRAND = { domain: "fixture-brand.example" };
const key = (s: string) => `test-${s}-${"x".repeat(16)}`;

describe("fixture seller over MCP (AdCP 3.2.12)", { skip: NO_ADCP }, () => {
  const token = randomUUID();
  const seller = new FixtureSeller({ now: () => NOW, accounts: { "buyer-agent": { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  let server: Awaited<ReturnType<typeof startAdcpMcpServer>>;
  let client: AdcpClient;

  before(async () => {
    server = await startAdcpMcpServer({ name: "fixture-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
    client = await new AdcpClient(server.url, token, SCHEMAS).connect();
  });
  after(async () => {
    await client?.close();
    await server?.close();
  });

  it("lists exactly the implemented tools", async () => {
    assert.deepEqual(await client.tools(), ["accept_proposal", "decline_proposals", "get_adcp_capabilities", "get_media_buys", "get_task_status", "refine_proposals", "request_proposals"]);
  });

  it("runs request -> revise -> finalize -> accept with schema-valid responses", async () => {
    const caps = await client.call("get_adcp_capabilities", {});
    assert.equal(caps.status, "completed");
    const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("req"), brief: "Synthetic Q4 display.", brand: BRAND });
    const draft = (req.proposals as any[])[0];
    assert.equal(draft.proposal_status, "draft");

    const rev = await client.call("refine_proposals", {
      adcp_version: "3.2", idempotency_key: key("rev"),
      refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: {
        total_budget: { min: 80000, max: 80000, currency: "USD" },
        flight: { start_no_later_than: "2026-11-02T00:00:00-05:00", end_no_earlier_than: "2026-12-21T23:59:59-05:00" } } }],
    });
    const revised = (rev.results as any[])[0].proposals[0];
    assert.equal(revised.parent_proposal_id, draft.proposal_id);
    assert.equal(revised.commercial_terms.total_budget.amount, 80000);

    const fin = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("fin"), refinements: [{ proposal_id: revised.proposal_id, action: "finalize" }] });
    const committed = (fin.results as any[])[0].proposal;
    assert.equal(committed.proposal_status, "committed");
    assert.equal(committed.terms_digest, revised.terms_digest); // N-02: finalize never reprices

    const acc = await client.call("accept_proposal", { adcp_version: "3.2", idempotency_key: key("acc"), account: { account_id: "fixture_account_1" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest });
    assert.equal(acc.status, "completed");
    assert.equal((acc.accepted_proposal as any).proposal_status, "accepted");

    const dec = await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: key("dec"), declines: [{ proposal_id: committed.proposal_id, reason: "inventory_fit" }] });
    assert.deepEqual(dec.results, [{ proposal_id: committed.proposal_id, outcome: "unable", reason: "The proposal was already executed." }]);
    for (const e of client.transcript) assert.ok(e.response_schema_valid, `${e.tool} response is not schema-valid: ${JSON.stringify(e.response).slice(0, 300)}`);
    assert.deepEqual(seller.effects.filter((e) => e.kind === "simulated_media_buy").length, 1);
  });

  it("replays an exact retry and refuses a changed payload under the same key (N-10)", async () => {
    const body = { adcp_version: "3.2", idempotency_key: key("idem"), brief: "Replay check.", brand: BRAND };
    const first = await client.call("request_proposals", body);
    const again = await client.call("request_proposals", body);
    assert.equal(again.replayed, true);
    assert.deepEqual({ ...again, replayed: undefined }, { ...first, replayed: undefined });
    const conflict = await client.call("request_proposals", { ...body, brief: "Different brief." });
    assert.equal((conflict.adcp_error as any).code, "IDEMPOTENCY_CONFLICT");
    const otherTool = await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: key("idem"), declines: [{ proposal_id: (first.proposals as any[])[0].proposal_id, reason: "timing" }] });
    assert.equal((otherTool.adcp_error as any).code, "IDEMPOTENCY_CONFLICT", JSON.stringify(otherTool)); // reusing a key on another tool is a different payload
  });

  it("returns a schema-shaped VALIDATION_ERROR with RFC 6901 issues", async () => {
    const bad = { adcp_version: "3.2", brief: "No key.", brand: BRAND };
    // The strict client refuses it before sending; a lenient client sends it so the seller's answer can be checked.
    await assert.rejects(client.call("request_proposals", bad), /not sent/);
    const lenient = await new AdcpClient(server.url, token, SCHEMAS, { strict: false }).connect();
    try {
      const r = await lenient.call("request_proposals", bad);
      const err = r.adcp_error as any;
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.equal(err.recovery, "correctable");
      assert.ok(err.issues.some((i: any) => i.pointer === "/idempotency_key"));
      assert.ok(lenient.transcript.at(-1)!.response_schema_valid);
    } finally { await lenient.close(); }
  });

  it("negotiates the version: another major is refused, a higher 3.x release is served as 3.2 (N-11)", async () => {
    const v4 = await client.call("request_proposals", { adcp_version: "4.0", idempotency_key: key("v4"), brief: "Version check.", brand: BRAND });
    assert.equal((v4.adcp_error as any).code, "VERSION_UNSUPPORTED");
    assert.ok(client.transcript.at(-1)!.response_schema_valid);
    const legacy = await client.call("request_proposals", { adcp_major_version: 2, idempotency_key: key("v2"), brief: "Version check.", brand: BRAND });
    assert.equal((legacy.adcp_error as any).code, "VERSION_UNSUPPORTED");
    const newer = await client.call("request_proposals", { adcp_version: "3.3-beta.0", idempotency_key: key("v33"), brief: "Version check.", brand: BRAND });
    assert.equal(newer.adcp_version, "3.2");
  });

  it("fences a declined proposal (N-09)", async () => {
    const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("fence"), brief: "Decline check.", brand: BRAND });
    const id = (req.proposals as any[])[0].proposal_id;
    const d1 = await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: key("fence-d1"), declines: [{ proposal_id: id, reason: "price" }] });
    assert.equal((d1.results as any[])[0].outcome, "declined");
    const d2 = await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: key("fence-d2"), declines: [{ proposal_id: id, reason: "timing" }] });
    assert.equal((d2.results as any[])[0].outcome, "declined");
    const refine = await client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("fence-r"), refinements: [{ proposal_id: id, action: "finalize" }] });
    assert.equal((refine.adcp_error as any).code, "INVALID_STATE");
  });

  it("rejects an unauthenticated caller at the transport", async () => {
    await assert.rejects(new AdcpClient(server.url, "wrong-token", SCHEMAS).connect());
  });
});
