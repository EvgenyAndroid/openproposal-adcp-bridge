// D-52: the opt-in mapping for the owner's sandbox seller shape (purchase budget = total budget, impressions =
// floor(budget x 1000 / CPM), no per-purchase format refs, non-guaranteed products), against a fixture that mirrors it.
// Evidence: fixture. No live endpoint is called.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { termsDigest } from "@nfa-op-adcp/core";
import { NO_ADCP } from "../core/helpers.ts";
import { BRIEF, CLIENT_YAML, k, setup } from "./bridge-env.ts";

const SHAPE = { budget_and_impressions: true };
// D-61: the sandbox shape needs both connector opt-ins, which are now separate permissions.
const OPT_IN = { sellerTerms: "budget_and_impressions" as const, purchaseFormats: "by_product" as const };
type Env = Awaited<ReturnType<typeof setup>>;
const cmd = (env: Env, id: string, body: Record<string, unknown>, key: string) => env.call("POST", `/bridge/v1/proposals/${id}/commands`, body, key);
async function create(env: Env, tag: string) {
  const artifact = (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content: CLIENT_YAML })).body.artifact_id;
  return env.call("POST", "/bridge/v1/proposals", { artifact_id: artifact, brief: BRIEF }, k(`${tag}-create`));
}

describe("D-52: opt-in budget_and_impressions mapping", { skip: NO_ADCP }, () => {
  it("the default spend-only connector still refuses this seller shape", async () => {
    const env = await setup(SHAPE);
    try {
      const c = await create(env, "d52-default");
      assert.equal(c.status, 422);
      assert.equal(c.body.operation.status, "SUCCESSOR_REJECTED");
      assert.ok(c.body.operation.post_condition_failures.some((f: string) => f.includes("/purchases/0/budget")));
    } finally { await env.close(); }
  });

  it("opted in: request, revise, finalize and accept, with budget and impressions verified and carried", async () => {
    const env = await setup(SHAPE, OPT_IN);
    try {
      const c = await create(env, "d52-flow");
      assert.equal(c.status, 201, JSON.stringify(c.body));
      const id = c.body.bridge_proposal_id;
      const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k("d52-rev"));
      assert.equal(rev.status, 200, JSON.stringify(rev.body.operation?.post_condition_failures ?? rev.body));
      const terms = env.client.inner.transcript.filter((e) => e.tool === "refine_proposals").at(-1)!.response as any;
      const p = terms.results[0].proposals[0].commercial_terms.purchases[0];
      assert.deepEqual([p.budget, p.impressions], [80000, Math.floor((80000 * 1000) / 22)]);
      assert.equal("format_option_refs" in p, false);
      // The OpenProposal view carries them as a declared extension, with the product's delivery type.
      const ext = rev.body.view.projection.line_items[0].ext.nfa_op_adcp;
      assert.deepEqual([ext.purchase_budget, ext.impressions, ext.delivery_type], [80000, 3636363, "non_guaranteed"]);
      assert.equal(rev.body.view.decision, "supported_with_declared_extension");
      assert.equal((await cmd(env, id, { command: "finalize", expected_revision: 2 }, k("d52-fin"))).status, 200);
      const acc = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("d52-acc"));
      assert.equal(acc.status, 200, JSON.stringify(acc.body.operation?.post_condition_failures ?? acc.body));
      assert.equal(env.buys(), 1);
    } finally { await env.close(); }
  });

  for (const [what, mutate] of [
    ["impressions off by one", (p: any) => { p.impressions += 1; }],
    ["purchase budget different from the total", (p: any) => { p.budget -= 1; }],
    ["impressions rounded up instead of down", (p: any) => { p.impressions = Math.ceil((p.budget * 1000) / p.pricing.fixed_price) + (Number.isInteger((p.budget * 1000) / p.pricing.fixed_price) ? 1 : 0); }],
  ] as const) {
    it(`opted in: a revise with ${what} is refused, even with an honest digest`, async () => {
      const env = await setup(SHAPE, OPT_IN);
      try {
        const id = (await create(env, `d52-bad-${what.length}`)).body.bridge_proposal_id;
        env.client.transform.set("refine_proposals", (r) => {
          const s = r.results[0].proposals[0];
          mutate(s.commercial_terms.purchases[0]);
          s.terms_digest = termsDigest(s.commercial_terms);
          return r;
        });
        const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k(`d52-bad-${what.length}-rev`));
        assert.equal(rev.status, 422);
        assert.equal(rev.body.operation.status, "SUCCESSOR_REJECTED");
        assert.ok(rev.body.operation.post_condition_failures.some((f: string) => f.startsWith("profile.D-52")), JSON.stringify(rev.body.operation.post_condition_failures));
      } finally { await env.close(); }
    });
  }

  it("opted in: an accepted snapshot whose impressions changed is never reported as booked", async () => {
    const env = await setup(SHAPE, OPT_IN);
    try {
      const id = (await create(env, "d52-acc-bad")).body.bridge_proposal_id;
      await cmd(env, id, { command: "revise", expected_revision: 1 }, k("d52-acc-bad-rev"));
      await cmd(env, id, { command: "finalize", expected_revision: 2 }, k("d52-acc-bad-fin"));
      env.client.transform.set("accept_proposal", (r) => {
        const a = r.accepted_proposal;
        a.commercial_terms.purchases[0].impressions -= 10;
        a.terms_digest = termsDigest(a.commercial_terms);
        return r;
      });
      const acc = await cmd(env, id, { command: "accept", expected_revision: 3 }, k("d52-acc-bad-acc"));
      assert.notEqual(acc.status, 200);
      assert.equal(acc.body.operation.status, "MANUAL_REVIEW_REQUIRED");
    } finally { await env.close(); }
  });

  it("opted in: explicit seller format refs must match the client's formats (300x250 asked, 728x90 returned is refused)", async () => {
    const env = await setup(SHAPE, OPT_IN);
    try {
      const id = (await create(env, "d52-fmt")).body.bridge_proposal_id;
      env.client.transform.set("refine_proposals", (r) => {
        const s = r.results[0].proposals[0];
        s.commercial_terms.purchases[0].format_option_refs = [{ scope: "product", format_option_id: "display_728x90" }];
        s.terms_digest = termsDigest(s.commercial_terms);
        return r;
      });
      const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k("d52-fmt-rev"));
      assert.equal(rev.status, 422, JSON.stringify(rev.body.operation?.post_condition_failures));
      assert.ok(rev.body.operation.post_condition_failures.includes("intent.terms"));
      const fin = await cmd(env, id, { command: "finalize", expected_revision: 1 }, k("d52-fmt-fin"));
      assert.equal(fin.status, 422);
      assert.equal(env.seller.effects.filter((e) => e.kind === "simulated_inventory_hold").length, 0);
      assert.equal(env.buys(), 0);
    } finally { await env.close(); }
  });

  it("opted in: explicit seller format refs equal to the client's formats are accepted", async () => {
    const env = await setup(SHAPE, OPT_IN);
    try {
      const id = (await create(env, "d52-fmt-ok")).body.bridge_proposal_id;
      env.client.transform.set("refine_proposals", (r) => {
        const s = r.results[0].proposals[0];
        s.commercial_terms.purchases[0].format_option_refs = [{ scope: "product", format_option_id: "display_300x250" }];
        s.terms_digest = termsDigest(s.commercial_terms);
        return r;
      });
      const rev = await cmd(env, id, { command: "revise", expected_revision: 1 }, k("d52-fmt-ok-rev"));
      assert.equal(rev.status, 200, JSON.stringify(rev.body.operation?.post_condition_failures));
    } finally { await env.close(); }
  });
});
