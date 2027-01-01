// AdCP -> OpenProposal 1.0 (D-73): the document, its record_digest, holds and assent.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { BridgeContext, Wrapper } from "@nfa-op-adcp/profile";
import { DIGEST_EXCLUDED, bindingRecord, dec, evaluateAdcpV02, op10Facts, parseOpYaml, plain, recordDigest, validateWrapperV02 } from "@nfa-op-adcp/core";
import { CTX, ROOT, op, redigest } from "./helpers.ts";

const SPEC = join(ROOT, "reference_sources", "openproposal-1-0", "spec", "openproposal-3.0.md");
const NO_OP10 = existsSync(SPEC) ? false : "OpenProposal 1.0 checkout not fetched (see README Testing)";
const SOURCE = parseOpYaml(readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct-1.0.yaml"), "utf8")) as Wrapper & { proposal: Record<string, any> };
const ENDPOINT = "fixture://seller/mcp";
const BASE: BridgeContext = {
  ...CTX,
  identity_map: { "reg:fixture-seller": { ...CTX.identity_map["reg:fixture-seller"]!, domain: "fixture-seller.example" } },
  buyer: { ...CTX.buyer, domain: "fixture-agency.example" },
  product_catalog: { fixture_news_display: { pricing_option_id: "fixture_cpm_usd", channel: "display", enforces: { properties: ["domain:fixture-news.example"], formats: ["display/300x250"] } } },
};
const first = op(SOURCE, BASE);
const adcp = (mutate: (p: any) => void = () => {}) => { const p = structuredClone(first.projection) as any; mutate(p); return redigest(p); };
const rec = first.bridge_record!;
const CTX10: BridgeContext = { ...BASE, op10: op10Facts(SOURCE)!, bridge_records: { [rec.adcp_proposal_id]: rec } };
const write = (p = adcp(), ctx = CTX10) => evaluateAdcpV02("t", p, ctx, "fixture", ENDPOINT);
type Doc = Record<string, any>;
const doc = (r: ReturnType<typeof write>) => (r.op_view as Doc).proposal as Doc;
const places = (r: ReturnType<typeof write>) => r.blocking_reasons.map((b) => b.pointer);

describe("v0.2: an AdCP proposal as an OpenProposal 1.0 document", () => {
  it("is complete, valid, and reads back to the same AdCP terms", () => {
    const r = write();
    assert.deepEqual(r.blocking_reasons, []);
    const { ext: _ext, ...wrapper } = r.op_view as Doc;
    assert.deepEqual(validateWrapperV02(wrapper), []);
    const back = op(parseOpYaml(JSON.stringify(wrapper)) as Wrapper, BASE);
    assert.deepEqual(back.blocking_reasons, []);
    assert.equal(back.projection!.terms_digest, first.projection!.terms_digest);
  });

  it("without a source for the 1.0-only facts it is inspection-only, and names each gap", () => {
    const { op10: _, ...ctx } = CTX10;
    const r = write(adcp(), ctx);
    assert.equal(r.decision, "inspection_only");
    for (const p of ["/proposal/seller/domain", "/proposal/issued_to/buyer/domain", "/proposal/issued_to/advertiser/legal_name", "/proposal/line_items/0/properties/available", "/proposal/line_items/0/measurement/invoiced_on"]) assert.ok(places(r).includes(p), p);
  });

  const REFUSED: [string, string, (p: any) => void, ((c: BridgeContext) => void)?][] = [
    ["another brand", "/commercial_terms/brand/domain", (p) => { p.commercial_terms.brand.domain = "other.example"; }],
    ["a brand narrowed by country", "/commercial_terms/brand/countries", (p) => { p.commercial_terms.brand.countries = ["US"]; }],
    ["a brand narrowed by brand_id", "/commercial_terms/brand/brand_id", (p) => { p.commercial_terms.brand.brand_id = "b"; }],
    ["a price breakdown", "/commercial_terms/purchases/0/pricing/price_breakdown", (p) => { p.commercial_terms.purchases[0].pricing.price_breakdown = { list_price: 30 }; }],
    ["an AdCP-only term", "/commercial_terms/pacing", (p) => { p.commercial_terms.pacing = "even"; }],
    ["a guaranteed product", "product:fixture_news_display", () => {}, (c) => { c.product_catalog.fixture_news_display!.delivery_type = "guaranteed"; }],
    ["a product term v0.2 does not write", "product:fixture_news_display/audiences", () => {}, (c) => { c.product_catalog.fixture_news_display!.enforces.audiences = ["a"]; }],
    ["a property with no verified entry", "/proposal/line_items/0/properties/available", () => {}, (c) => { c.product_catalog.fixture_news_display!.enforces.properties!.push("domain:more.example"); }],
    ["a seller whose domain is not the endpoint's", "/proposal/seller/domain", () => {}, (c) => { c.op10!.seller.domain = "other.example"; }],
    ["a revision whose chain is not recorded", "/proposal/proposal_id", (p) => { p.parent_proposal_id = "x"; }, (c) => { c.bridge_records = {}; }],
    ["a line name over 120 characters", "/proposal/line_items/0/name", () => {}, (c) => { c.op10!.line_item_name = "x".repeat(121); }],
  ];
  for (const [name, pointer, mutate, context] of REFUSED) {
    it(`is inspection-only for ${name}`, () => {
      const ctx = structuredClone(CTX10);
      context?.(ctx);
      const r = write(adcp(mutate), ctx);
      assert.equal(r.decision, "inspection_only");
      assert.ok(places(r).includes(pointer), JSON.stringify(r.blocking_reasons));
    });
  }

  it("carries a product minimum as a spend bound", () => {
    assert.deepEqual(doc(write(adcp((p) => { p.commercial_terms.purchases[0].pricing.min_spend_per_package = 10000; }))).line_items[0].commitment.bounds, [{ unit: "spend", min: 10000 }]);
  });
});

describe("v0.2 holds and agreement", () => {
  const committed = adcp((p) => { p.proposal_status = "committed"; });
  const accepted = adcp((p) => { p.proposal_status = "accepted"; delete p.expires_at; p.media_buy_id = "mb_1"; p.accepted_at = "2026-10-25T00:05:00Z"; });
  const held = doc(write(committed)), ids = [held.line_items[0].line_item_id];
  const digest = recordDigest(held, ids);
  const commit = (over: object = {}): BridgeContext => ({ ...CTX10, op10_commitments: { [rec.adcp_proposal_id]: { version: held.version, record_digest: digest, at: "2026-10-25T00:04:00Z", ...over } } });

  it("a committed proposal is a hold bound to the document's digest", () => {
    assert.deepEqual(held.line_items[0].hold, { status: "held", version: 1, record_digest: digest, valid_until: committed.expires_at });
    assert.equal(held.assent, undefined);
    assert.equal(held.offer_window, undefined, "the clock is the hold's, so agreement does not change the document");
  });

  it("an accepted one is agreed only with both assent entries", () => {
    const r = write(accepted, commit());
    assert.deepEqual(r.blocking_reasons, []);
    assert.equal(doc(r).status, "agreed");
    assert.deepEqual(doc(r).assent, [
      { role: "commitment", version: 1, line_item_ids: ids, record_digest: digest, at: "2026-10-25T00:04:00Z" },
      { role: "acceptance", version: 1, line_item_ids: ids, record_digest: digest, at: "2026-10-25T00:05:00Z" },
    ]);
    assert.equal(recordDigest(doc(r), ids), digest);
  });

  it("never claims agreement without a commitment, or for another digest, version or price", () => {
    const cheaper = structuredClone(accepted);
    cheaper.commercial_terms.purchases[0].pricing.fixed_price = 23;
    for (const r of [write(accepted), write(accepted, commit({ record_digest: `sha256:${"0".repeat(64)}` })), write(accepted, commit({ version: 2 })), write(redigest(cheaper), commit())]) {
      assert.equal(r.decision, "inspection_only");
      assert.ok(places(r).includes("/proposal/assent"));
      assert.deepEqual([doc(r).status, doc(r).line_items[0].status, doc(r).assent], [undefined, undefined, undefined]);
    }
  });
});

describe("record_digest (1.0 section 4.1.5)", () => {
  const sample: Doc = {
    proposal_id: "p", version: 3, status: "agreed", assent: [1], negotiation_history: [2], case_studies: [3], description: "é \u20ac",
    line_items: [
      { line_item_id: "a", status: "x", hold: {}, availability: {}, assets: [], external_references: [], pricing: [{ pricing_id: "c", gross_rate: dec("24.00"), min_rate: 21 }],
        display: { addressable_scale: 1, buyer_supplied: { segments: [1], suppression_list: {}, note: 1 } }, ooh: { frames: [1], audience_metrics: 1, slots: 2 }, linear_tv: { rotation: 1 }, print: { material_reference: 1 } },
      { line_item_id: "b" },
    ],
  };
  it("removes the listed paths, keeps emptied objects and the named lines only", () => {
    assert.deepEqual(plain(bindingRecord(sample, ["a"])), {
      proposal_id: "p", description: "é €",
      line_items: [{ line_item_id: "a", pricing: [{ pricing_id: "c", gross_rate: "24.00" }], display: { buyer_supplied: { note: 1 } }, ooh: { slots: 2 }, linear_tv: {}, print: {} }],
    });
  });

  it("matches a digest worked out by IAB Tech Lab's Proposal Store for the same document", () => {
    assert.equal(recordDigest(sample, ["a"]), "sha256:cb43970a462839f446886bf1e9393194955621bd7772ad69716063f9f6a71b62");
    assert.equal(recordDigest(sample, ["a", "b"]), "sha256:4db015a1439231f4be897031699dfc5006d4ec7d6665d4ae12b3570e0aa7ea4e");
  });

  it("does not change with what it excludes, and does with a term", () => {
    const d = recordDigest(sample, ["a"]), copy = structuredClone(sample);
    copy.version = 4; copy.line_items[0].pricing[0].min_rate = 1;
    assert.equal(recordDigest(copy, ["a"]), d);
    copy.line_items[0].pricing[0].gross_rate = 24.01;
    assert.notEqual(recordDigest(copy, ["a"]), d);
  });

  it("refuses a missing line or a number JSON cannot carry exactly", () => {
    assert.throws(() => recordDigest(sample, ["zz"]));
    assert.throws(() => recordDigest(sample, []));
    assert.throws(() => recordDigest({ ...sample, x: dec("0.12345678901234567890") }, ["a"]));
  });

  it("uses exactly the specification's path list", { skip: NO_OP10 }, () => {
    const spec = readFileSync(SPEC, "utf8");
    const block = /\*\*Binding record\.\*\*[\s\S]*?```\r?\n([\s\S]*?)```/.exec(spec)![1]!;
    assert.deepEqual(block.trim().split(/\r?\n/), [...DIGEST_EXCLUDED]);
  });
});
