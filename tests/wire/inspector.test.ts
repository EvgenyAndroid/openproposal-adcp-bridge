// The inspector runs every guided scenario live and serves what actually happened. Evidence: fixture.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startDirectionB, startInspector, runScenarios, CLIENT_YAML, type Run } from "@nfa-op-adcp/inspector";
import { NO_ADCP } from "../core/helpers.ts";

const k = (s: string) => `insp-test-${s}-${"0".repeat(16)}`;

describe("inspector scenarios", { skip: NO_ADCP }, () => {
  let run: Run;
  before(async () => { run = await runScenarios(); });

  it("covers the build prompt's seven scenarios plus both directions, with observed outcomes", () => {
    assert.deepEqual(run.scenarios.map((s) => [s.id, s.outcome]), [
      ["initial-quote", "supported"], ["supported-revision", "supported"], ["terms-only-finalize", "refused"], ["fixture-hold", "supported"],
      ["accept-replay", "supported"], ["preflight-rejection", "rejected_before_dispatch"], ["response-loss", "unknown_then_reconciled"],
      ["crash-recovery", "crashed_then_recovered"], ["reverse-direction", "supported"], ["successor-rejected", "successor_rejected"],
    ]);
    assert.ok(run.scenarios.some((s) => s.direction === "A") && run.scenarios.some((s) => s.direction === "B"));
  });

  it("passes every observed check and labels everything as fixture evidence", () => {
    for (const s of run.scenarios) {
      assert.equal(s.evidence, "fixture (simulated)");
      for (const c of s.checks) assert.ok(c.pass, `${s.id}: ${c.label}; observed ${JSON.stringify(s.target.value).slice(0, 600)}`);
      for (const t of s.transcript) if (t.schema_valid !== undefined) assert.ok(t.schema_valid, `${s.id}: ${t.name}`);
    }
  });

  it("never carries a bearer token or a confidential rate", () => {
    const text = JSON.stringify(run);
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(text), "a UUID (token) leaked into the run");
    assert.ok(!/"seller_rate"|"floor"\s*:/.test(text));
  });
});

describe("inspector server", { skip: NO_ADCP }, () => {
  let srv: Awaited<ReturnType<typeof startInspector>>;
  before(async () => { srv = await startInspector(0); });
  after(async () => { await srv?.close(); });

  it("serves a self-contained page with a strict CSP and the live run", async () => {
    const page = await fetch(srv.url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const html = await page.text();
    assert.ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "page references an external host");
    const api = (await (await fetch(srv.url + "api/scenarios")).json()) as Run;
    assert.equal(api.scenarios.length, 10);
  });
});

describe("reconciliation guards", { skip: NO_ADCP }, () => {
  it("only reconciles an unknown outcome, and only for its owner", async () => {
    const env = await startDirectionB();
    try {
      const art = await env.ingest(CLIENT_YAML);
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: art, brief: "Brief." }, k("c"));
      const op = created.body.operation_id;
      const notUnknown = await env.call("POST", `/bridge/v1/operations/${op}/reconcile`, {}, k("r1"));
      assert.equal(notUnknown.body.error.code, "bridge.not_unknown");
      env.lossy.loseNextResponse("refine_proposals");
      const lost = await env.call("POST", `/bridge/v1/proposals/${created.body.bridge_proposal_id}/commands`, { command: "revise", expected_revision: 1 }, k("rev"));
      assert.equal(lost.body.operation.status, "OUTCOME_UNKNOWN");
      const stranger = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("r2"), env.otherToken);
      assert.equal(stranger.status, 404);
      const ok = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("r3"));
      assert.equal(ok.status, 200);
      assert.equal(ok.body.revision, 2);
      assert.equal(env.seller.effects.filter((e) => e.kind === "proposal_created").length, 2); // request + one revise, not two
    } finally {
      await env.close();
    }
  });
});
