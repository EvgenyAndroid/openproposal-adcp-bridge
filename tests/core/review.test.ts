// Regression tests for the owner's 25 October 2026 review, numbered as in that review. Each was a false approval or
// silent loss in the Phase 0 harness before the fix.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { dec, jcs, parseOpYaml, roundTrip, termsDigest, EXPECTED_LOSS, leaves } from "@nfa-op-adcp/core";
import { CTX, GOLDEN_YAML, ROOT, golden, goldenAdcp, op, redigest, reverse, rules } from "./helpers.ts";

describe("review 1: selections and targeting are enforced or rejected", () => {
  it("a non-default selection blocks", () => {
    const g = golden();
    g.selections = { properties: ["other-site"] };
    const r = op(g);
    assert.ok(rules(r).has("S1"));
    assert.equal(r.projection, null);
  });

  it("a selection equal to the default is allowed", () => {
    const g = golden();
    g.selections = { properties: ["fixture-news"] };
    assert.equal(op(g).decision, "supported");
  });

  it("an unknown selection key blocks", () => {
    const g = golden();
    g.selections = { pricing: "cheaper" };
    assert.ok(rules(op(g)).has("S1"));
  });

  it("geo no product enforces blocks", () => {
    const g = golden();
    g.line_items[0]!.geo = ["CA"];
    const r = op(g);
    assert.ok(rules(r).has("19"));
    assert.equal(r.projection, null);
  });

  it("geo enforced by a configured product maps to that product", () => {
    const g = golden();
    g.line_items[0]!.geo = ["US"];
    const r = op(g);
    assert.equal(r.decision, "supported", JSON.stringify(r.blocking_reasons));
    assert.equal((r.projection as any).commercial_terms.purchases[0].product_id, "fixture_news_display_us");
  });

  it("geo bounds without a chosen value block", () => {
    const g = golden();
    g.line_items[0]!.geo = { allowed: ["US-NY", "US-CA"] };
    assert.ok(rules(op(g)).has("S2"));
  });

  it("two included properties are not reduced to the first", () => {
    const g = golden();
    g.line_items[0]!.properties = { available: [{ id: "fixture-news" }, { id: "fixture-markets" }], included: ["fixture-news", "fixture-markets"] };
    const r = op(g);
    assert.ok(rules(r).has("19"));
    assert.equal(r.projection, null);
  });

  it("every present composition term must be covered by the product", () => {
    const g = golden();
    g.line_items[0]!.environments = { available: ["web_desktop"], included: ["web_desktop"] };
    assert.ok(rules(op(g)).has("19"));
  });
});

describe("review 2: the reverse flight comes from the purchase", () => {
  it("a purchase inside a wider MediaBuy window keeps its own dates", () => {
    const [p, ctx] = goldenAdcp();
    Object.assign(p.commercial_terms.purchases[0], { start_time: "2026-11-15T00:00:00-05:00", end_time: "2026-12-01T23:59:59-05:00" });
    const r = reverse(redigest(p), ctx);
    const c = (r.op_view as any).line_items[0].commitment;
    assert.deepEqual([c.flight_start, c.flight_end], ["2026-11-15T00:00:00-05:00", "2026-12-01T23:59:59-05:00"]);
    assert.deepEqual((r.op_view as any).ext.nfa_op_adcp.media_buy_window, { start_time: "2026-11-02T00:00:00-05:00", end_time: "2026-12-21T23:59:59-05:00" });
  });

  it("a purchase outside the MediaBuy window blocks", () => {
    const [p, ctx] = goldenAdcp();
    p.commercial_terms.purchases[0].end_time = "2026-12-31T23:59:59-05:00";
    const r = reverse(redigest(p), ctx);
    assert.ok(rules(r).has("48.d"));
    assert.equal(r.decision, "inspection_only");
  });
});

describe("review 3: the round trip compares every field", () => {
  const rt = () => roundTrip(golden(), op(golden()), CTX);

  it("declares every difference and no stale declaration", () => {
    const r = rt();
    assert.deepEqual(r.undeclared, []);
    assert.deepEqual(r.unused_declarations, []);
    assert.ok(r.digest.match);
    assert.ok(Object.keys(EXPECTED_LOSS).length > 0);
  });

  it("compares all source leaves", () => {
    const g = golden();
    const src = [...leaves({ proposal: g.proposal, line_items: g.line_items })].map(([p]) => p);
    const compared = new Set(rt().fields.map((f) => f.pointer));
    assert.deepEqual(src.filter((p) => !compared.has(p)), []);
  });

  it("has every required output and is supported", () => {
    const r = rt();
    assert.deepEqual(r.missing_required, []);
    assert.equal(r.decision, "supported", JSON.stringify(r.blocking_reasons));
    const view = r.op_view as any;
    assert.equal(view.proposal.brief_ref, "bridge:brief/fixture-0001");
    assert.equal(view.line_items[0].commitment.idempotency_key, "fixture-buyer-commit-0001-display");
  });

  it("returns collapsed terms with their included values", () => {
    for (const c of rt().collapsed_checks) assert.ok(c.equal, JSON.stringify(c));
  });

  it("without a bridge record the view is inspection-only", () => {
    const [p] = goldenAdcp();
    const r = reverse(p, CTX);
    assert.equal(r.decision, "inspection_only");
    assert.ok(r.missing_required.includes("/proposal/brief_ref"));
    assert.ok(r.missing_required.includes("/line_items/0/commitment/idempotency_key"));
  });
});

describe("review 4: budget guidance is advice, not a commitment envelope", () => {
  it("guidance goes to the extension, never commitment_bounds", () => {
    const [p, ctx] = goldenAdcp();
    p.total_budget_guidance = { min: 10000, recommended: 80000, max: 500000, currency: "USD" };
    const r = reverse(p, ctx);
    assert.ok(!("commitment_bounds" in (r.op_view as any).line_items[0]));
    assert.equal((r.op_view as any).ext.nfa_op_adcp.total_budget_guidance.max, 500000);
  });

  it("bounds are validated but not projected", () => {
    const g = golden();
    g.line_items[0]!.commitment.amount = dec("600000.00");
    assert.ok(rules(op(g)).has("47.a"));
  });
});

describe("review 5: one eligibility check and one acceptance-evidence check", () => {
  const blocked = (mutate: (g: ReturnType<typeof golden>) => void, rule: string) => {
    const g = golden();
    mutate(g);
    const r = op(g);
    assert.ok(rules(r).has(rule), `${rule}: ${JSON.stringify([...rules(r)])}`);
    assert.equal(r.projection, null);
  };

  it("a withdrawn proposal blocks", () => blocked((g) => { g.proposal.status = "withdrawn"; }, "6"));
  it("a withdrawn line blocks", () => blocked((g) => { g.line_items[0]!.status = "withdrawn"; }, "17"));
  it("an expired offer blocks", () => blocked((g) => { g.proposal.valid_until = "2026-10-20T00:00:00Z"; }, "8.b"));
  it("a future offer blocks", () => blocked((g) => { g.proposal.valid_from = "2026-10-30T00:00:00Z"; }, "8.a"));
  it("an expired price blocks", () => blocked((g) => { g.line_items[0]!.pricing[0].price_valid_until = "2026-10-24T00:00:00Z"; }, "43"));
  it("a flight ending before it starts blocks", () => blocked((g) => { g.line_items[0]!.commitment.flight_end = "2026-11-01T00:00:00-05:00"; }, "48.e"));

  it("accepted without evidence is neither agreed nor converted", () => {
    const [p, ctx] = goldenAdcp();
    p.proposal_status = "accepted";
    const r = reverse(p, ctx);
    const view = r.op_view as any;
    assert.notEqual(view.proposal.status, "agreed");
    assert.notEqual(view.line_items[0].hold_status?.state, "converted");
    assert.equal(r.decision, "inspection_only");
    assert.ok(rules(r).has("D-07"));
  });

  it("accepted with seller evidence is agreed and converted", () => {
    const [p, ctx] = goldenAdcp();
    Object.assign(p, { proposal_status: "accepted", media_buy_id: "mb_fixture_1", accepted_at: "2026-10-24T12:00:00Z" });
    const view = reverse(p, ctx).op_view as any;
    assert.equal(view.proposal.status, "agreed");
    assert.equal(view.line_items[0].status, "agreed");
    assert.equal(view.line_items[0].hold_status.state, "converted");
  });
});

describe("review 6: definition pins are not an optional flag", () => {
  it("a proposal carrying pins is not executable on a 3.2 session", () => {
    const [p, ctx] = goldenAdcp();
    p.commercial_terms.definition_pins = [{ ref_kind: "format_option", reference: { x: 1 }, content_digest: "sha256:" + "A".repeat(43) }];
    const r = reverse(redigest(p), ctx);
    assert.ok(rules(r).has("adcp-only"));
    assert.equal(r.decision, "inspection_only");
  });

  it("DECISIONS no longer lists pins as an optional flag", () => {
    const text = readFileSync(join(ROOT, "docs", "DECISIONS.md"), "utf8");
    assert.ok(!text.includes("beta.definition_pins"), "D-01 still lists definition pins as an optional flag");
  });
});

describe("review 8: numbers", () => {
  it("a large integer uses the ECMAScript form", () => {
    assert.equal(jcs({ n: 1e21 }), '{"n":1e+21}');
    assert.equal(jcs({ n: 10n ** 21n }), '{"n":1e+21}');
    assert.equal(termsDigest({ n: 10n ** 21n }), termsDigest({ n: 1e21 }));
  });

  it("an integer a double cannot hold raises", () => {
    assert.throws(() => jcs({ n: 2n ** 53n + 1n }), RangeError);
  });

  it("an integer YAML budget equals the decimal one", () => {
    const a = op(golden());
    const b = op(parseOpYaml(GOLDEN_YAML.replace("amount:          80000.00", "amount:          80000")) as any);
    assert.equal(b.decision, "supported", JSON.stringify(b.blocking_reasons));
    assert.equal((a.projection as any).terms_digest, (b.projection as any).terms_digest);
  });

  it("string and boolean amounts are rejected", () => {
    for (const bad of ["80000.00", true]) {
      const g = golden();
      g.line_items[0]!.commitment.amount = bad;
      assert.ok(rules(op(g)).has("48.b"), String(bad));
    }
  });
});
