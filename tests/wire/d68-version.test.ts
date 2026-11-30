// D-68 (#7): a seller that answers a 3.2 request with 3.3 is refused, at the capability gate and on every response, and
// the qualification kit fails it. Evidence: fixture.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { AdcpClient, InvalidResponseError, servedAbove, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { qualifySeller } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

const BRAND = { domain: "fixture-brand.example" };

async function seller33(run: (url: string, token: string, seller: FixtureSeller) => Promise<void>) {
  const token = randomUUID();
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, served_version: "3.3", accounts: { q: { account_id: "fixture_account_1", brand_domain: BRAND.domain } } });
  const srv = await startAdcpMcpServer({ name: "fixture-3-3", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "q"]]) });
  try { await run(srv.url, token, seller); } finally { await srv.close(); }
}

describe("D-68: a seller that answers a 3.2 request with 3.3", { skip: NO_ADCP }, () => {
  it("served-above is a higher major.minor only; a downshift is not", () => {
    assert.equal(servedAbove("3.2", "3.3"), true);
    assert.equal(servedAbove("3.2", "4.0"), true);
    assert.equal(servedAbove("3.2", "3.2"), false);
    assert.equal(servedAbove("3.3-beta.0", "3.2"), false); // the seller's legitimate downshift (N-11)
    assert.equal(servedAbove(undefined, "3.3"), false); // nothing pinned, nothing to hold the seller to
  });

  it("the client does not act on the answer; a lenient client records it as invalid", async () => {
    await seller33(async (url, token) => {
      const strict = await new AdcpClient(url, token, SCHEMAS).connect();
      const lenient = await new AdcpClient(url, token, SCHEMAS, { strict: false }).connect();
      try {
        await assert.rejects(strict.call("request_proposals", { adcp_version: "3.2", idempotency_key: k("d68-strict"), brief: BRIEF, brand: BRAND }), InvalidResponseError);
        await lenient.call("request_proposals", { adcp_version: "3.2", idempotency_key: k("d68-lenient"), brief: BRIEF, brand: BRAND });
        const e = lenient.transcript.at(-1)!;
        assert.deepEqual([e.response_schema_valid, e.served_adcp_version], [false, "3.3"]);
      } finally { await strict.close(); await lenient.close(); }
    });
  });

  it("Direction B refuses before dispatch when the recorded capabilities say 3.3: no seller mutation", async () => {
    const env = await setup({ served_version: "3.3" });
    try {
      assert.equal(env.config.context.seller_capabilities?.adcp_version, "3.3");
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const before = env.client.inner.transcript.length;
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("d68-create"));
      assert.equal(created.status, 422, JSON.stringify(created.body));
      assert.equal(created.body.operation.status, "REJECTED_PRE_DISPATCH");
      assert.ok(created.body.operation.report.blocking_reasons.some((b: any) => b.rule === "capability.version"));
      assert.equal(env.client.inner.transcript.length, before);
      assert.equal(env.seller.effects.length, 0);
    } finally { await env.close(); }
  });

  it("the qualification kit fails the capability version check and runs no lifecycle", async () => {
    await seller33(async (url, token, seller) => {
      const client = await new AdcpClient(url, token, SCHEMAS, { strict: false }).connect();
      try {
        const r = await qualifySeller(client, { mode: "sandbox", brand: BRAND, account: { account_id: "fixture_account_1" }, run_id: "d68", brief: BRIEF, commitment: { amount: 80000, currency: "USD", start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" } });
        assert.equal(r.passed, false);
        assert.equal(r.checks.find((c) => c.id === "capabilities.version")?.pass, false);
        assert.equal(client.transcript[0]!.request.adcp_version, "3.2");
        assert.equal(seller.effects.length, 0);
      } finally { await client.close(); }
    });
  });
});
