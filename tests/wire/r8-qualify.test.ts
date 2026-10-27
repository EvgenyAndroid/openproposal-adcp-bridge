// R8-12: the qualification runner stops on the first invalid lifecycle response. Local fixtures only. Evidence: fixture.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer, type AdcpBody } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller, type FixtureSellerConfig } from "@nfa-op-adcp/fixture-seller";
import { QUALIFY_CLIENT_OPTIONS, qualifySeller, type QualifyOptions } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const OPTS: QualifyOptions = {
  mode: "sandbox", allow_accept: true, brand: { domain: "fixture-brand.example" }, account: { account_id: "fixture_account_1" }, run_id: "r8",
  brief: "Business decision-makers, US, Q4 awareness, fixed CPM.",
  commitment: { amount: 80000, currency: "USD", start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" },
};

// The server validates what it sends, so a malformed seller answer is injected after the wire, on the client's MCP
// transport, and the client is the CLI's own lenient configuration.
async function withCorruptSeller(corrupt: (tool: string, args: AdcpBody, body: any) => void, run: (client: AdcpClient, seller: FixtureSeller) => Promise<void>, extra: Partial<FixtureSellerConfig> = {}) {
  const token = randomUUID();
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", ...extra, accounts: { qualifier: { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "qualifier"]]) });
  const client = await new AdcpClient(srv.url, token, SCHEMAS, QUALIFY_CLIENT_OPTIONS).connect();
  const mcp = (client as any).client;
  const callTool = mcp.callTool.bind(mcp);
  mcp.callTool = async (req: { name: string; arguments: AdcpBody }, ...rest: unknown[]) => {
    const res = await callTool(req, ...rest);
    if (res.structuredContent) { res.structuredContent = structuredClone(res.structuredContent); corrupt(req.name, req.arguments, res.structuredContent); }
    return res;
  };
  try { await run(client, seller); } finally { await client.close(); await srv.close(); }
}
const failed = (r: { checks: { id: string; pass: boolean }[] }) => r.checks.filter((c) => !c.pass).map((c) => c.id);
const count = (s: FixtureSeller, kind: string) => s.effects.filter((e) => e.kind === kind).length;
const action = (args: AdcpBody) => ((args.refinements as any[] | undefined)?.[0]?.action);

describe("R8-12: qualification gates every next call on the preceding response's validity", { skip: NO_ADCP }, () => {
  it("the CLI's client is lenient, so invalid evidence is recorded rather than thrown", () => {
    assert.deepEqual(QUALIFY_CLIENT_OPTIONS, { strict: false });
  });

  it("an invalid draft (no proposal_kind) stops the run before replay, revise, finalize and accept", async () => {
    await withCorruptSeller((tool, _a, b) => { if (tool === "request_proposals") for (const p of b.proposals ?? []) delete p.proposal_kind; }, async (client, seller) => {
      const r = await qualifySeller(client, OPTS);
      assert.equal(r.passed, false);
      assert.deepEqual(failed(r), ["wire.lifecycle_response_valid", "wire.schema_valid"]);
      assert.deepEqual(client.transcript.map((e) => e.tool), ["get_adcp_capabilities", "request_proposals", "request_proposals"]);
      const last = client.transcript.at(-1)!;
      assert.equal(last.response_schema_valid, false);
      assert.ok(Array.isArray(last.response.proposals) && (last.response.proposals as any[]).length > 0, "invalid evidence kept in the transcript");
      assert.equal(count(seller, "simulated_inventory_hold"), 0);
      assert.equal(count(seller, "simulated_media_buy"), 0);
    });
  });

  it("an invalid revise response stops the run before finalize", async () => {
    await withCorruptSeller((tool, a, b) => { if (tool === "refine_proposals" && action(a) === "revise") for (const p of b.results?.[0]?.proposals ?? []) delete p.proposal_kind; }, async (client, seller) => {
      const r = await qualifySeller(client, OPTS);
      assert.deepEqual(failed(r), ["wire.lifecycle_response_valid", "wire.schema_valid"]);
      assert.equal(client.transcript.filter((e) => e.tool === "refine_proposals").length, 1);
      assert.ok(!client.transcript.some((e) => e.tool === "accept_proposal"));
      assert.equal(count(seller, "simulated_inventory_hold"), 0);
      assert.equal(count(seller, "simulated_media_buy"), 0);
    });
  });

  it("an invalid finalize response is never accepted", async () => {
    await withCorruptSeller((tool, a, b) => { if (tool === "refine_proposals" && action(a) === "finalize" && b.results?.[0]?.proposal) delete b.results[0].proposal.proposal_kind; }, async (client, seller) => {
      const r = await qualifySeller(client, OPTS);
      assert.deepEqual(failed(r), ["wire.lifecycle_response_valid", "wire.schema_valid"]);
      assert.equal(client.transcript.at(-1)!.tool, "refine_proposals");
      assert.equal(count(seller, "simulated_media_buy"), 0);
    });
  });

  it("an invalid get_task_status poll ends polling; the acceptance is not counted", async () => {
    await withCorruptSeller((tool, _a, b) => { if (tool === "get_task_status") b.status = "not-a-status"; }, async (client) => {
      const r = await qualifySeller(client, OPTS);
      assert.deepEqual(failed(r), ["wire.lifecycle_response_valid", "wire.schema_valid"]);
      assert.equal(client.transcript.filter((e) => e.tool === "get_task_status").length, 1);
      assert.ok(!r.checks.some((c) => c.id === "lifecycle.accept"));
    }, { async_accept: true, polls_until_complete: 3 });
  });

  it("a conforming seller still qualifies through the lenient client", async () => {
    await withCorruptSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, OPTS);
      assert.deepEqual(failed(r), []);
      assert.equal(count(seller, "simulated_media_buy"), 1);
    });
  });
});
