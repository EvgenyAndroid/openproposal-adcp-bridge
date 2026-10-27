// Final-sweep review (snapshot 580d250) regressions in the pure core. Each test names its review ID.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSuccessor, dec, termsDigest } from "@nfa-op-adcp/core";
import { golden, goldenAdcp, op, reverse, rules } from "./helpers.ts";

const withDigest = (p: Record<string, any>): Record<string, any> => ({ ...p, terms_digest: termsDigest(p.commercial_terms) });

describe("R2-01: a digest string is not proof of the terms it names", () => {
  it("rejects a finalized successor whose terms changed but whose digest was kept", () => {
    const [p] = goldenAdcp();
    const source = withDigest(p);
    const tampered = structuredClone(source);
    tampered.commercial_terms.total_budget.amount = 99999;
    const post = [{ id: "finalize.terms_unchanged", pointer: "/terms_digest", expected: "source digest", why: "" }];
    assert.ok(checkSuccessor(tampered, post, source.terms_digest).includes("finalize.terms_unchanged"));
    assert.deepEqual(checkSuccessor(source, post, source.terms_digest), []);
  });

  it("rejects an accepted snapshot whose terms changed but whose digest was kept", () => {
    const [p] = goldenAdcp();
    const committed = withDigest(p);
    const accepted = structuredClone(committed);
    accepted.commercial_terms.purchases[0].pricing.fixed_price = 1;
    const post = [{ id: "accept.same_terms", pointer: "/accepted_proposal/terms_digest", expected: committed.terms_digest, why: "" }];
    assert.ok(checkSuccessor({ accepted_proposal: accepted }, post).includes("accept.same_terms"));
    assert.deepEqual(checkSuccessor({ accepted_proposal: committed }, post), []);
  });

  it("rejects an internally consistent digest that differs from the source terms on finalize", () => {
    const [p] = goldenAdcp();
    const source = withDigest(p);
    const other = structuredClone(source);
    other.commercial_terms.total_budget.amount = 70000;
    const recomputed = withDigest(other); // honest digest, different terms
    assert.deepEqual(checkSuccessor(recomputed, [{ id: "finalize.terms_unchanged", pointer: "/terms_digest", expected: "", why: "" }], source.terms_digest), ["finalize.terms_unchanged"]);
  });
});

describe("R2-07: reverse mapping blocks binding terms outside the spend-only, single-currency profile", () => {
  const blocked = (mutate: (p: Record<string, any>) => void) => {
    const [p, ctx] = goldenAdcp();
    const q = structuredClone(p) as Record<string, any>;
    mutate(q);
    const r = reverse(withDigest(q), ctx);
    return { decision: r.decision, rules: rules(r) };
  };

  it("does not drop a purchase impression quantity", () => {
    const r = blocked((q) => { q.commercial_terms.purchases[0].impressions = 999999; });
    assert.notEqual(r.decision, "supported");
    assert.ok(r.rules.has("adcp-only"));
  });

  it("blocks a total budget currency that differs from the pricing currency", () => {
    const r = blocked((q) => { q.commercial_terms.total_budget.currency = "EUR"; });
    assert.notEqual(r.decision, "supported");
    assert.ok(r.rules.has("44"));
  });

  it("blocks a missing or non-positive budget and a non-positive fixed CPM", () => {
    assert.notEqual(blocked((q) => { delete q.commercial_terms.total_budget; }).decision, "supported");
    assert.notEqual(blocked((q) => { q.commercial_terms.total_budget.amount = 0; }).decision, "supported");
    assert.notEqual(blocked((q) => { q.commercial_terms.purchases[0].pricing.fixed_price = 0; }).decision, "supported");
  });

  it("blocks every other binding purchase and pricing field, and keeps non-binding references", () => {
    for (const [field, value] of [["catalog_ids", ["c1"]], ["daily_budget_cap", { amount: 1, currency: "USD" }], ["min_spend_target", 1], ["audience_evidence_pins", []]] as const) {
      assert.notEqual(blocked((q) => { q.commercial_terms.purchases[0][field] = value; }).decision, "supported", field);
    }
    assert.notEqual(blocked((q) => { q.commercial_terms.purchases[0].pricing.floor_price = 5; }).decision, "supported");
    assert.notEqual(blocked((q) => { q.commercial_terms.budget_cap_timezone = "UTC"; }).decision, "supported");
    assert.equal(blocked((q) => { q.commercial_terms.purchase_order_ref = "PO-1"; }).decision, "supported");
  });
});

describe("R2-09: format references compare structurally", () => {
  it("treats a reordered but equal format reference as the same format", () => {
    const [p, ctx] = goldenAdcp();
    const q = structuredClone(p) as Record<string, any>;
    const ref = q.commercial_terms.purchases[0].format_option_refs[0];
    q.commercial_terms.purchases[0].format_option_refs[0] = Object.fromEntries(Object.entries(ref).reverse());
    assert.equal(reverse(withDigest(q), ctx).decision, "supported");
    q.commercial_terms.purchases[0].format_option_refs[0] = { ...ref, format_option_id: "display_728x90" };
    assert.notEqual(reverse(withDigest(q), ctx).decision, "supported");
  });
});

describe("R2-10: inexact money is a named blocker, never an exception or a rounding", () => {
  it("blocks an amount or rate that cannot travel as an exact JSON number", () => {
    const amount: any = golden();
    amount.line_items[0].commitment.amount = dec("80000.000000000000001");
    const rate: any = golden();
    rate.line_items[0].pricing[0].agreed_rate = dec("0.30000000000000001");
    rate.line_items[0].pricing[0].gross_rate = dec("0.30000000000000001");
    for (const w of [amount, rate]) {
      let r;
      assert.doesNotThrow(() => { r = op(w); });
      assert.ok(rules(r!).has("D-05"), JSON.stringify(r!.blocking_reasons));
      assert.equal(r!.decision === "supported", false);
    }
    const plainDecimal: any = golden();
    plainDecimal.line_items[0].commitment.amount = dec("80000.0");
    assert.equal(op(plainDecimal).decision, op(golden()).decision);
  });
});
