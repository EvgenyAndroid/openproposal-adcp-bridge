// Phase 3 transaction and fault gates (build prompt §7): a durable PGlite store, the outbox, crashes at each point of
// the dispatch path, timeouts, the full reconciliation chain, the operator path and roles. Every result is fixture
// evidence: the seller is our separately written fixture, with simulated effects.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { adcpError } from "@nfa-op-adcp/adcp-binding";
import { PgStore } from "@nfa-op-adcp/gateway";
import { CTX, NO_ADCP } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, dirs, k, setup } from "./bridge-env.ts";

const accept = { command: "accept", expected_revision: 3 };

describe("PgStore (PGlite, no server, no Docker)", () => {
  it("persists across a reopen, refuses a stale revision and claims idempotency atomically", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nfa-op-adcp-pg-"));
    dirs.push(dir);
    let s = await PgStore.open(dir);
    const rec = { bridge_proposal_id: "bp_1", principal: "p", artifact_id: "a", seller_id: "s", revision: 0, snapshots: [], current_proposal_id: "", state: "draft" as const, operations: [] };
    await s.insertProposal(rec);
    assert.equal(await s.replaceProposal({ ...rec, revision: 1 }, 0), true);
    assert.equal(await s.replaceProposal({ ...rec, revision: 2 }, 0), false); // compare-and-swap lost
    assert.deepEqual(await s.claimIdempotency("scope", "f1", "t"), { kind: "new" });
    assert.equal((await s.claimIdempotency("scope", "f1", "t")).kind, "in_flight");
    assert.equal((await s.claimIdempotency("scope", "f2", "t")).kind, "conflict");
    await s.completeIdempotency("scope", 200, { ok: true });
    await s.close();
    s = await PgStore.open(dir);
    assert.equal((await s.getProposal("bp_1"))?.revision, 1);
    assert.deepEqual(await s.claimIdempotency("scope", "f1", "t"), { kind: "replay", status: 200, body: { ok: true } });
    await s.close();
  });
});

describe("crash recovery on a durable store: exactly one effect", { skip: NO_ADCP }, () => {
  for (const point of ["before_dispatch", "after_dispatch", "after_remote_effect"] as const) {
    it(`recovers an accept that crashed ${point.replaceAll("_", " ")}`, async () => {
      const env = await setup({}, { durable: true });
      try {
        const id = await env.committed(point);
        env.config.faults!.crash = point;
        const crashed = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`${point}-accept`));
        assert.equal(crashed.status, 0); // no reply reached the client
        assert.equal(env.buys(), point === "after_remote_effect" ? 1 : 0);
        await env.restart();
        const open = await env.store.openOutbox();
        assert.equal(open.length, 1);
        assert.equal(open[0]!.state, point === "before_dispatch" ? "pending" : "sent");
        const { recovered } = await env.api.recover();
        assert.deepEqual(recovered.map((r) => r.status), ["CONFIRMED"]);
        assert.equal(env.buys(), 1);
        assert.deepEqual(await env.store.openOutbox(), []);
        const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
        assert.equal(read.body.state, "accepted");
        assert.equal(read.body.pending_operation, undefined);
        // The client retries with its key after the crash and gets the settled outcome, with no new seller call.
        const calls = env.client.inner.transcript.length;
        const retry = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`${point}-accept`));
        assert.equal(retry.replayed, true);
        assert.equal(retry.status, 200);
        assert.equal(retry.body.state, "accepted");
        assert.equal(env.client.inner.transcript.length, calls);
        assert.equal(env.buys(), 1);
      } finally {
        await env.close();
      }
    });
  }

  it("after an outage longer than the replay window, checks get_media_buys instead of resending", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("outage");
      env.config.faults!.crash = "after_remote_effect";
      await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("outage-accept"));
      env.clock.now = new Date(Date.parse(CTX.evaluated_at) + 2 * 86400_000).toISOString(); // the declared window is 86 400 s
      await env.restart();
      const accepts = env.client.inner.transcript.filter((e) => e.tool === "accept_proposal").length;
      const { recovered } = await env.api.recover();
      assert.deepEqual(recovered.map((r) => r.status), ["CONFIRMED"]);
      assert.equal(env.client.inner.transcript.filter((e) => e.tool === "accept_proposal").length, accepts); // not resent
      const op = await env.store.getOperation(recovered[0]!.operation_id);
      assert.equal(op?.reconciliation?.[0]?.strategy, "get_media_buys");
      assert.match(String(op?.reconciliation?.[0]?.result), /past the declared replay window/);
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("keeps a client retry in flight until the crashed operation settles", async () => {
    const env = await setup({}, { durable: true });
    try {
      const id = await env.committed("inflight");
      env.config.faults!.crash = "after_dispatch";
      await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("inflight-accept"));
      await env.restart();
      const early = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("inflight-accept"));
      assert.equal(early.status, 409);
      assert.equal(early.body.error.code, "bridge.idempotency_in_flight");
      const other = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "decline", expected_revision: 3, reason: "timing" }, k("inflight-decline"));
      assert.equal(other.body.error.code, "bridge.outcome_unknown");
      await env.api.recover();
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });
});

describe("timeouts and the reconciliation chain", { skip: NO_ADCP }, () => {
  it("treats a late answer as unknown, then reconciles by exact replay", async () => {
    const env = await setup({}, { timeoutMs: 40 });
    try {
      const id = await env.committed("timeout");
      env.client.delayMs = 150;
      const late = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("timeout-accept"));
      env.client.delayMs = 0;
      assert.equal(late.status, 502);
      assert.equal(late.body.operation.status, "OUTCOME_UNKNOWN");
      assert.match(late.body.operation.response.transport_error, /no answer within 40 ms/);
      const rec = await env.call("POST", `/bridge/v1/operations/${late.body.operation.operation_id}/reconcile`, {}, k("timeout-rec"));
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.equal(rec.body.replayed_by_seller, true);
      assert.equal(rec.body.state, "accepted");
      assert.equal(rec.body.operation.reconciliation[0].strategy, "exact_replay");
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("keeps a transient or in-flight answer to a replay unknown, never a rejection (security.mdx rule 9)", async () => {
    const env = await setup();
    try {
      const id = await env.committed("transient");
      env.client.lose.add("accept_proposal");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("transient-accept"));
      const opId = lost.body.operation.operation_id;
      env.client.answer.set("accept_proposal", adcpError("IDEMPOTENCY_IN_FLIGHT", "The first request is still executing.", "transient"));
      const busy = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec1"));
      assert.equal(busy.status, 502);
      assert.equal(busy.body.operation.status, "OUTCOME_UNKNOWN");
      env.client.answer.set("accept_proposal", adcpError("SERVICE_UNAVAILABLE", "Try again.", "transient"));
      assert.equal((await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec2"))).body.operation.status, "OUTCOME_UNKNOWN");
      const done = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("transient-rec3"));
      assert.equal(done.status, 200);
      assert.equal(done.body.state, "accepted");
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("polls get_task_status for a submitted accept", async () => {
    const env = await setup({ async_accept: true, polls_until_complete: 2 });
    try {
      const id = await env.committed("async");
      const sub = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("async-accept"));
      assert.equal(sub.status, 202);
      assert.equal(sub.body.operation.status, "RECONCILING");
      const taskId = sub.body.operation.task_id;
      assert.ok(taskId);
      const opId = sub.body.operation.operation_id;
      const first = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("async-rec1"));
      assert.equal(first.status, 202);
      assert.equal(first.body.operation.reconciliation.at(-1).result, "working");
      const second = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("async-rec2"));
      assert.equal(second.status, 200, JSON.stringify(second.body));
      assert.equal(second.body.state, "accepted");
      assert.deepEqual(second.body.operation.post_condition_failures, []);
      assert.ok(env.client.inner.transcript.filter((e) => e.tool === "get_task_status").every((e) => e.response_schema_valid));
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("past the replay window, finds the accept with get_media_buys", async () => {
    const env = await setup();
    try {
      const id = await env.committed("expired");
      env.client.lose.add("accept_proposal");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("expired-accept"));
      assert.equal(lost.body.operation.status, "OUTCOME_UNKNOWN");
      env.seller.expireReplays();
      const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("expired-rec"));
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.deepEqual(rec.body.operation.reconciliation.map((r: any) => r.strategy), ["get_media_buys"]);
      assert.equal(rec.body.state, "accepted");
      assert.ok(env.client.inner.transcript.some((e) => e.tool === "accept_proposal" && e.response.adcp_error && (e.response.adcp_error as any).code === "IDEMPOTENCY_EXPIRED"));
      assert.equal(env.buys(), 1);
    } finally {
      await env.close();
    }
  });

  it("past the replay window, finds a pending-creatives buy on a later page (all statuses, cursor pagination)", async () => {
    const env = await setup({ page_size_cap: 1 });
    try {
      await env.call("POST", `/bridge/v1/proposals/${await env.committed("page-other")}/commands`, accept, k("page-other-accept")); // an earlier buy
      const id = await env.committed("page-target");
      env.client.lose.add("accept_proposal");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("page-target-accept"));
      env.seller.expireReplays();
      const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("page-target-rec"));
      assert.equal(rec.status, 200, JSON.stringify(rec.body.operation?.reconciliation ?? rec.body));
      assert.equal(rec.body.state, "accepted");
      const lists = env.client.inner.transcript.filter((e) => e.tool === "get_media_buys");
      assert.ok(lists.length >= 2, "followed the cursor");
      assert.ok(lists.every((e) => Array.isArray((e.request as any).status_filter) && (e.request as any).status_filter.includes("pending_creatives")));
      assert.equal(env.buys(), 2);
    } finally {
      await env.close();
    }
  });

  // Second-pass review of 62d5a19: a listing the bridge did not read to the end cannot prove a buy is unique.
  for (const [label, pages] of [
    ["more than 20 pages", (n: number) => ({ has_more: true, cursor: `c${n}` })],
    ["has_more without a cursor", () => ({ has_more: true })],
    ["a repeated cursor", () => ({ has_more: true, cursor: "same" })],
  ] as const) {
    it(`past the replay window, an incomplete listing (${label}) never confirms, even with one match`, async () => {
      const env = await setup();
      try {
        const id = await env.committed(`inc-${label.length}`);
        env.client.lose.add("accept_proposal");
        const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k(`inc-${label.length}-accept`));
        env.seller.expireReplays();
        const all = ["pending_creatives", "pending_start", "active", "paused", "completed", "rejected", "canceled"];
        const real = ((await env.client.inner.call("get_media_buys", { adcp_version: "3.2", status_filter: all })) as any).media_buys;
        assert.equal(real.length, 1);
        // The seller's one matching buy is on the first page; every page claims more follow.
        let n = 0;
        const call = env.client.call.bind(env.client);
        env.client.call = async (tool, args) => tool !== "get_media_buys" ? call(tool, args) : { status: "completed", adcp_version: "3.2", media_buys: n++ === 0 ? real : [], pagination: pages(n) };
        const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k(`inc-${label.length}-rec`));
        assert.equal(rec.body.operation.status, "MANUAL_REVIEW_REQUIRED", JSON.stringify(rec.body.operation));
        assert.ok(JSON.stringify(rec.body.operation.reconciliation).includes(`incomplete listing (${label.replace(/^a /, "")})`), JSON.stringify(rec.body.operation.reconciliation));
        assert.ok(n <= 20, `bounded at 20 pages (read ${n})`);
        assert.notEqual(rec.body.state, "accepted");
      } finally {
        await env.close();
      }
    });
  }

  it("a request the client refuses against the schema is rejected before dispatch, with dispatched false (request and accept)", async () => {
    const env = await setup();
    try {
      // Strip a required field on the way to the strict client, which then refuses to send.
      const call = env.client.call.bind(env.client);
      const breakNext = new Set<string>(["request_proposals"]);
      env.client.call = async (tool, args) => {
        if (!breakNext.delete(tool)) return call(tool, args);
        const { idempotency_key: _drop, ...rest } = args;
        return call(tool, rest);
      };
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const before = env.client.inner.transcript.length;
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("strict-create"));
      const op = created.body.operation ?? created.body;
      assert.equal(op.status, "REJECTED_PRE_DISPATCH", JSON.stringify(created.body));
      assert.equal(op.dispatched, false);
      assert.equal(env.client.inner.transcript.length, before, "nothing reached the seller");
      const again = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("strict-create"));
      assert.deepEqual([again.status, again.body], [created.status, created.body], "the refusal replays");

      const id = await env.committed("strict-accept");
      breakNext.add("accept_proposal");
      const sentBefore = env.client.inner.transcript.length;
      const refused = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("strict-accept-accept"));
      assert.equal(refused.body.operation.status, "REJECTED_PRE_DISPATCH", JSON.stringify(refused.body));
      assert.equal(refused.body.operation.dispatched, false);
      assert.equal(env.client.inner.transcript.length, sentBefore);
      assert.equal(env.buys(), 0);
      const rec = (await env.call("GET", `/bridge/v1/proposals/${id}`)).body;
      assert.equal(rec.state, "committed");
      assert.equal(rec.pending_operation ?? null, null, "no pending work left");
      const replay = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, accept, k("strict-accept-accept"));
      assert.deepEqual([replay.status, replay.body], [refused.status, refused.body]);
    } finally {
      await env.close();
    }
  });

  it("sends what cannot be determined to manual review, and lets an operator resolve it", async () => {
    const env = await setup();
    try {
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("review-create"));
      const id = created.body.bridge_proposal_id;
      env.client.lose.add("refine_proposals");
      const lost = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("review-revise"));
      const opId = lost.body.operation.operation_id;
      env.seller.expireReplays();
      const rec = await env.call("POST", `/bridge/v1/operations/${opId}/reconcile`, {}, k("review-rec"));
      assert.equal(rec.status, 503);
      assert.equal(rec.body.operation.status, "MANUAL_REVIEW_REQUIRED");

      const queue = await env.call("GET", "/bridge/v1/operator/operations", undefined, undefined, env.tokens.operator);
      assert.ok(queue.body.operations.some((o: any) => o.operation_id === opId));
      const buyerTry = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed", evidence: "x" }, k("review-buyer"));
      assert.equal(buyerTry.status, 403);
      const bad = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed" }, k("review-bad"), env.tokens.operator);
      assert.equal(bad.body.error.code, "bridge.resolution_invalid");
      const ok = await env.call("POST", `/bridge/v1/operator/operations/${opId}/resolve`, { outcome: "executed", evidence: "seller desk confirmed the revision by phone (synthetic)" }, k("review-ok"), env.tokens.operator);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.operation.status, "RESOLVED_BY_OPERATOR");
      const read = await env.call("GET", `/bridge/v1/proposals/${id}`);
      assert.equal(read.body.pending_operation, undefined);
      assert.equal(read.body.revision, 1); // no seller snapshot, so no advance
      const retry = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, k("review-revise"));
      assert.equal(retry.body.error.code, "bridge.resolved_by_operator");
    } finally {
      await env.close();
    }
  });
});

describe("roles (rules 42, 45)", { skip: NO_ADCP }, () => {
  it("lets only a seller submit seller_rate or floor, and keeps operator routes to operators", async () => {
    const env = await setup();
    try {
      const withRate = CLIENT_YAML.replace(/(\n(\s*)agreed_rate:[^\n]*)/, "$1\n$2seller_rate: 9.5\n$2floor: 8");
      assert.notEqual(withRate, CLIENT_YAML);
      const asBuyer = await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: withRate });
      assert.equal(asBuyer.status, 422, JSON.stringify(asBuyer.body));
      assert.equal(asBuyer.body.error.code, "bridge.field_not_permitted");
      assert.deepEqual(asBuyer.body.error.fields.map((f: any) => f.rule).sort(), ["42", "45"]);
      assert.equal(JSON.stringify(asBuyer.body).includes("9.5"), false); // the value itself is never echoed
      const asSeller = await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: withRate }, undefined, env.tokens.seller);
      assert.equal(asSeller.status, 201, JSON.stringify(asSeller.body));
      const sellerCreate = await env.call("POST", "/bridge/v1/proposals", { artifact_id: asSeller.body.artifact_id, brief: BRIEF }, k("role-create"), env.tokens.seller);
      assert.equal(sellerCreate.status, 403);
      assert.equal((await env.call("GET", "/bridge/v1/operator/operations")).status, 403);
      assert.equal((await env.call("POST", "/bridge/v1/operator/recover", {})).status, 403);
      const caps = await env.call("GET", "/bridge/v1/capabilities");
      assert.deepEqual(caps.body.roles, ["buyer", "seller", "operator"]);
    } finally {
      await env.close();
    }
  });
});
