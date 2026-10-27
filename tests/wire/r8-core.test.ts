// Full review of c4ad0e6 (R8-01 to R8-06): async recovery, the authenticated brand, the schemas' semantic verifier
// constraints, the MCP error marker and MemoryStore atomicity. Fixture evidence: synthetic seller answers, local only.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { termsDigest } from "@nfa-op-adcp/core";
import { NO_ADCP } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

const accept = { command: "accept", expected_revision: 3 };
type Env = Awaited<ReturnType<typeof setup>>;

/** Rewrite one tool's answer on the real MCP transport, below the strict client, so its validation still applies. */
function tamper(env: Env, tool: string, edit: (body: any, args: any) => void) {
  const wire = (env.client.inner as any).client;
  const original = wire.callTool.bind(wire);
  wire.callTool = async (params: any, ...rest: any[]) => {
    const res = await original(params, ...rest);
    if (params.name !== tool) return res;
    const body = structuredClone(res.structuredContent);
    edit(body, params.arguments);
    return { ...res, structuredContent: body, content: [{ type: "text", text: JSON.stringify(body) }] };
  };
  return wire;
}

describe("R8-01 / R8-04: asynchronous acceptance settles only on its validated terminal result", { skip: NO_ADCP }, () => {
  const cases: [string, (b: any) => void, string][] = [
    ["completed without its result", (b) => { delete b.result; }, "MANUAL_REVIEW_REQUIRED"],
    ["a result that fails the accept schema", (b) => { delete b.result.media_buy_id; delete b.result.purchase_bindings; }, "MANUAL_REVIEW_REQUIRED"],
    ["an answer for a different task and type", (b) => { b.task_id = "a_different_task"; b.task_type = "request_proposals"; }, "MANUAL_REVIEW_REQUIRED"],
    ["failed", (b) => { b.status = "failed"; delete b.result; delete b.completed_at; b.error = { code: "TASK_FAILED", message: "terminal failure" }; }, "REJECTED_BY_UPSTREAM"],
    ["rejected", (b) => { b.status = "rejected"; delete b.result; delete b.completed_at; }, "REJECTED_BY_UPSTREAM"],
    ["canceled", (b) => { b.status = "canceled"; delete b.result; delete b.completed_at; }, "MANUAL_REVIEW_REQUIRED"],
  ];
  for (const [label, edit, expected] of cases) {
    it(`${label}: ${expected}, never a confirmation without evidence`, async () => {
      const env = await setup({ async_accept: true, polls_until_complete: 1 });
      try {
        const id = await env.committed(`r8-async-${label.length}`);
        const submitted = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`r8-async-${label.length}-accept`));
        assert.equal(submitted.body.operation.status, "RECONCILING");
        let asked: any;
        tamper(env, "get_task_status", (b, args) => { asked = args; edit(b); });
        const rec = await env.call("POST", `/bridge/v1/operations/${submitted.body.operation.operation_id}/reconcile`, {}, k(`r8-async-${label.length}-rec`));
        assert.equal(asked.include_result, true, "the poll asks for the terminal result");
        assert.equal(rec.body.operation.status, expected, JSON.stringify(rec.body.operation.reconciliation));
        const state = await env.store.getProposal(id);
        assert.notEqual(state?.state, "accepted");
        assert.equal(state?.revision, 3);
        if (expected === "REJECTED_BY_UPSTREAM") {
          assert.equal(state?.pending_operation, undefined, "a proven terminal failure settles");
          assert.equal((await env.store.openOutbox()).length, 0);
        }
      } finally {
        await env.close();
      }
    });
  }

  it("a lookup that fails proves nothing: still reconciling, still fenced", async () => {
    const env = await setup({ async_accept: true, polls_until_complete: 1 });
    try {
      const id = await env.committed("r8-async-lookup");
      const submitted = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("r8-async-lookup-accept"));
      const wire = (env.client.inner as any).client;
      const original = wire.callTool.bind(wire);
      wire.callTool = async (params: any, ...rest: any[]) => { if (params.name === "get_task_status") throw new Error("simulated lookup loss"); return original(params, ...rest); };
      const rec = await env.call("POST", `/bridge/v1/operations/${submitted.body.operation.operation_id}/reconcile`, {}, k("r8-async-lookup-rec"));
      assert.equal(rec.body.operation.status, "RECONCILING");
      assert.equal((await env.store.getProposal(id))?.pending_operation, submitted.body.operation.operation_id);
      wire.callTool = original;
      const again = await env.call("POST", `/bridge/v1/operations/${submitted.body.operation.operation_id}/reconcile`, {}, k("r8-async-lookup-rec2"));
      assert.equal(again.body.operation.status, "CONFIRMED", "a valid completed result still confirms");
      assert.equal(again.body.state, "accepted");
    } finally {
      await env.close();
    }
  });
});

describe("R8-02: the authenticated brand binds every snapshot, whatever its digest", { skip: NO_ADCP }, () => {
  const rebrand = (s: any) => { s.commercial_terms.brand = { domain: "another-advertiser.example" }; s.terms_digest = termsDigest(s.commercial_terms); };

  it("a revised draft for another advertiser, with an honest digest, is refused and never reaches finalize", async () => {
    const env = await setup();
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const id = (await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r8-brand-create"))).body.bridge_proposal_id;
      env.client.transform.set("refine_proposals", (r) => { rebrand(r.results[0].proposals[0]); return r; });
      const rev = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("r8-brand-revise"));
      assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED");
      assert.ok(rev.body.operation.post_condition_failures.includes("intent.brand"));
      assert.equal((await env.store.getProposal(id))?.revision, 1);
    } finally {
      await env.close();
    }
  });

  it("an opening draft for another advertiser is refused", async () => {
    const env = await setup();
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      env.client.transform.set("request_proposals", (r) => { rebrand(r.proposals[0]); return r; });
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r8-brand-open"));
      assert.equal(created.body.operation.status, "SUCCESSOR_REJECTED", JSON.stringify(created.body.operation));
      assert.ok(created.body.operation.post_condition_failures.includes("intent.brand"));
    } finally {
      await env.close();
    }
  });

  it("an accepted snapshot for another advertiser is never reported as booked", async () => {
    const env = await setup();
    try {
      const id = await env.committed("r8-brand-accept");
      env.client.transform.set("accept_proposal", (r) => { rebrand(r.accepted_proposal); return r; });
      const res = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("r8-brand-accept-accept"));
      assert.equal(res.body.operation.status, "MANUAL_REVIEW_REQUIRED");
      assert.ok(res.body.operation.post_condition_failures.includes("intent.brand"));
      assert.notEqual((await env.store.getProposal(id))?.state, "accepted");
    } finally {
      await env.close();
    }
  });
});

describe("R8-03: the schemas' semantic verifier constraints", { skip: NO_ADCP }, () => {
  const variants: [string, (b: any) => void][] = [
    ["outer media buy id differs", (b) => { b.media_buy_id = "unrelated_media_buy"; }],
    ["nested media buy id differs", (b) => { b.accepted_proposal.media_buy_id = "unrelated_media_buy"; }],
    ["a binding names an unrequested product", (b) => { b.purchase_bindings[0].product_id = "product_never_requested"; }],
    ["a binding indexes a purchase that does not exist", (b) => { b.purchase_bindings[0].purchase_index = 4; }],
  ];
  for (const [label, edit] of variants) {
    it(`direct acceptance: ${label} goes to manual review`, async () => {
      const env = await setup();
      try {
        const id = await env.committed(`r8-bind-${label.length}`);
        tamper(env, "accept_proposal", edit);
        const res = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`r8-bind-${label.length}-accept`));
        assert.equal(res.body.operation.status, "MANUAL_REVIEW_REQUIRED", JSON.stringify(res.body.operation.post_condition_failures));
        assert.notEqual((await env.store.getProposal(id))?.state, "accepted");
      } finally {
        await env.close();
      }
    });
  }

  for (const [label, edit] of [
    ["the buy's id differs from the nested snapshot's", (b: any) => { b.media_buy_id = "unrelated_media_buy"; }],
    ["the compact digest differs from the nested snapshot's", (b: any) => { b.accepted_proposal_terms_digest = termsDigest({ other: "terms" }); }],
  ] as const) {
    it(`read-back past the replay window: ${label}, so it is not evidence`, async () => {
      const env = await setup();
      try {
        const id = await env.committed(`r8-rb-${label.length}`);
        env.client.lose.add("accept_proposal");
        const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`r8-rb-${label.length}-accept`));
        env.seller.expireReplays();
        tamper(env, "get_media_buys", (b) => { for (const buy of b.media_buys) edit(buy); });
        const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k(`r8-rb-${label.length}-rec`));
        assert.equal(rec.body.operation.status, "MANUAL_REVIEW_REQUIRED");
        assert.match(JSON.stringify(rec.body.operation.reconciliation), /inconsistent read-back/);
      } finally {
        await env.close();
      }
    });
  }

  it("a purchase whose pricing_option_id differs from its pricing's is refused, with an honest digest", async () => {
    const env = await setup();
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const id = (await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r8-pricing-create"))).body.bridge_proposal_id;
      env.client.transform.set("refine_proposals", (r) => {
        const s = r.results[0].proposals[0];
        s.commercial_terms.purchases[0].pricing.pricing_option_id = "different_option";
        s.terms_digest = termsDigest(s.commercial_terms);
        return r;
      });
      const rev = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("r8-pricing-revise"));
      assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED");
      assert.ok(rev.body.operation.post_condition_failures.some((f: string) => f.startsWith("profile.pricing_integrity")), JSON.stringify(rev.body.operation.post_condition_failures));
    } finally {
      await env.close();
    }
  });
});

describe("R8-05: the MCP error marker is read before success extraction", { skip: NO_ADCP }, () => {
  it("isError on a success-shaped answer is not a success, for the opening request and for accept", async () => {
    const env = await setup();
    try {
      const wire = (env.client.inner as any).client;
      const original = wire.callTool.bind(wire);
      const marked = new Set(["request_proposals"]);
      wire.callTool = async (params: any, ...rest: any[]) => { const res = await original(params, ...rest); return marked.delete(params.name) ? { ...res, isError: true } : res; };
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r8-iserror-create"));
      assert.notEqual(created.body.operation?.status, "CONFIRMED");
      const entry = env.client.inner.transcript.findLast((e) => e.tool === "request_proposals")!;
      assert.equal(entry.response_schema_valid, false);
      assert.equal(entry.mcp_is_error, true);

      const id = await env.committed("r8-iserror-accept");
      marked.add("accept_proposal");
      const res = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("r8-iserror-accept-accept"));
      assert.equal(res.body.operation.status, "OUTCOME_UNKNOWN", "a contradictory mutation answer is not proof that nothing happened");
      assert.notEqual((await env.store.getProposal(id))?.state, "accepted");
    } finally {
      await env.close();
    }
  });
});

describe("R8-06: a stale settlement never restores a pending proposal", { skip: NO_ADCP }, () => {
  for (const durable of [false, true]) {
    it(`${durable ? "PgStore" : "MemoryStore"}: confirmed and unknown reconciliations released together leave it accepted`, async () => {
      let armed = false;
      const waiters: { status: string; release: () => void }[] = [];
      let enteredBoth!: () => void;
      const both = new Promise<void>((r) => { enteredBoth = r; });
      const env = await setup({}, { durable, wrapStore: (s) => new Proxy(s, { get(target, p) {
        const value = Reflect.get(target, p);
        if (p === "settle") return async (...args: any[]) => {
          if (armed && args[0].command === "accept") await new Promise<void>((release) => { waiters.push({ status: args[0].status, release }); if (waiters.length === 2) enteredBoth(); });
          return value.apply(target, args);
        };
        return typeof value === "function" ? value.bind(target) : value;
      } }) });
      try {
        const id = await env.committed(`r8-race-${durable}`);
        env.client.lose.add("accept_proposal");
        const key = k(`r8-race-${durable}-accept`);
        const first = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, key);
        const op = first.body.operation.operation_id;
        let replays = 0;
        const call = env.client.call.bind(env.client);
        env.client.call = async (tool, args) => { if (tool === "accept_proposal" && ++replays === 2) throw new Error("the second reconciliation loses its answer"); return call(tool, args); };
        armed = true;
        const runs = Promise.allSettled([env.api.settleOperation(op), env.api.settleOperation(op)]);
        await both;
        waiters.find((x) => x.status === "CONFIRMED")!.release();
        waiters.find((x) => x.status === "OUTCOME_UNKNOWN")!.release();
        await runs;
        armed = false;
        const proposal = await env.store.getProposal(id);
        assert.equal((await env.store.getOperation(op))?.status, "CONFIRMED");
        assert.equal(proposal?.state, "accepted");
        assert.equal(proposal?.pending_operation, undefined);
        assert.equal(env.buys(), 1);
      } finally {
        await env.close();
      }
    });
  }
});

describe("R8-13: an operator resolution and its replay replies commit together", { skip: NO_ADCP }, () => {
  for (const durable of [false, true]) it(`${durable ? "PgStore" : "MemoryStore"}: interrupted right after the resolution commits, both original keys replay their own answers${durable ? " after restart" : ""}`, async () => {
    let crashAfterSettle = false;
    const env = await setup({}, { durable, wrapStore: (s) => new Proxy(s, { get(target, p) {
      const value = Reflect.get(target, p);
      if (p === "settle") return async (...args: any[]) => {
        const ok = await value.apply(target, args);
        if (crashAfterSettle && args[0].status === "RESOLVED_BY_OPERATOR") { crashAfterSettle = false; throw new Error("simulated interruption after the resolution commits"); }
        return ok;
      };
      return typeof value === "function" ? value.bind(target) : value;
    } }) });
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const id = (await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r8-res-create"))).body.bridge_proposal_id;
      const command = { command: "revise", expected_revision: 1 };
      const buyerKey = k("r8-res-revise");
      env.client.lose.add("refine_proposals");
      const opId = (await env.call("POST", `/bridge/v1/proposals/${id}/commands`, command, buyerKey)).body.operation.operation_id;
      env.seller.expireReplays();
      assert.equal((await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("r8-res-rec"))).body.operation.status, "MANUAL_REVIEW_REQUIRED");
      const path = `/bridge/v1/operator/operations/${opId}/resolve`;
      const resolution = { outcome: "executed", evidence: "fixture seller desk confirmed the revision (synthetic)" };
      const operatorKey = k("r8-res-operator");
      crashAfterSettle = true;
      assert.equal((await env.call("POST", path, resolution, operatorKey, env.tokens.operator)).status, 500);
      if (durable) await env.restart(); // a MemoryStore restart would lose everything; it replays in-process
      const operator = await env.call("POST", path, resolution, operatorKey, env.tokens.operator);
      assert.equal(operator.status, 200, JSON.stringify(operator.body));
      assert.equal(operator.body.operation.status, "RESOLVED_BY_OPERATOR");
      const buyer = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, command, buyerKey);
      assert.equal(buyer.status, 409);
      assert.equal(buyer.body.error.code, "bridge.resolved_by_operator");
    } finally {
      await env.close();
    }
  });
});
