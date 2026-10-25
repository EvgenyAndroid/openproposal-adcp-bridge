// Financial and lifecycle invariants (CLAUDE_BUILD_PROMPT §6) that the pure core can prove. Store, dispatch and
// reconciliation invariants (7, 9 at runtime, 10) belong to Phases 2-3.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manifestLoss, roundTrip } from "@nfa-op-adcp/core";
import { CTX, golden, goldenAdcp, op, reverse } from "./helpers.ts";

describe("invariants", () => {
  it("8: assent and negotiation history are never manufactured, and their loss is declared by the policy", () => {
    const g = golden();
    g.proposal.assent = { buyer: { at: "2026-10-24T00:00:00Z" }, seller: { at: "2026-10-24T00:00:00Z" } };
    g.proposal.negotiation_history = [{ version: 1, actor: "seller", action: "proposed", fields_changed: [], at: "2026-10-01T00:00:00Z" }];
    const r = op(g);
    assert.equal(r.decision, "supported", JSON.stringify(r.blocking_reasons));
    assert.ok(!JSON.stringify(r.projection).includes("assent"));
    const rt = roundTrip(g, r, CTX);
    assert.deepEqual(rt.undeclared, []);
    assert.deepEqual(rt.unused_declarations, []);
    assert.match(rt.fields.find((f) => f.pointer.startsWith("/proposal/assent"))?.declared_loss ?? "", /^Row 7 \(field policy\)/);
    assert.ok(!("assent" in (rt.op_view as any).proposal));
  });

  it("8: an accepted AdCP snapshot never becomes OpenProposal assent", () => {
    const [p, ctx] = goldenAdcp();
    Object.assign(p, { proposal_status: "accepted", media_buy_id: "mb_fixture_1", accepted_at: "2026-10-24T12:00:00Z" });
    const view = reverse(p, ctx).op_view as any;
    assert.ok(!("assent" in view.proposal));
    assert.deepEqual(view.ext.nfa_op_adcp.acceptance_evidence, { media_buy_id: "mb_fixture_1", accepted_at: "2026-10-24T12:00:00Z" });
  });

  it("policy-declared losses never cover a commercial term", () => {
    for (const p of ["/line_items/0/commitment/amount", "/line_items/0/commitment/currency", "/line_items/0/commitment/flight_start",
      "/line_items/0/pricing/0/agreed_rate", "/line_items/0/pricing/0/currency", "/proposal/proposal_id", "/line_items/0/line_item_id"]) {
      assert.equal(manifestLoss(p), undefined, p);
    }
    assert.match(manifestLoss("/proposal/assent") ?? "", /^Row 7/);
    assert.match(manifestLoss("/line_items/0/buyer_supplied/segments") ?? "", /^Row 25\.d/);
  });

  it("4: forecasts and derived units never become delivery guarantees", () => {
    const g = golden();
    g.line_items[0]!.availability = { unit: "impressions", basis: "forecast", type: "forecast", quantity: "3333333" };
    const r = op(g);
    assert.equal(r.decision, "supported", JSON.stringify(r.blocking_reasons));
    assert.ok(!/impressions|forecast/.test(JSON.stringify(r.projection)));
  });

  it("5: a 3.3 terms-only commitment is never a hold", () => {
    const [p, ctx] = goldenAdcp();
    Object.assign(p, { proposal_status: "committed", hold_policy: { available: false } });
    const r = reverse(p, ctx);
    assert.ok(!("hold_status" in (r.op_view as any).line_items[0]));
    assert.equal(r.decision, "inspection_only");
  });
});
