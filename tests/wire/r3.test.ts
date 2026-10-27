// Re-check (27 October 2026, bridge b0378f8) regressions, adapted from the reviewer's local probes. Each test names its
// review ID. Evidence: fixture (simulated holds and bookings), local HTTP and MCP only.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { termsDigest } from "@nfa-op-adcp/core";
import type { Store } from "@nfa-op-adcp/gateway";
import { NO_ADCP } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";
import { QUOTE, SKIP as NO_IAB, setup as iabSetup } from "./iab-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const cmd = (env: Env, id: string, body: Record<string, unknown>, key: string) => env.call("POST", `/bridge/v1/proposals/${id}/commands`, body, key);

/** Pause the next call of one store method until released: a deterministic interleaving, no sleeps. */
function pauseOn(method: string) {
  let armed = 0;
  const waits: { entered: Promise<void>; release: () => void }[] = [];
  let next: { enter: () => void; gate: Promise<void> }[] = [];
  return {
    /** Arm `n` pauses; returns one handle per paused call, in arrival order. */
    arm(n = 1) {
      armed = n;
      next = [];
      waits.length = 0;
      for (let i = 0; i < n; i++) {
        let enter!: () => void, release!: () => void;
        const entered = new Promise<void>((r) => { enter = r; });
        const gate = new Promise<void>((r) => { release = r; });
        next.push({ enter, gate });
        waits.push({ entered, release });
      }
      return waits;
    },
    wrap: (s: Store): Store => new Proxy(s, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === method) {
          return async (...a: unknown[]) => {
            if (armed > 0) { armed--; const slot = next.shift()!; slot.enter(); await slot.gate; }
            return (v as Function).apply(target, a);
          };
        }
        return typeof v === "function" ? v.bind(target) : v;
      },
    }),
  };
}

describe("R3-01: execution passes the same source-policy gate as the preview", { skip: NO_ADCP }, () => {
  const cases = [
    ["legal", CLIENT_YAML.replace("    min_spend:", "    terms_acceptance_required: true\n    min_spend:"), "61"],
    ["selection", CLIENT_YAML.replace("selections: {}", 'selections: { formats: ["display/728x90"] }'), "S1"],
    ["withdrawn", CLIENT_YAML.replace("status:       published", "status:       withdrawn"), "6"],
  ] as const;
  for (const [tag, yaml, rule] of cases) {
    it(`refuses a ${tag} artifact before any seller call, as the preview does (rule ${rule})`, async () => {
      assert.notEqual(yaml, CLIENT_YAML);
      const env = await setup();
      try {
        const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: yaml })).body.artifact_id;
        const preview = await env.call("POST", "/bridge/v1/projections", { artifact_id: artifact, brief: BRIEF });
        assert.deepEqual(preview.body.blocking_reasons.map((b: any) => b.rule), [rule]);
        const calls = env.client.inner.transcript.length;
        const create = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`r301-${tag}`));
        assert.equal(create.status, 422, JSON.stringify(create.body));
        assert.equal(create.body.operation.status, "REJECTED_PRE_DISPATCH");
        assert.deepEqual(create.body.operation.report.blocking_reasons.map((b: any) => b.rule), [rule]);
        assert.equal(env.client.inner.transcript.length, calls);
        assert.equal(env.buys(), 0);
      } finally { await env.close(); }
    });
  }

  it("the baseline artifact still runs end to end", async () => {
    const env = await setup();
    try {
      await env.committed("r301-ok");
      assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, 1);
    } finally { await env.close(); }
  });

  it("keeps the artifact's projected price as binding intent: a different seller CPM is never finalized", async () => {
    const env = await setup();
    try {
      const pricier = CLIENT_YAML.replace(/agreed_rate:\s+22\.00/, "agreed_rate:       24.00").replace(/gross_rate:\s+22\.00/, "gross_rate:        24.00");
      assert.notEqual(pricier, CLIENT_YAML);
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: pricier })).body.artifact_id;
      const create = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r301-cpm-create"));
      assert.equal(create.status, 201);
      const rev = await cmd(env, create.body.bridge_proposal_id, { command: "revise", expected_revision: 1 }, k("r301-cpm-rev"));
      assert.equal(rev.status, 422);
      assert.ok(rev.body.operation.post_condition_failures.includes("intent.terms"), JSON.stringify(rev.body.operation.post_condition_failures));
      const fin = await cmd(env, create.body.bridge_proposal_id, { command: "finalize", expected_revision: 1 }, k("r301-cpm-fin"));
      assert.equal(fin.status, 422);
      assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, 0);
    } finally { await env.close(); }
  });
});

for (const durable of [false, true]) {
  const store = durable ? "PgStore" : "MemoryStore";

  describe(`R3-02: a completed reply is immutable under same-key races (${store})`, { skip: NO_ADCP }, () => {
    it("the original attempt, paused before its intent, cannot overwrite the takeover's success", async () => {
      const pause = pauseOn("recordIntent");
      const env = await setup({}, { durable, wrapStore: pause.wrap });
      try {
        const id = await env.committed("r302a");
        const [p] = pause.arm(1);
        const original = cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302a-acc"));
        await p!.entered;
        const takeover = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302a-acc"));
        assert.equal(takeover.status, 200, JSON.stringify(takeover.body));
        p!.release();
        const first = await original;
        assert.equal(first.status, 200, JSON.stringify(first.body)); // observes the winner, never a cached conflict
        const replay = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302a-acc"));
        assert.equal(replay.status, 200);
        assert.equal(replay.body.state, "accepted");
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    it("a retry arriving while the original is in flight observes it; the final reply is the original's", async () => {
      const pause = pauseOn("markSent");
      const env = await setup({}, { durable, wrapStore: pause.wrap });
      try {
        const id = await env.committed("r302b");
        const [p] = pause.arm(1);
        const original = cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302b-acc"));
        await p!.entered;
        const early = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302b-acc"));
        assert.equal(early.status, 409);
        assert.equal(early.body.error.code, "bridge.idempotency_in_flight");
        p!.release();
        assert.equal((await original).status, 200);
        const replay = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r302b-acc"));
        assert.equal(replay.status, 200);
        assert.equal(replay.replayed, true);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });
  });

  describe(`R3-03: recovery is owned atomically and never regresses settled work (${store})`, { skip: NO_ADCP }, () => {
    it("two simultaneous recoveries: one sends, the other stands down; the queue stays usable", async () => {
      const pause = pauseOn("markSent");
      const env = await setup({}, { durable, wrapStore: pause.wrap });
      try {
        const id = await env.committed("r303a");
        env.config.faults!.crash = "before_dispatch";
        assert.equal((await cmd(env, id, { command: "accept", expected_revision: 3 }, k("r303a-acc"))).status, 0);
        const [a, b] = pause.arm(2);
        const first = env.api.recover();
        await a!.entered;
        const second = env.api.recover();
        await b!.entered;
        a!.release();
        await first;
        b!.release();
        await second; // must not throw
        const op = (await env.store.operationsByStatus(["CONFIRMED"]))[0];
        assert.ok(op, "the accept is CONFIRMED");
        assert.deepEqual(await env.store.openOutbox(), []);
        assert.deepEqual((await env.api.recover()).recovered, []);
        assert.equal((await env.call("GET", `/bridge/v1/proposals/${id}`)).body.state, "accepted");
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });

    it("recovery racing the original request: one send, and the original replies with the settled result", async () => {
      const pause = pauseOn("markSent");
      const env = await setup({}, { durable, wrapStore: pause.wrap });
      try {
        const id = await env.committed("r303b");
        const [p] = pause.arm(1);
        const original = cmd(env, id, { command: "accept", expected_revision: 3 }, k("r303b-acc"));
        await p!.entered; // intent recorded, row still pending
        const rec = await env.api.recover();
        assert.deepEqual(rec.recovered.map((r) => r.status), ["CONFIRMED"]);
        p!.release();
        const reply = await original;
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.equal(reply.body.state, "accepted");
        assert.equal(env.client.inner.transcript.filter((e) => e.tool === "accept_proposal").length, 1);
        assert.equal(env.buys(), 1);
      } finally { await env.close(); }
    });
  });
}

describe("R3-05: an opening IAB draft may carry the impression quantity the facade verifies", { skip: NO_IAB }, () => {
  it("a schema-valid opening purchase with impressions is quoted, not refused", async () => {
    const env = await iabSetup();
    try {
      env.transform.set("request_proposals", (r) => {
        const p = r.proposals[0];
        p.commercial_terms.purchases[0].impressions = 1_000_000;
        p.terms_digest = termsDigest(p.commercial_terms);
        return r;
      });
      const q = await env.call("POST", "/api/v1/quotes", { idempotency_key: k("r305").replaceAll(/[^a-z0-9]/g, ""), ...QUOTE });
      assert.equal(q.status, 200, JSON.stringify(q.body));
      assert.equal(q.body.quote.terms.impressions, 1_000_000);
    } finally { await env.close(); }
  });

  it("the spend-only Bridge API still refuses a purchase quantity (no global allowance)", async () => {
    const env = await setup();
    try {
      env.client.transform.set("request_proposals", (r) => {
        const p = r.proposals[0];
        p.commercial_terms.purchases[0].impressions = 1_000_000;
        p.terms_digest = termsDigest(p.commercial_terms);
        return r;
      });
      const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
      const c = await env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k("r305-bridge"));
      assert.equal(c.status, 422);
      assert.equal(c.body.operation.status, "SUCCESSOR_REJECTED");
    } finally { await env.close(); }
  });
});
