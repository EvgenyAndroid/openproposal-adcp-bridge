// Residuals of the independent closure review of 03890c8: C-01 (full BrandKey), C-02 (coherent terminal task
// artifacts), C-04 (semantic qualification) and the fixture follow-ups DF-01 / DF-02. Each case is the reviewer's
// schedule with the corrected expectation, next to a valid control. Evidence: fixture (MemoryStore, local MCP).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { AdcpClient, adcpError, startAdcpMcpServer, type AdcpBody } from "@nfa-op-adcp/adcp-binding";
import { brandCondition, checkSuccessor, termsDigest } from "@nfa-op-adcp/core";
import { FixtureSeller, type FixtureSellerConfig } from "@nfa-op-adcp/fixture-seller";
import { QUALIFY_CLIENT_OPTIONS, qualifySeller, type QualifyOptions } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP, SCHEMAS } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const accept = { command: "accept", expected_revision: 3 };

/** Rewrites one tool's answer on the client's MCP transport, after the server's own validation. */
function hook(env: Env, tool: string, edit: (body: any, args: any) => { body: any; envelope?: Record<string, unknown> } | void) {
  const wire = (env.client.inner as any).client, original = wire.callTool.bind(wire);
  wire.callTool = async (params: any, ...rest: any[]) => {
    if (params.name !== tool) return original(params, ...rest);
    const res = await original(params, ...rest), body = structuredClone(res.structuredContent);
    const replacement = edit(body, params.arguments), b = replacement?.body ?? body;
    return { ...res, ...(replacement?.envelope ?? {}), structuredContent: b, content: [{ type: "text", text: JSON.stringify(b) }] };
  };
  return () => { wire.callTool = original; };
}
const rebrand = (s: any, brand: unknown) => { s.commercial_terms.brand = brand; s.terms_digest = termsDigest(s.commercial_terms); };
const fence = async (env: Env, id: string, opId: string) => {
  const p = (await env.store.getProposal(id))!;
  return { pending: p.pending_operation ?? null, outbox: (await env.store.openOutbox()).length, revision: p.revision, state: p.state, op: opId };
};

describe("C-01: the whole BrandKey binds every snapshot (R8-02 residual)", { skip: NO_ADCP }, () => {
  const base = { domain: "fixture-brand.example" };
  const snap = (brand: unknown) => { const s: any = { commercial_terms: { brand, purchases: [] } }; s.terms_digest = termsDigest(s.commercial_terms); return s; };
  const fails = (expected: unknown, got: unknown) => checkSuccessor(snap(got), [brandCondition(expected)]).includes("intent.brand");

  it("added, removed or changed brand_id and countries are refused; country order alone is not a change", () => {
    assert.equal(fails(base, { ...base, brand_id: "another_brand" }), true, "brand_id added");
    assert.equal(fails({ ...base, brand_id: "house" }, base), true, "brand_id removed");
    assert.equal(fails({ ...base, brand_id: "house" }, { ...base, brand_id: "other" }), true, "brand_id changed");
    assert.equal(fails(base, { ...base, countries: ["CA"] }), true, "countries added");
    assert.equal(fails({ ...base, countries: ["US"] }, base), true, "countries removed");
    assert.equal(fails({ ...base, countries: ["US"] }, { ...base, countries: ["CA"] }), true, "countries changed");
    assert.equal(fails({ ...base, countries: ["US"] }, { ...base, countries: ["CA", "US"] }), true, "country added to the set");
    assert.equal(fails({ ...base, countries: ["CA", "US"] }, { ...base, countries: ["US", "CA"] }), false, "same set, other order");
    assert.equal(fails({ ...base, brand_id: "house", countries: ["US"] }, { countries: ["US"], brand_id: "house", ...base }), false, "same key, other field order");
    assert.equal(fails(base, base), false, "domain-only identity");
    assert.equal(fails(base, { domain: "another-advertiser.example" }), true, "domain changed");
  });

  // The reviewer's wire schedule: a schema-valid, honestly redigested revision with another qualifier.
  for (const [mode, expected, changed] of [
    ["brand_id added", base, { ...base, brand_id: "another_brand" }],
    ["countries added", base, { ...base, countries: ["CA"] }],
    ["countries changed", { ...base, countries: ["US"] }, { ...base, countries: ["CA"] }],
  ] as const) {
    it(`a revision with ${mode} is SUCCESSOR_REJECTED before finalize; nothing is held or bought`, async () => {
      const env = await setup();
      try {
        (env.config.principals["buyer-agent"] as any).brand = expected;
        const open = hook(env, "request_proposals", (b) => rebrand(b.proposals[0], expected));
        const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
        const c = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`c01-${mode.replaceAll(" ", "-")}-create`));
        assert.equal(c.status, 201, JSON.stringify(c.body));
        open();
        hook(env, "refine_proposals", (b) => rebrand(b.results[0].proposals[0], changed));
        const rev = await env.call("POST", `/bridge/v1/proposals/${c.body.bridge_proposal_id}/commands`, { command: "revise", expected_revision: 1 }, k(`c01-${mode.replaceAll(" ", "-")}-revise`));
        assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED", JSON.stringify(rev.body));
        assert.ok(rev.body.operation.post_condition_failures.includes("intent.brand"));
        assert.ok(env.client.inner.transcript.every((e) => e.response_schema_valid), "every reply was schema-valid");
        assert.equal(env.buys(), 0);
      } finally { await env.close(); }
    });
  }

  // The fixture echoes the request's brand; only the opening draft is reordered, since later steps send no draft digest.
  it("a reordered country set still books (valid control), and the intent records the canonical set", async () => {
    const env = await setup();
    try {
      (env.config.principals["buyer-agent"] as any).brand = { ...base, countries: ["US", "CA"] };
      const open = hook(env, "request_proposals", (b) => rebrand(b.proposals[0], { ...base, countries: ["CA", "US"] }));
      const id = await env.committed("c01-order");
      open();
      const acc = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("c01-order-accept"));
      assert.equal(acc.body.operation.status, "CONFIRMED", JSON.stringify(acc.body));
      assert.deepEqual((await env.store.getProposal(id))!.intent!.find((c) => c.id === "intent.brand")!.expected, { ...base, countries: ["CA", "US"] });
    } finally { await env.close(); }
  });

  it("an acceptance with a changed country set is never booked: manual review, fence kept", async () => {
    const env = await setup();
    try {
      (env.config.principals["buyer-agent"] as any).brand = { ...base, countries: ["US"] };
      const id = await env.committed("c01-accept");
      hook(env, "accept_proposal", (b) => { if (b.accepted_proposal) rebrand(b.accepted_proposal, { ...base, countries: ["CA"] }); });
      const acc = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("c01-accept-accept"));
      assert.equal(acc.body.operation.status, "MANUAL_REVIEW_REQUIRED", JSON.stringify(acc.body));
      assert.ok(acc.body.operation.post_condition_failures.includes("intent.brand"));
      assert.notEqual((await env.store.getProposal(id))!.state, "accepted");
    } finally { await env.close(); }
  });
});

describe("C-02: a terminal task status settles only when its artifacts agree (R8-04 residual)", { skip: NO_ADCP }, () => {
  const cases: [string, (b: any) => void, string][] = [
    ["failed with a successful canonical acceptance", (b) => { b.status = "failed"; b.error = { code: "TASK_FAILED", message: "terminal failure" }; }, "MANUAL_REVIEW_REQUIRED"],
    ["rejected with a successful canonical acceptance", (b) => { b.status = "rejected"; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed whose error summary disagrees with the canonical error", (b) => { b.status = "failed"; b.error = { code: "TASK_FAILED", message: "first error" }; b.result = adcpError("PERMISSION_DENIED", "different error", "terminal"); }, "MANUAL_REVIEW_REQUIRED"],
    ["completed with a fatal canonical result", (b) => { b.result = adcpError("PERMISSION_DENIED", "denied", "terminal"); }, "MANUAL_REVIEW_REQUIRED"],
    ["completed with an error summary", (b) => { b.error = { code: "TASK_FAILED", message: "terminal failure" }; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed, status only (legacy summary, no result): control", (b) => { b.status = "failed"; delete b.result; delete b.completed_at; b.error = { code: "TASK_FAILED", message: "terminal failure" }; }, "REJECTED_BY_UPSTREAM"],
    ["failed with a consistent canonical error and summary: control", (b) => { b.status = "failed"; b.result = adcpError("PERMISSION_DENIED", "denied", "terminal"); b.error = { code: "PERMISSION_DENIED", message: "denied" }; }, "REJECTED_BY_UPSTREAM"],
    ["completed with its successful result: control", () => {}, "CONFIRMED"],
    // Verification of 933b0fd: the classifier also needs terminality, every canonical failure shape, and agreement
    // among the canonical errors and the summary (details compared canonically where both state them).
    ["completed whose result is still submitted", (b) => { b.result = { status: "submitted", task_id: "still_running" }; }, "MANUAL_REVIEW_REQUIRED"],
    ["completed with a payload-only canonical failure (errors[], no adcp_error)", (b) => { b.result = { status: "failed", errors: [{ code: "PERMISSION_DENIED", message: "denied", recovery: "terminal" }] }; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed with adcp_error and errors[] that disagree", (b) => { b.status = "failed"; b.result = adcpError("PERMISSION_DENIED", "denied", "terminal"); b.result.errors = [{ code: "TASK_FAILED", message: "different fatal error", recovery: "terminal" }]; b.error = { code: "PERMISSION_DENIED", message: "denied" }; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed whose summary details disagree with the canonical details", (b) => { b.status = "failed"; b.result = adcpError("PERMISSION_DENIED", "denied", "terminal", { details: { operation: "accept_proposal" } }); b.error = { code: "PERMISSION_DENIED", message: "denied", details: { operation: "request_proposals" } }; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed with a payload-only canonical failure and a matching summary: control", (b) => { b.status = "failed"; b.result = { status: "failed", errors: [{ code: "PERMISSION_DENIED", message: "denied", recovery: "terminal" }] }; b.error = { code: "PERMISSION_DENIED", message: "denied" }; }, "REJECTED_BY_UPSTREAM"],
    ["rejected with a payload-only canonical failure and a matching summary: control", (b) => { b.status = "rejected"; b.result = { status: "failed", errors: [{ code: "PERMISSION_DENIED", message: "denied", recovery: "terminal" }] }; b.error = { code: "PERMISSION_DENIED", message: "denied" }; }, "REJECTED_BY_UPSTREAM"],
    ["failed with matching details on both sides: control", (b) => { b.status = "failed"; b.result = adcpError("PERMISSION_DENIED", "denied", "terminal", { details: { operation: "accept_proposal", specific_context: { a: 1, b: 2 } } }); b.error = { code: "PERMISSION_DENIED", message: "denied", details: { specific_context: { b: 2, a: 1 }, operation: "accept_proposal" } }; }, "REJECTED_BY_UPSTREAM"],
  ];
  for (const [name, edit, expected] of cases) {
    it(`${name} → ${expected}`, async () => {
      const env = await setup({ async_accept: true, polls_until_complete: 1 });
      try {
        const id = await env.committed(`c02-${expected}-${name.length}`);
        const start = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`c02-${name.length}-accept`));
        assert.equal(start.body.operation.status, "RECONCILING");
        const opId = start.body.operation.operation_id;
        hook(env, "get_task_status", (b) => { edit(b); });
        const r = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k(`c02-${name.length}-rec`));
        assert.equal(r.body.operation.status, expected, JSON.stringify(r.body.operation.reconciliation));
        assert.equal(env.client.inner.transcript.findLast((e) => e.tool === "get_task_status")!.response_schema_valid, true, "the poll itself was schema-valid");
        const f = await fence(env, id, opId);
        if (expected === "MANUAL_REVIEW_REQUIRED") assert.deepEqual([f.pending, f.outbox, f.revision], [opId, 1, 3], "the uncertainty fence is kept");
        if (expected === "REJECTED_BY_UPSTREAM") assert.deepEqual([f.pending, f.outbox, f.revision], [null, 0, 3]);
        if (expected === "CONFIRMED") assert.equal(f.state, "accepted");
      } finally { await env.close(); }
    });
  }

  // The reviewer's async finalize schedule: accept has downstream defenses, finalize did not. The fixture finalizes
  // synchronously (one hold), and the transport answers with a submitted acknowledgement instead.
  for (const [mode, expected] of [["the result is still submitted", "MANUAL_REVIEW_REQUIRED"], ["the result is the finalized refinement: control", "CONFIRMED"]] as const) {
    it(`async finalize, completed poll where ${mode} → ${expected}`, async () => {
      const env = await setup();
      try {
        const tag = expected === "CONFIRMED" ? "ctl" : "sub";
        const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
        const id = (await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`c02f-${tag}-create`))).body.bridge_proposal_id;
        assert.equal((await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k(`c02f-${tag}-revise`))).status, 200);
        let terminal: any;
        const fin = hook(env, "refine_proposals", (b) => { terminal = structuredClone(b); return { body: { status: "submitted", task_id: "synthetic_finalize_task" } }; });
        const start = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, k(`c02f-${tag}-finalize`));
        fin();
        assert.equal(start.body.operation.status, "RECONCILING", JSON.stringify(start.body));
        const opId = start.body.operation.operation_id;
        assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, 1, "the seller holds inventory");
        const poll = { task_id: "synthetic_finalize_task", task_type: "refine_proposals", protocol: "media-buy", status: "completed", created_at: "2026-10-25T00:00:00Z", updated_at: "2026-10-25T00:00:00Z",
          result: expected === "CONFIRMED" ? terminal : { status: "submitted", task_id: "synthetic_finalize_task" } };
        hook(env, "get_task_status", () => ({ body: poll, envelope: { isError: false } }));
        const r = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k(`c02f-${tag}-rec`));
        assert.equal(r.body.operation.status, expected, JSON.stringify(r.body.operation.reconciliation));
        assert.ok(env.client.inner.transcript.every((e) => e.response_schema_valid), "every answer passes the strict schemas");
        const f = await fence(env, id, opId);
        if (expected === "MANUAL_REVIEW_REQUIRED") assert.deepEqual([f.pending, f.outbox, f.revision, f.state], [opId, 1, 2, "draft"], "the hold stays fenced");
        else assert.deepEqual([f.pending, f.outbox, f.revision, f.state], [null, 0, 3, "committed"]);
      } finally { await env.close(); }
    });
  }
});

describe("C-04: qualification fails a schema-valid but inconsistent seller", { skip: NO_ADCP }, () => {
  const OPTS: QualifyOptions = {
    mode: "sandbox", allow_accept: true, brand: { domain: "fixture-brand.example" }, account: { account_id: "fixture_account_1" }, run_id: "c04",
    brief: "Business decision-makers, US, Q4 awareness, fixed CPM.",
    commitment: { amount: 80000, currency: "USD", start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" },
  };
  const action = (a: AdcpBody) => (a.refinements as any[] | undefined)?.[0]?.action;
  async function qualify(corrupt: (tool: string, args: AdcpBody, body: any) => void, extra: Partial<FixtureSellerConfig> = {}, opts: Partial<QualifyOptions> = {}) {
    const token = randomUUID();
    const seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", ...extra, accounts: { qualifier: { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
    const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([[token, "qualifier"]]) });
    const client = await new AdcpClient(srv.url, token, SCHEMAS, QUALIFY_CLIENT_OPTIONS).connect();
    const mcp = (client as any).client, callTool = mcp.callTool.bind(mcp);
    mcp.callTool = async (req: { name: string; arguments: AdcpBody }, ...rest: unknown[]) => {
      const res = await callTool(req, ...rest);
      if (res.structuredContent) { res.structuredContent = structuredClone(res.structuredContent); corrupt(req.name, req.arguments, res.structuredContent); }
      return res;
    };
    try {
      const report = await qualifySeller(client, { ...OPTS, ...opts });
      return { report, failed: report.checks.filter((c) => !c.pass).map((c) => c.id), tools: client.transcript.map((e) => e.tool), valid: client.transcript.every((e) => e.response_schema_valid), seller, polls: client.transcript.filter((e) => e.tool === "get_task_status").map((e) => e.request) };
    } finally { await client.close(); await srv.close(); }
  }
  const buys = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_media_buy").length;
  const holds = (s: FixtureSeller) => s.effects.filter((e) => e.kind === "simulated_inventory_hold").length;

  it("outer media_buy_id differing from the accepted snapshot's fails accept.binding", async () => {
    const r = await qualify((t, _a, b) => { if (t === "accept_proposal" && b.status === "completed") b.media_buy_id = "another-media-buy"; });
    assert.equal(r.valid, true);
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["accept.binding"]);
  });

  it("a purchase binding naming the wrong product fails accept.binding", async () => {
    const r = await qualify((t, _a, b) => { if (t === "accept_proposal" && b.status === "completed") b.purchase_bindings[0].product_id = "another-product"; });
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["accept.binding"]);
  });

  it("a completed poll for another task fails task.correlated and stops; polls carry include_result and the account", async () => {
    const r = await qualify((t, _a, b) => { if (t === "get_task_status") b.task_id = "unrelated-task"; }, { async_accept: true, polls_until_complete: 1 });
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["task.correlated"]);
    assert.equal(r.tools.at(-1), "get_task_status");
    assert.deepEqual(r.polls.map((p) => [p.include_result, p.account]), [[true, { account_id: "fixture_account_1" }]]);
  });

  it("an honestly redigested draft for another brand stops before revise, finalize or accept", async () => {
    const r = await qualify((t, _a, b) => { if (t === "request_proposals") for (const p of b.proposals ?? []) rebrand(p, { domain: "different-brand.example" }); });
    assert.equal(r.report.passed, false);
    assert.ok(r.failed.includes("brand.draft"), r.failed.join());
    assert.ok(!r.tools.includes("refine_proposals") && !r.tools.includes("accept_proposal"));
    assert.equal(holds(r.seller), 0);
  });

  it("a finalize answering for another source proposal fails lineage and is never accepted", async () => {
    const r = await qualify((t, a, b) => { if (t === "refine_proposals" && action(a) === "finalize") b.results[0].source_proposal_id = "another-proposal"; });
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["lineage.finalized", "finalize.hold_evidence"]);
    assert.ok(!r.tools.includes("accept_proposal"));
    assert.equal(buys(r.seller), 0);
  });

  // Verification of 933b0fd: two further schema-valid contradictions.
  it("a completed poll with a successful result and a TASK_FAILED summary fails before its result is used", async () => {
    const r = await qualify((t, _a, b) => { if (t === "get_task_status" && b.status === "completed") b.error = { code: "TASK_FAILED", message: "terminal failure" }; }, { async_accept: true, polls_until_complete: 1 });
    assert.equal(r.valid, true);
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["lifecycle.accept"]);
    assert.match(r.report.checks.find((c) => c.id === "lifecycle.accept")!.detail, /conflict/);
  });

  it("a replay that changes only the draft's brand (honest digest, same id) stops before conflict, revise, finalize or accept", async () => {
    const r = await qualify((t, _a, b) => { if (t === "request_proposals" && b.replayed) for (const p of b.proposals ?? []) rebrand(p, { domain: "different-brand.example" }); });
    assert.equal(r.valid, true);
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.failed, ["idempotency.replay_payload"]);
    assert.deepEqual(r.tools, ["get_adcp_capabilities", "request_proposals", "request_proposals", "request_proposals"], "no call after the replay");
    assert.equal(holds(r.seller), 0);
  });

  // Q-01 (verification of fc836fa): the replay comparison covers the cached task payload, not the response-time
  // envelope (`replayed`, the protocol-generated `message`, `timestamp`). Lifecycle calls after the replay mean it passed.
  const replayOf = (t: string, b: any) => t === "request_proposals" && b.replayed === true;
  const reverseKeys = (o: any): any => Array.isArray(o) ? o.map(reverseKeys) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, reverseKeys(v)])) : o;
  const stoppedAtReplay = (r: Awaited<ReturnType<typeof qualify>>) => {
    assert.equal(r.valid, true);
    assert.equal(r.report.passed, false);
    assert.deepEqual(r.tools, ["get_adcp_capabilities", "request_proposals", "request_proposals", "request_proposals"], "no conflict probe and no lifecycle call after the replay");
    assert.equal(holds(r.seller), 0);
  };
  for (const [name, corrupt] of [
    ["only the replay's protocol message differs", (t: string, _a: AdcpBody, b: any) => { if (t === "request_proposals" && b.proposals) b.message = b.replayed ? "Returning the cached proposal." : "Found one matching proposal."; }],
    ["original and replay carry the same message", (t: string, _a: AdcpBody, b: any) => { if (t === "request_proposals" && b.proposals) b.message = "Found one matching proposal."; }],
    ["the replay's JSON keys are in another order", (t: string, _a: AdcpBody, b: any) => { if (replayOf(t, b)) { const r = reverseKeys(b); for (const k of Object.keys(b)) delete b[k]; Object.assign(b, r); } }],
  ] as const) {
    it(`Q-01: a replay where ${name} still qualifies`, async () => {
      const r = await qualify(corrupt);
      assert.equal(r.valid, true);
      assert.equal(r.report.passed, true, r.failed.join());
      assert.equal(buys(r.seller), 1);
    });
  }
  const fullBrand = { domain: "fixture-brand.example", brand_id: "house", countries: ["CA", "US"] };
  for (const [name, corrupt, opts] of [
    ["changes the draft's expiry", (t: string, _a: AdcpBody, b: any) => { if (replayOf(t, b)) b.proposals[0].expires_at = new Date(Date.parse(b.proposals[0].expires_at) + 1000).toISOString(); }, {}],
    ["changes a cached product", (t: string, _a: AdcpBody, b: any) => { if (replayOf(t, b)) b.products[0].name = "Different cached product name"; }, {}],
    ["reorders a cached array (the country set) under an honest digest", (t: string, _a: AdcpBody, b: any) => { if (replayOf(t, b)) rebrand(b.proposals[0], { ...fullBrand, countries: ["US", "CA"] }); }, { brand: fullBrand }],
    ["changes its task status", (t: string, _a: AdcpBody, b: any) => { if (replayOf(t, b)) delete b.status; }, {}],
  ] as const) {
    it(`Q-01: a replay that ${name} fails idempotency.replay_payload before anything else`, async () => {
      const r = await qualify(corrupt, {}, opts);
      stoppedAtReplay(r);
      assert.deepEqual(r.failed, ["idempotency.replay_payload"]);
    });
  }
  it("Q-01: a replay without its marker still fails idempotency.replay before anything else", async () => {
    const r = await qualify((t, _a, b) => { if (replayOf(t, b)) delete b.replayed; });
    stoppedAtReplay(r);
    assert.deepEqual(r.failed, ["idempotency.replay"]);
  });

  it("valid synchronous and asynchronous sellers still pass (controls)", async () => {
    for (const extra of [{}, { async_accept: true, polls_until_complete: 2 }]) {
      const r = await qualify(() => {}, extra);
      assert.equal(r.report.passed, true, r.failed.join());
      assert.equal(buys(r.seller), 1);
    }
  });
});

describe("DF-01 / DF-02: fixture refinement ownership and all-or-none finalize batches", { skip: NO_ADCP }, () => {
  const BRAND = { domain: "fixture-brand.example" };
  async function twoAccounts(run: (h: { seller: FixtureSeller; owner: AdcpClient; other: AdcpClient; setNow: (v: string | (() => string)) => void }) => Promise<void>) {
    let now: string | (() => string) = CTX.evaluated_at;
    const seller = new FixtureSeller({ now: () => (typeof now === "function" ? now() : now), accounts: { owner: { account_id: "owner-account", brand_domain: BRAND.domain }, other: { account_id: "other-account", brand_domain: BRAND.domain } } });
    const srv = await startAdcpMcpServer({ name: "fixture-native-seller", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([["owner-token", "owner"], ["other-token", "other"]]) });
    const owner = await new AdcpClient(srv.url, "owner-token", SCHEMAS).connect();
    const other = await new AdcpClient(srv.url, "other-token", SCHEMAS).connect();
    try {
      await run({ seller, owner, other, setNow: (v) => { now = v; } });
      assert.ok([...owner.transcript, ...other.transcript].every((e) => e.response_schema_valid), "every answer passes the pinned schema");
    } finally { await owner.close(); await other.close(); await srv.close(); }
  }
  const call = (c: AdcpClient, tool: string, args: AdcpBody) => c.call(tool, { adcp_version: "3.2", idempotency_key: `df-${randomUUID()}`, ...args });
  const draft = async (c: AdcpClient) => ((await call(c, "request_proposals", { brief: BRIEF, brand: BRAND })).proposals as any[])[0];
  const refine = (c: AdcpClient, refinements: AdcpBody[]) => call(c, "refine_proposals", { refinements });

  it("DF-01: a same-brand foreign account can neither revise nor hold the draft; its owner still finalizes", async () => {
    await twoAccounts(async ({ seller, owner, other }) => {
      const d = await draft(owner);
      const before = seller.effects.length;
      const rev = await refine(other, [{ proposal_id: d.proposal_id, action: "revise", constraints: { total_budget: { min: 120000, max: 120000, currency: "USD" } } }]);
      const fin = await refine(other, [{ proposal_id: d.proposal_id, action: "finalize" }]);
      assert.equal((rev.adcp_error as any)?.code, "PERMISSION_DENIED");
      assert.equal((fin.adcp_error as any)?.code, "PERMISSION_DENIED");
      assert.equal(seller.effects.length, before);
      const own = await refine(owner, [{ proposal_id: d.proposal_id, action: "finalize" }]);
      assert.equal((own.results as any[])[0].outcome, "finalized");
    });
  });

  it("DF-02: a live-first, expired-second finalize batch is refused typed, before any hold; a valid batch holds both", async () => {
    await twoAccounts(async ({ seller, owner, setNow }) => {
      const older = await draft(owner);
      setNow("2026-10-26T00:00:00Z");
      const newer = await draft(owner);
      setNow(older.expires_at);
      const held = () => seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length;
      const before = held();
      const batch = await refine(owner, [{ proposal_id: newer.proposal_id, action: "finalize" }, { proposal_id: older.proposal_id, action: "finalize" }]);
      assert.equal((batch.adcp_error as any)?.code, "INVALID_STATE", JSON.stringify(batch));
      assert.equal(held(), before, "no hold was created");
      setNow(CTX.evaluated_at);
      const a = await draft(owner), b = await draft(owner);
      const ok = await refine(owner, [{ proposal_id: a.proposal_id, action: "finalize" }, { proposal_id: b.proposal_id, action: "finalize" }]);
      assert.deepEqual((ok.results as any[]).map((r) => r.outcome), ["finalized", "finalized"]);
      assert.equal(held(), before + 2);
    });
  });

  // The reviewer's supplemental clock: the injected clock crosses the older draft's expiry a few reads into the call.
  it("DF-02: a clock that crosses a draft's expiry mid-batch still yields all holds or none, never a mixed answer", async () => {
    await twoAccounts(async ({ seller, owner, setNow }) => {
      setNow("2026-10-24T00:00:00Z");
      const older = await draft(owner);
      setNow("2026-10-25T00:00:00Z");
      const newer = await draft(owner);
      const held = () => seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length;
      const before = held();
      let reads = 0;
      const expiry = Date.parse(older.expires_at);
      setNow(() => new Date(++reads <= 5 ? expiry - 1 : expiry).toISOString());
      const batch = await refine(owner, [{ proposal_id: newer.proposal_id, action: "finalize" }, { proposal_id: older.proposal_id, action: "finalize" }]);
      const outcomes = ((batch.results as any[] | undefined) ?? []).map((r) => r.outcome);
      if (batch.adcp_error) {
        assert.equal((batch.adcp_error as any).code, "INVALID_STATE", JSON.stringify(batch));
        assert.equal(held(), before);
      } else {
        assert.deepEqual(outcomes, ["finalized", "finalized"]);
        assert.equal(held(), before + 2);
      }
    });
  });
});
