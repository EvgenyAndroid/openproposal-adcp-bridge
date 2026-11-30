import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateAdcp } from "@nfa-op-adcp/core";
import type { BridgeContext } from "@nfa-op-adcp/profile";
import { CTX, NO_ADCP, guide, rules } from "./helpers.ts";

const committed = () => structuredClone(guide().find((g) => g.proposal.proposal_status === "committed")!.proposal) as Record<string, any>;
const ctxWith = (extra: Partial<BridgeContext> = {}): BridgeContext => ({
  ...CTX,
  product_catalog: { ...CTX.product_catalog, premium_video_q4: { pricing_option_id: "cpm_guaranteed", channel: "display", enforces: {} } },
  ...extra,
});
const run = (p: Record<string, any>, ctx = ctxWith()) => evaluateAdcp("t", p, ctx, "upstream_example");

describe("AdCP -> OpenProposal (AdCP 3.2.12 guide examples)", { skip: NO_ADCP }, () => {
  it("a committed 3.2 proposal projects as an inventory hold", () => {
    const p = committed();
    const r = run(p, ctxWith({ evaluated_at: "2026-09-01T00:00:00Z" })); // the guide's hold runs to 2026-09-15
    assert.ok(r.digest.match);
    const li = (r.op_view as any).line_items[0];
    assert.equal(li.hold_status.state, "held");
    assert.equal(li.hold_status.hold_expires_at, p.expires_at);
    assert.equal(li.pricing[0].price_valid_until, p.expires_at);
  });

  it("a lapsed hold projects as expired", () => {
    const r = run(committed());
    assert.equal((r.op_view as any).proposal.status, "expired");
    assert.equal((r.op_view as any).line_items[0].hold_status.state, "expired");
    assert.ok(rules(r).has("D-07"));
  });

  it("a 3.3 hold_policy is never projected as held", () => {
    const p = committed();
    p.hold_policy = { available: false }; // 3.3.0-beta.0 terms-only shape
    const r = run(p);
    assert.ok(!("hold_status" in (r.op_view as any).line_items[0]));
    assert.ok(rules(r).has("adcp-only"));
  });

  it("a draft has no hold", () => {
    const p = structuredClone(guide().find((g) => g.proposal.proposal_status === "draft")!.proposal);
    assert.ok(!("hold_status" in (run(p).op_view as any).line_items[0]));
  });

  it("upstream examples are inspection-only and name their missing fields", () => {
    for (const { proposal } of guide()) {
      const r = evaluateAdcp("g", proposal, CTX, "upstream_example");
      assert.equal(r.decision, "inspection_only");
      assert.ok(r.missing_required.includes("/proposal/brief_ref"));
    }
  });

  it("tampered terms fail the digest", () => {
    const p = committed();
    p.commercial_terms.purchases[0].pricing.fixed_price = 17;
    const r = run(p);
    assert.equal(r.digest.match, false);
    assert.ok(rules(r).has("N-01"));
  });

  it("brand is reported lost", () => {
    const lost = run(committed()).fields.filter((f) => f.pointer.startsWith("/commercial_terms/brand"));
    assert.ok(lost.length && lost.every((f) => f.verdict === "lost"));
  });
});
