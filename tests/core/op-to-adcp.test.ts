import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dec, termsDigest } from "@nfa-op-adcp/core";
import { PROFILE_ID } from "@nfa-op-adcp/profile";
import { loadValidator, validationErrors } from "@nfa-op-adcp/core/adcp-schema";
import { CTX, NO_ADCP, NO_OP, SCHEMAS, golden, op, rules, upstreamYaml } from "./helpers.ts";

describe("OpenProposal -> AdCP", () => {
  it("golden fixture is supported and never dispatched", () => {
    const r = op(golden());
    assert.equal(r.decision, "supported", JSON.stringify(r.blocking_reasons));
    assert.equal(r.dispatched, false);
    const p = r.projection as Record<string, any>;
    assert.equal(p.proposal_status, "draft");
    assert.equal(p.expires_at, "2026-11-15T23:59:59Z"); // earliest of offer and price clocks
    assert.equal(p.commercial_terms.purchases[0].pricing.fixed_price, 24);
    assert.ok(!("total_budget_guidance" in p));
    assert.equal(termsDigest(p.commercial_terms), p.terms_digest);
  });

  it("golden projection validates against the AdCP 3.2.12 CanonicalProposal schema", { skip: NO_ADCP }, () => {
    assert.deepEqual(validationErrors(loadValidator(SCHEMAS), op(golden()).projection), []);
  });

  it("date-only flight blocks", () => {
    const g = golden();
    g.line_items[0]!.commitment.flight_start = "2026-11-02";
    assert.ok(rules(op(g)).has("48.d"));
  });

  it("self-declared hold blocks", () => {
    const g = golden();
    g.line_items[0]!.hold_status.state = "held";
    assert.ok(rules(op(g)).has("49.d"));
  });

  it("gross and agreed rates must match", () => {
    const g = golden();
    g.line_items[0]!.pricing[0].gross_rate = dec("26.00");
    assert.ok(rules(op(g)).has("40"));
  });

  it("two pricing rows block", () => {
    const g = golden();
    g.line_items[0]!.pricing.push(structuredClone(g.line_items[0]!.pricing[0]));
    assert.ok(rules(op(g)).has("38.a"));
  });

  it("confidential rates never reach the projection or the field report", () => {
    const g = golden();
    Object.assign(g.line_items[0]!.pricing[0], { seller_rate: dec("20.40"), floor: dec("21.00") });
    const r = op(g);
    assert.equal(r.decision, "supported");
    const text = JSON.stringify(r.projection) + JSON.stringify(r.fields);
    assert.ok(!text.includes("20.4") && !text.includes("21.0"));
  });

  it("upstream examples are inspection-only with named reasons", { skip: NO_OP }, () => {
    const prop = upstreamYaml("proposal.yaml");
    const expect: Record<string, string[]> = {
      display: ["5", "S3", "48.d", "63", "66.a", "54"],
      ctv: ["18", "41", "49.d", "63"],
      audio: ["18", "41", "63"],
    };
    for (const [ex, must] of Object.entries(expect)) {
      const r = op({ profile: PROFILE_ID, proposal: prop, line_items: [upstreamYaml(`line-item-${ex}.yaml`)] });
      assert.ok(!rules(r).has("D-04"), `${ex}: the bridge-joined example is a structurally valid wrapper`);
      assert.equal(r.decision, "unsupported");
      assert.equal(r.projection, null);
      const have = rules(r);
      assert.deepEqual(must.filter((m) => !have.has(m)), [], ex);
    }
  });

  it("blocks on each binding term with no v0.1 mapping, one at a time", () => {
    const terms: [string, string, unknown][] = [
      ["frequency_cap", "37", { max: { min: 1, max: 5 }, period: "day", basis: "device" }],
      ["cancellation_policy", "51", { available: ["30_day"], included: ["30_day"] }],
      ["exclusivity", "52", { available: ["category"], included: ["category"] }],
      ["creative_policy", "53", { restricted: ["alcohol"] }],
      ["committed_metrics", "54", [{ metric: "viewable_rate", value: dec("0.70"), basis: "mrc" }]],
      ["measurement_source", "55", { available: [{ vendor: "IAS" }], included: ["IAS"] }],
      ["shortfall_remedy", "56", { available: ["makegood"], included: ["makegood"] }],
      ["reporting", "57", { available: [{ feed_type: "aggregate" }], included: ["aggregate"] }],
      ["billing", "70", { payment_terms: "net-30" }],
      ["assets", "30", [{ asset_id: "a1", approval_status: "approved" }]],
      ["terms_acceptance_required", "61", true],
    ];
    for (const [key, rule, value] of terms) {
      const g = golden();
      g.line_items[0]![key] = value;
      const r = op(g);
      assert.ok(rules(r).has(rule), `${key} should block as ${rule}`);
      assert.equal(r.projection, null, key);
    }
  });

  it("is deterministic: identical input and context give identical reports", () => {
    assert.equal(JSON.stringify(op(golden())), JSON.stringify(op(golden())));
  });

  it("rule 49.a: hold_available blocks when the seller cannot place a hold", () => {
    const noFinalize = { ...CTX, seller_capabilities: { ...CTX.seller_capabilities!, lifecycle_tools: ["request_proposals", "accept_proposal"] } };
    assert.ok(rules(op(golden(), noFinalize)).has("49.a"));
    assert.ok(!rules(op(golden())).has("49.a"));
  });
});
