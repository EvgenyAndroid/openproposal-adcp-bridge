// D-61: the two D-52 permissions are separate (seller budget/impressions terms; product-covered formats), and each
// negotiation is evaluated under the connector terms it started with, through recovery, replay and a restart.
// Evidence: fixture (MemoryStore and PgStore). No live endpoint is called.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_ADCP } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

type Env = Awaited<ReturnType<typeof setup>>;
const accept = { command: "accept", expected_revision: 3 };
const cmd = (env: Env, id: string, body: Record<string, unknown>, key: string) => env.call("POST", `/bridge/v1/proposals/${id}/commands`, body, key);
async function create(env: Env, tag: string) {
  const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
  return env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`${tag}-create`));
}
/** Request, revise, finalize and accept; returns every reply so a test can say where the flow stopped. */
async function lifecycle(env: Env, tag: string) {
  const c = await create(env, tag);
  const id = c.body?.bridge_proposal_id as string | undefined;
  if (c.status !== 201 || !id) return { c, id };
  const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k(`${tag}-revise`));
  const fin = rev.status === 200 ? await cmd(env, id, { command: "finalize", expected_revision: 2 }, k(`${tag}-finalize`)) : undefined;
  const acc = fin?.status === 200 ? await cmd(env, id, accept, k(`${tag}-accept`)) : undefined;
  return { c, id, rev, fin, acc };
}
const SANDBOX = { budget_and_impressions: true }; // budget + impressions, no per-purchase formats
const BOTH = { sellerTerms: "budget_and_impressions" as const, purchaseFormats: "by_product" as const };
const LIVE_DEFAULT = { seller_terms: "spend_only" as const, purchase_formats: "explicit" as const };

describe("D-61: seller terms and product-covered formats are separate permissions", { skip: NO_ADCP }, () => {
  it("budget_and_impressions alone does not excuse missing formats: the revised draft is refused, nothing held", async () => {
    const env = await setup(SANDBOX, { sellerTerms: "budget_and_impressions" });
    try {
      const r = await lifecycle(env, "d61-terms-only");
      assert.equal(r.rev?.status, 422, JSON.stringify(r.rev?.body ?? r.c.body));
      assert.equal(r.rev!.body.operation.status, "SUCCESSOR_REJECTED");
      assert.deepEqual(r.rev!.body.operation.post_condition_failures, ["intent.terms"]);
      assert.equal(r.fin, undefined, "no finalize is sent");
      assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, 0);
      assert.equal(env.buys(), 0);
    } finally { await env.close(); }
  });

  it("budget_and_impressions with a seller that names its formats books end to end", async () => {
    const env = await setup({ ...SANDBOX, format_refs: "named" }, { sellerTerms: "budget_and_impressions" });
    try {
      const r = await lifecycle(env, "d61-terms-named");
      assert.equal(r.acc?.body.operation.status, "CONFIRMED", JSON.stringify(r.acc?.body ?? r.fin?.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("by_product alone covers a spend-only seller that names no formats", async () => {
    const env = await setup({ format_refs: "omitted" }, { purchaseFormats: "by_product" });
    try {
      const r = await lifecycle(env, "d61-formats-only");
      assert.equal(r.acc?.body.operation.status, "CONFIRMED", JSON.stringify(r.acc?.body ?? r.fin?.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("by_product alone does not admit budget and impressions terms: the opening draft is refused", async () => {
    const env = await setup(SANDBOX, { purchaseFormats: "by_product" });
    try {
      const c = await create(env, "d61-formats-not-terms");
      assert.equal(c.status, 422);
      assert.equal(c.body.operation.status, "SUCCESSOR_REJECTED");
      assert.ok(c.body.operation.post_condition_failures.some((f: string) => f.includes("/purchases/0/budget")));
    } finally { await env.close(); }
  });

  it("the default connector still requires named formats from a spend-only seller", async () => {
    const env = await setup({ format_refs: "omitted" });
    try {
      const r = await lifecycle(env, "d61-default");
      assert.equal(r.rev?.status, 422, JSON.stringify(r.rev?.body ?? r.c.body));
      assert.deepEqual(r.rev!.body.operation.post_condition_failures, ["intent.terms"]);
      assert.equal(env.buys(), 0);
    } finally { await env.close(); }
  });
});

describe("D-61: a negotiation keeps the connector terms it started with", { skip: NO_ADCP }, () => {
  it("records its terms at creation; a live reconfiguration changes new negotiations only", async () => {
    const env = await setup(SANDBOX, BOTH);
    try {
      const c = await create(env, "d61-pin");
      assert.equal(c.status, 201, JSON.stringify(c.body));
      const id = c.body.bridge_proposal_id;
      const recorded = { connector_revision: "fixture-native-connector@0.2.0 (synthetic)", seller_terms: "budget_and_impressions", purchase_formats: "by_product" };
      assert.deepEqual((await env.store.getProposal(id))!.connector, recorded);
      Object.assign(env.config.context, LIVE_DEFAULT, { connector_revision: "reconfigured@2" });
      assert.equal((await cmd(env, id, { command: "revise", expected_revision: 1 }, k("d61-pin-revise"))).status, 200);
      assert.equal((await cmd(env, id, { command: "finalize", expected_revision: 2 }, k("d61-pin-finalize"))).status, 200);
      const acc = await cmd(env, id, accept, k("d61-pin-accept"));
      assert.equal(acc.body.operation.status, "CONFIRMED", JSON.stringify(acc.body));
      assert.equal(acc.body.operation.report.connector_revision, recorded.connector_revision, "reports name the recorded revision");
      const got = await env.call("GET", `/bridge/v1/proposals/${id}`);
      assert.deepEqual(got.body.connector, recorded);
      assert.ok(got.body.view.field_mappings.some((f: any) => f.rule === "D-52"), "the view still carries the seller's terms as the declared extension");
      // A negotiation started after the reconfiguration is under the new (spend-only) terms.
      const fresh = await create(env, "d61-pin-fresh");
      assert.equal(fresh.status, 422);
      assert.ok(fresh.body.operation.post_condition_failures.some((f: string) => f.includes("/purchases/0/budget")));
    } finally { await env.close(); }
  });

  // D61-01: a negotiation started without a connector revision keeps none; a later live revision is not filled in.
  for (const legacy of [false, true]) {
    it(`no revision at creation stays null in reports and reads after a live revision appears${legacy ? " (record without the key)" : ""}`, async () => {
      const env = await setup(SANDBOX, BOTH);
      try {
        delete (env.config.context as { connector_revision?: string }).connector_revision;
        const c = await create(env, `d61-norev-${legacy}`);
        assert.equal(c.status, 201, JSON.stringify(c.body));
        const id = c.body.bridge_proposal_id;
        if (legacy) { // as a record written at 738cb08 stored it: the key omitted
          const rec = (await env.store.getProposal(id))!;
          delete rec.connector!.connector_revision;
          assert.ok(await env.store.replaceProposal(rec, rec.revision));
        } else assert.equal((await env.store.getProposal(id))!.connector!.connector_revision, null);
        Object.assign(env.config.context, { connector_revision: "reconfigured@2" });
        assert.equal((await cmd(env, id, { command: "revise", expected_revision: 1 }, k(`d61-norev-${legacy}-revise`))).status, 200);
        assert.equal((await cmd(env, id, { command: "finalize", expected_revision: 2 }, k(`d61-norev-${legacy}-finalize`))).status, 200);
        const acc = await cmd(env, id, accept, k(`d61-norev-${legacy}-accept`));
        assert.equal(acc.body.operation.status, "CONFIRMED", JSON.stringify(acc.body));
        assert.equal(acc.body.operation.report.connector_revision, null, "the report names no revision, not the live one");
        const got = await env.call("GET", `/bridge/v1/proposals/${id}`);
        assert.equal(got.body.view.connector_revision, null, "the view names no revision either");
      } finally { await env.close(); }
    });
  }

  it("recovery and replay of a lost acceptance use the recorded terms, not the reconfigured ones", async () => {
    const env = await setup(SANDBOX, BOTH);
    try {
      const id = await env.committed("d61-recover");
      env.client.lose.add("accept_proposal");
      const lost = await cmd(env, id, accept, k("d61-recover-accept"));
      assert.equal(lost.body.operation.status, "OUTCOME_UNKNOWN");
      Object.assign(env.config.context, LIVE_DEFAULT);
      const rec = await env.call("POST", `/bridge/v1/operations/${lost.body.operation.operation_id}/reconcile`, {}, k("d61-recover-rec"));
      assert.equal(rec.body.operation.status, "CONFIRMED", JSON.stringify(rec.body.operation));
      assert.equal(rec.body.state, "accepted");
      const replay = await cmd(env, id, accept, k("d61-recover-accept"));
      assert.equal(replay.replayed, true);
      assert.equal(replay.body.operation.status, "CONFIRMED");
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  it("PgStore: the recorded terms survive a restart into a reconfigured connector, and acceptance completes", async () => {
    const env = await setup(SANDBOX, { ...BOTH, durable: true });
    try {
      const id = await env.committed("d61-restart");
      await env.restart(LIVE_DEFAULT);
      assert.equal(env.config.context.seller_terms, "spend_only");
      assert.deepEqual((await env.store.getProposal(id))!.connector?.purchase_formats, "by_product");
      const acc = await cmd(env, id, accept, k("d61-restart-accept"));
      assert.equal(acc.body.operation.status, "CONFIRMED", JSON.stringify(acc.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });
});
