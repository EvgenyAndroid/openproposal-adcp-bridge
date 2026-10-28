// Phase 5 preparation: the seller qualification runner, exercised only against local fixtures. Evidence: fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer, type ToolHandler } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller, type FixtureSellerConfig } from "@nfa-op-adcp/fixture-seller";
import { endpointPolicy, qualifySeller, type QualifyOptions } from "@nfa-op-adcp/gateway";
import { termsDigest } from "@nfa-op-adcp/core";
import { CTX, NO_ADCP, ROOT, SCHEMAS } from "../core/helpers.ts";

const OPTS: QualifyOptions = {
  mode: "sandbox", brand: { domain: "fixture-brand.example" }, account: { account_id: "fixture_account_1" }, run_id: "t",
  brief: "Business decision-makers, US, Q4 awareness, fixed CPM.",
  commitment: { amount: 80000, currency: "USD", start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" },
};

async function withSeller(edit: (tools: Record<string, { description: string; handler: ToolHandler }>) => void, run: (client: AdcpClient, seller: FixtureSeller) => Promise<void>, flight_policy: "exact" | "widen" = "exact", extra: Partial<FixtureSellerConfig> = {}) {
  const token = randomUUID();
  const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy, ...extra, accounts: { qualifier: { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
  const tools = seller.tools();
  edit(tools);
  const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools, tokens: new Map([[token, "qualifier"]]) });
  const client = await new AdcpClient(srv.url, token, SCHEMAS).connect();
  try { await run(client, seller); } finally { await client.close(); await srv.close(); }
}
const failed = (r: { checks: { id: string; pass: boolean }[] }) => r.checks.filter((c) => !c.pass).map((c) => c.id);

describe("seller qualification runner (local fixtures only)", { skip: NO_ADCP }, () => {
  it("read-only mode makes no state-mutating call and passes a conforming seller", async () => {
    await withSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, mode: "read_only" });
      assert.deepEqual(failed(r), []);
      assert.deepEqual([...new Set(client.transcript.map((e) => e.tool))], ["get_adcp_capabilities"]);
      assert.equal(seller.effects.length, 0);
    });
  });

  it("sandbox mode runs the lifecycle, declines by default and books nothing", async () => {
    await withSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, OPTS);
      assert.deepEqual(failed(r), [], JSON.stringify(r.checks, null, 1));
      assert.ok(r.checks.some((c) => c.id === "lifecycle.decline"));
      assert.equal(seller.effects.filter((e) => e.kind === "simulated_media_buy").length, 0);
      assert.equal(r.schema_valid_calls, r.calls);
    });
  });

  it("accepts only with the explicit opt-in", async () => {
    await withSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.deepEqual(failed(r), []);
      assert.equal(seller.effects.filter((e) => e.kind === "simulated_media_buy").length, 1);
    });
  });

  it("fails a seller that declares no replay window", async () => {
    await withSeller((tools) => {
      const inner = tools.get_adcp_capabilities!.handler;
      tools.get_adcp_capabilities!.handler = async (a, c) => { const b = structuredClone(await inner(a, c)) as any; delete b.adcp.idempotency.replay_ttl_seconds; return b; };
    }, async (client) => {
      assert.ok(failed(await qualifySeller(client, { ...OPTS, mode: "read_only" })).includes("capabilities.replay_ttl"));
    });
  });

  it("fails a seller that widens the flight, as the bridge's post-condition would", async () => {
    await withSeller(() => {}, async (client) => {
      assert.deepEqual(failed(await qualifySeller(client, OPTS)), ["revise.flight_exact"]);
    }, "widen");
  });

  it("CLI: read-only against a loopback fixture, token from the environment only, never written", async () => {
    const token = randomUUID();
    const seller = new FixtureSeller({ now: () => CTX.evaluated_at, accounts: { qualifier: { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
    const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "qualifier"]]) });
    const dir = mkdtempSync(join(tmpdir(), "nfa-qualify-"));
    try {
      const out = join(dir, "q.json");
      const run = spawn(process.execPath, [join(ROOT, "scripts", "qualify.ts"), "--endpoint", srv.url, "--out", out], { env: { ...process.env, NFA_QUALIFY_TOKEN: token } });
      let stdout = "";
      run.stdout.on("data", (b) => { stdout += String(b); });
      const code = await new Promise<number | null>((r) => run.on("close", r));
      assert.equal(code, 0, stdout);
      assert.match(stdout, /QUALIFIED for the checks run \(read_only\); evidence: fixture/);
      const written = readFileSync(out, "utf8");
      assert.ok(!written.includes(token) && !stdout.includes(token));
      assert.equal(JSON.parse(written).evidence, "fixture");
      assert.equal(seller.effects.length, 0);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("qualification endpoint policy", () => {
  it("allows loopback as fixture evidence and remote https as partner_sandbox; refuses the rest", () => {
    assert.deepEqual(endpointPolicy("http://127.0.0.1:4000/mcp"), { ok: true, evidence: "fixture" });
    assert.deepEqual(endpointPolicy("https://sandbox.partner.example/mcp"), { ok: true, evidence: "partner_sandbox" });
    for (const bad of ["http://sandbox.partner.example/mcp", "https://user:pw@sandbox.partner.example/mcp", "https://sandbox.partner.example/mcp?token=x", "not a url"]) {
      assert.equal(endpointPolicy(bad).ok, false, bad);
    }
  });
});

describe("R2-08: qualification never books past a failed prerequisite", { skip: NO_ADCP }, () => {
  const media = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_media_buy").length;
  const holds = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_inventory_hold").length;

  it("a failed exact-flight revise stops before finalize, even with --accept", async () => {
    await withSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.deepEqual(failed(r), ["revise.flight_exact"]);
      assert.equal(holds(seller), 0);
      assert.equal(media(seller), 0);
    }, "widen");
  });

  it("a finalize that changes the terms is not accepted; the possible hold is reported", async () => {
    await withSeller((tools) => {
      const inner = tools.refine_proposals!.handler;
      tools.refine_proposals!.handler = async (a, c) => {
        const b = structuredClone(await inner(a, c)) as any;
        const p = b.results?.[0]?.proposal;
        if (p) { p.commercial_terms.total_budget.amount += 1; p.terms_digest = termsDigest(p.commercial_terms); }
        return b;
      };
    }, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.ok(failed(r).includes("finalize.terms_unchanged"));
      assert.ok(failed(r).includes("finalize.hold_evidence"));
      assert.equal(media(seller), 0);
    });
  });

  it("a submitted acceptance passes only after get_task_status reports completion", async () => {
    await withSeller(() => {}, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.deepEqual(failed(r), []);
      assert.ok(client.transcript.some((e) => e.tool === "get_task_status"));
      assert.equal(media(seller), 1);
    }, "exact", { async_accept: true, polls_until_complete: 2 });
  });

  it("an acceptance still pending after the poll budget is not a pass", async () => {
    await withSeller(() => {}, async (client) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true, max_task_polls: 2 });
      assert.deepEqual(failed(r), ["lifecycle.accept"]);
    }, "exact", { async_accept: true, polls_until_complete: 10 });
  });
});


describe("R3-04: every failed safety prerequisite stops the lifecycle", { skip: NO_ADCP }, () => {
  const changes = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_inventory_hold" || e.kind === "simulated_media_buy").length;

  it("a replay that does not say replayed stops before revise, finalize and accept", async () => {
    await withSeller((tools) => {
      const inner = tools.request_proposals!.handler;
      tools.request_proposals!.handler = async (a, c) => { const b = structuredClone(await inner(a, c)) as any; if (b.replayed === true) b.replayed = false; return b; };
    }, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      // C-04: the altered replay is also not the original payload.
      assert.deepEqual(failed(r), ["idempotency.replay", "idempotency.replay_payload"]);
      assert.equal(changes(seller), 0);
      assert.ok(!client.transcript.some((e) => e.tool === "refine_proposals" || e.tool === "accept_proposal"));
    });
  });

  it("a failed read-only check means no lifecycle call at all", async () => {
    await withSeller((tools) => {
      const inner = tools.get_adcp_capabilities!.handler;
      tools.get_adcp_capabilities!.handler = async (a, c) => { const b = structuredClone(await inner(a, c)) as any; delete b.adcp.idempotency.replay_ttl_seconds; return b; };
    }, async (client, seller) => {
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.ok(failed(r).includes("capabilities.replay_ttl") && failed(r).includes("lifecycle.not_run"));
      assert.deepEqual([...new Set(client.transcript.map((e) => e.tool))], ["get_adcp_capabilities"]);
      assert.equal(seller.effects.length, 0);
    });
  });

  it("a seller that executes a major-4 request stops the run there", async () => {
    await withSeller(() => {}, async (client, seller) => {
      // Our binding refuses major 4 before any handler runs, so a seller that ignores the version is simulated at the
      // client: the major-4 request reaches the seller as a major-3 one and creates a draft.
      const call = client.call.bind(client);
      client.call = (tool, args) => call(tool, tool === "request_proposals" && args.adcp_major_version === 4 ? { ...args, adcp_major_version: 3 } : args);
      const r = await qualifySeller(client, { ...OPTS, allow_accept: true });
      assert.deepEqual(failed(r), ["version.unsupported_major"]);
      assert.equal(changes(seller), 0);
    });
  });
});
