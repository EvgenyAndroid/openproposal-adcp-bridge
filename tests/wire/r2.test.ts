// Final-sweep review (snapshot 580d250) regressions over real local HTTP and MCP. Each test names its review ID.
// Evidence: fixture (simulated holds and bookings).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { AdcpClient, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { OpBackedSeller, type Store } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS, golden } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const cmd = (env: Env, id: string, body: Record<string, unknown>, key: string) => env.call("POST", `/bridge/v1/proposals/${id}/commands`, body, key);
async function created(env: Env, tag: string) {
  const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
  const c = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`${tag}-create`));
  assert.equal(c.status, 201, JSON.stringify(c.body));
  return c.body.bridge_proposal_id as string;
}

/** A store whose recordIntent waits until `n` callers have arrived: a deterministic race, no sleeps. */
function barrierStore(n: number) {
  let waiting: (() => void)[] = [];
  let armed = false;
  const gate = () => new Promise<void>((resolve) => {
    waiting.push(resolve);
    if (waiting.length >= n) { const all = waiting; waiting = []; armed = false; all.forEach((r) => r()); }
  });
  return {
    arm() { armed = true; },
    wrap: (s: Store): Store => new Proxy(s, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === "recordIntent") return async (...a: unknown[]) => { if (armed) await gate(); return (v as Function).apply(target, a); };
        return typeof v === "function" ? v.bind(target) : v;
      },
    }),
  };
}

describe("R2-01: returned terms are verified before state advances", { skip: NO_ADCP }, () => {
  it("a finalize that changes the budget but keeps the digest never reaches acceptance; the possible hold stays visible", async () => {
    const env = await setup();
    try {
      const id = await created(env, "r201");
      assert.equal((await cmd(env, id, { command: "revise", expected_revision: 1 }, k("r201-rev"))).status, 200);
      env.client.transform.set("refine_proposals", (r) => { r.results[0].proposal.commercial_terms.total_budget.amount = 99999; return r; });
      const fin = await cmd(env, id, { command: "finalize", expected_revision: 2 }, k("r201-fin"));
      assert.notEqual(fin.status, 200);
      assert.equal(fin.body.operation.status, "MANUAL_REVIEW_REQUIRED");
      assert.ok(fin.body.operation.post_condition_failures.includes("finalize.terms_unchanged"));
      const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
      assert.equal(read.body.state, "draft");
      assert.equal(read.body.revision, 2);
      assert.equal(read.body.pending_operation, fin.body.operation.operation_id); // not described as "not applied"
      const acc = await cmd(env, id, { command: "accept", expected_revision: 2 }, k("r201-acc"));
      assert.equal(acc.status, 409);
      assert.equal(env.buys(), 0);
    } finally { await env.close(); }
  });

  it("an accepted snapshot with changed terms under the committed digest is never reported as success", async () => {
    const env = await setup();
    try {
      const id = await env.committed("r201b");
      env.client.transform.set("accept_proposal", (r) => { r.accepted_proposal.commercial_terms.total_budget.amount = 1; return r; });
      const acc = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r201b-acc"));
      assert.notEqual(acc.status, 200);
      assert.equal(acc.body.operation.status, "MANUAL_REVIEW_REQUIRED");
      assert.notEqual((await env.call("GET", `/bridge/v1/proposals/${id}`)).body.state, "accepted");
    } finally { await env.close(); }
  });

  it("valid unchanged terms still complete", async () => {
    const env = await setup();
    try {
      const id = await env.committed("r201c");
      assert.equal((await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r201c-acc"))).status, 200);
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });
});

describe("R2-02: the client's intent is enforced at every commitment boundary", { skip: NO_ADCP }, () => {
  it("request -> finalize -> accept cannot book the seller's opening 50,000 offer for an 80,000 request", async () => {
    const env = await setup();
    try {
      const id = await created(env, "r202");
      const calls = env.client.inner.transcript.length;
      const fin = await cmd(env, id, { command: "finalize", expected_revision: 1 }, k("r202-fin"));
      assert.equal(fin.status, 422, JSON.stringify(fin.body));
      assert.equal(fin.body.operation.status, "REJECTED_PRE_DISPATCH");
      assert.equal(fin.body.operation.report.blocking_reasons[0].rule, "intent.not_met");
      assert.equal(env.client.inner.transcript.length, calls); // the seller is never asked
      const acc = await cmd(env, id, { command: "accept", expected_revision: 1 }, k("r202-acc"));
      assert.equal(acc.status, 422);
      assert.equal(env.buys(), 0);
    } finally { await env.close(); }
  });

  it("an initial offer that already meets every constraint may skip revise", async () => {
    const env = await setup();
    try {
      // The client asks for exactly what the seller opens with (50,000 USD, 2 to 30 November).
      const opening = CLIENT_YAML.replace(/amount:\s+80000\.00/, "amount:          50000.00").replace(/flight_end:\s+"2026-12-21T23:59:59-05:00"/, 'flight_end:      "2026-11-30T23:59:59-05:00"');
      assert.notEqual(opening, CLIENT_YAML);
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: opening })).body.artifact_id;
      const c = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r202b-create"));
      const fin = await cmd(env, c.body.bridge_proposal_id, { command: "finalize", expected_revision: 1 }, k("r202b-fin"));
      assert.equal(fin.status, 200, JSON.stringify(fin.body.operation?.report?.blocking_reasons ?? fin.body));
      assert.equal((await cmd(env, c.body.bridge_proposal_id, { command: "accept", expected_revision: 2 }, k("r202b-acc"))).status, 200);
    } finally { await env.close(); }
  });

  it("a revise that returns an unsupported binding term is refused at the boundary", async () => {
    const env = await setup();
    try {
      const id = await created(env, "r202c");
      env.client.transform.set("refine_proposals", (r) => {
        const p = r.results[0].proposals[0];
        p.commercial_terms.purchases[0].impressions = 999999;
        return r; // digest left stale as well; either way the successor is refused
      });
      const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k("r202c-rev"));
      assert.equal(rev.status, 422);
      assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED");
      assert.equal((await env.call("GET", `/bridge/v1/proposals/${id}`)).body.revision, 1);
    } finally { await env.close(); }
  });
});

for (const durable of [false, true]) {
  describe(`R2-03: one owner per proposal (${durable ? "PgStore" : "MemoryStore"})`, { skip: NO_ADCP }, () => {
    it("parallel revise and finalize at the same revision: only the winner reaches the seller", async () => {
      const barrier = barrierStore(2);
      const env = await setup({}, { durable, wrapStore: barrier.wrap });
      try {
        const id = await created(env, "r203");
        await cmd(env, id, { command: "revise", expected_revision: 1 }, k("r203-rev0"));
        const before = env.client.inner.transcript.filter((e) => e.tool === "refine_proposals").length;
        barrier.arm();
        const [a, b] = await Promise.all([
          cmd(env, id, { command: "revise", expected_revision: 2 }, k("r203-a")),
          cmd(env, id, { command: "finalize", expected_revision: 2 }, k("r203-b")),
        ]);
        const statuses = [a.status, b.status].sort();
        assert.deepEqual(statuses, [200, 409], JSON.stringify([a.body, b.body]));
        assert.equal(env.client.inner.transcript.filter((e) => e.tool === "refine_proposals").length - before, 1);
        const loser = a.status === 409 ? a : b;
        assert.equal(loser.body.error.code, "bridge.revision_conflict");
        const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
        assert.equal(read.body.pending_operation, undefined);
        assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, b.status === 200 ? 1 : 0);
      } finally { await env.close(); }
    });

    it("parallel accept and decline: one owner, one coherent result", async () => {
      const barrier = barrierStore(2);
      const env = await setup({}, { durable, wrapStore: barrier.wrap });
      try {
        const id = await env.committed("r203c");
        barrier.arm();
        const [a, d] = await Promise.all([
          cmd(env, id, { command: "accept", expected_revision: 3 }, k("r203c-acc")),
          cmd(env, id, { command: "decline", expected_revision: 3, reason: "timing" }, k("r203c-dec")),
        ]);
        assert.deepEqual([a.status, d.status].sort(), [200, 409]);
        const state = (await env.call("GET", `/bridge/v1/proposals/${id}`)).body.state;
        assert.equal(state, a.status === 200 ? "accepted" : "declined");
        assert.equal(env.buys(), a.status === 200 ? 1 : 0);
      } finally { await env.close(); }
    });
  });
}

describe("R2-04: every crash point recovers to a settled, replayable result", { skip: NO_ADCP }, () => {
  it("a crash before the intent is recorded: the same-key retry runs once", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("r204a");
      env.config.faults!.crash = "before_intent";
      assert.equal((await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r204a-acc"))).status, 0);
      await env.restart();
      const retry = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r204a-acc"));
      assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("a crash after settlement: the retry replays the settled reply, never in-flight", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("r204b");
      env.config.faults!.crash = "after_settle";
      assert.equal((await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r204b-acc"))).status, 0);
      await env.restart();
      assert.deepEqual((await env.api.recover()).recovered, []);
      const retry = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r204b-acc"));
      assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.equal(retry.replayed, true);
      assert.equal(retry.body.state, "accepted");
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("a recovered create replays the create reply shape (201)", async () => {
    const env = await setup({}, { durable: true });
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      env.config.faults!.crash = "after_remote_effect";
      assert.equal((await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r204c-create"))).status, 0);
      await env.restart();
      await env.api.recover();
      const retry = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r204c-create"));
      assert.equal(retry.status, 201, JSON.stringify(retry.body));
      assert.ok(retry.body.bridge_proposal_id && retry.body.adcp_proposal_id);
    } finally { await env.close(); }
  });
});

describe("R2-11: Direction A replays a refine after its source is declined", { skip: NO_ADCP }, () => {
  it("returns the original refine result for the original key; a new key still fails", async () => {
    const token = randomUUID();
    const { buyer: _b, brief_text: _t, evaluated_at: _e, ...context } = CTX;
    const seller = new OpBackedSeller({ now: () => CTX.evaluated_at, offer: golden(), context, accounts: { "buyer-agent": { account: { account_id: "fixture_account_1" }, brand: { domain: "fixture-brand.example" } } } });
    const server = await startAdcpMcpServer({ name: "nfa-op-adcp-gateway", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "buyer-agent"]]) });
    const client = await new AdcpClient(server.url, token, SCHEMAS).connect();
    try {
      const req = await client.call("request_proposals", { adcp_version: "3.2", idempotency_key: k("r211-req"), brief: "Brief.", brand: { domain: "fixture-brand.example" } });
      const draft = (req.proposals as any[])[0];
      const refine = { adcp_version: "3.2", idempotency_key: k("r211-rev"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: 120000, max: 120000, currency: "USD" } } }] };
      const first = await client.call("refine_proposals", refine);
      assert.equal((first.results as any[])[0].outcome, "revised");
      await client.call("decline_proposals", { adcp_version: "3.2", idempotency_key: k("r211-dec"), declines: [{ proposal_id: draft.proposal_id, reason: "timing" }] });
      const replay = await client.call("refine_proposals", refine);
      assert.equal(replay.replayed, true, JSON.stringify(replay));
      assert.deepEqual((replay.results as any[])[0], (first.results as any[])[0]);
      const fresh = await client.call("refine_proposals", { ...refine, idempotency_key: k("r211-rev2") });
      assert.equal(fresh.status, "failed");
    } finally { await client.close(); await server.close(); }
  });
});

describe("R2-01: a schema-invalid seller response is never acted on", { skip: NO_ADCP }, () => {
  it("the strict client throws after recording it (the Bridge API maps any thrown call to OUTCOME_UNKNOWN); a lenient client returns it", async () => {
    const { InvalidResponseError } = await import("@nfa-op-adcp/adcp-binding");
    const client = new AdcpClient("http://127.0.0.1:9/mcp", "unused", SCHEMAS);
    // Stand in for the MCP transport: a finalize answer missing its required `results`.
    (client as any).client = { callTool: async () => ({ structuredContent: { status: "completed", adcp_version: "3.2" } }) };
    const valid = { adcp_version: "3.2", idempotency_key: "k".repeat(16), refinements: [{ proposal_id: "p1", action: "finalize" }] };
    await assert.rejects(client.call("refine_proposals", valid), InvalidResponseError);
    assert.equal(client.transcript.at(-1)?.response_schema_valid, false);
    const lenient = new AdcpClient("http://127.0.0.1:9/mcp", "unused", SCHEMAS, { strict: false });
    (lenient as any).client = (client as any).client;
    assert.deepEqual(await lenient.call("refine_proposals", {}), { status: "completed", adcp_version: "3.2" });
  });
  it("the strict client refuses a schema-invalid request before sending it (nothing reaches the transport or the transcript)", async () => {
    const { InvalidRequestError } = await import("@nfa-op-adcp/adcp-binding");
    const client = new AdcpClient("http://127.0.0.1:9/mcp", "unused", SCHEMAS);
    let sent = 0;
    (client as any).client = { callTool: async () => { sent++; return { structuredContent: {} }; } };
    // get_products without its required buying_mode (second-pass review of 86284ec).
    await assert.rejects(client.call("get_products", { adcp_version: "3.2", brief: "x" }), (e: Error) => e instanceof InvalidRequestError && /buying_mode/.test(e.message));
    assert.equal(sent, 0);
    assert.equal(client.transcript.length, 0);
  });
});
