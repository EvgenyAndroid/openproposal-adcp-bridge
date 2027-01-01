// OpenProposal 1.0 under profile v0.2 (D-72). Two promises: an offer inside the subset gives AdCP exactly what the same
// offer gives under v0.1, and every key 1.0 defines is carried, checked, reported or refused. None is silently dropped.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { PROFILE_ID, PROFILE_ID_V02, manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { OP10_FIELDS, OP10_LISTS, OP10_MARKERS, OP10_OBJECTS, buildRefineProposals, buildRequestProposals, compatibilityReport, dec, parseOpYaml, readSource } from "@nfa-op-adcp/core";
import { loadValidator, validationErrors } from "@nfa-op-adcp/core/adcp-schema";
import { CTX, NO_ADCP, ROOT, SCHEMAS, golden, op, rules } from "./helpers.ts";

const OP_10 = join(ROOT, "reference_sources", "openproposal-1-0");
const NO_OP10 = existsSync(OP_10) ? false : "OpenProposal 1.0 checkout not fetched (see README Testing)";
const YAML_10 = readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct-1.0.yaml"), "utf8");

const CTX10: BridgeContext = {
  ...CTX,
  identity_map: { "reg:fixture-seller": { ...CTX.identity_map["reg:fixture-seller"]!, domain: "fixture-seller.example" } },
  buyer: { ...CTX.buyer, domain: "fixture-agency.example" },
  product_catalog: {
    fixture_news_display: { pricing_option_id: "fixture_cpm_usd", channel: "display", enforces: { properties: ["domain:fixture-news.example"], formats: ["display/300x250"] } },
    fixture_news_display_us: { pricing_option_id: "fixture_cpm_usd_us", channel: "display", enforces: { properties: ["domain:fixture-news.example"], formats: ["display/300x250"], geo: ["US"] } },
  },
};
type Doc = Record<string, any>;
const golden10 = () => parseOpYaml(YAML_10) as Wrapper & { proposal: Doc };
const evaluate = (mutate: (p: Doc, li: Doc, w: Doc) => void = () => {}, ctx = CTX10) => {
  const w = golden10();
  mutate(w.proposal, w.proposal.line_items[0], w);
  return op(w, ctx);
};
const LI = "/proposal/line_items/0";
const at = (r: ReturnType<typeof op>) => r.blocking_reasons.map((b) => b.pointer);

describe("v0.2: an OpenProposal 1.0 offer", () => {
  it("gives AdCP the same terms as the same draft-1 offer", () => {
    // v0.1's golden offer also states min_spend, a field 1.0 folded into commitment.bounds (checked, not carried).
    const draft = golden();
    delete draft.line_items[0]!.min_spend;
    const v1 = op(draft), v2 = evaluate();
    assert.deepEqual(v2.blocking_reasons, []);
    assert.equal(v2.profile_id, PROFILE_ID_V02);
    assert.deepEqual(v2.projection!.commercial_terms, v1.projection!.commercial_terms);
    assert.equal(v2.projection!.terms_digest, v1.projection!.terms_digest);
    assert.equal(v2.projection!.expires_at, v1.projection!.expires_at);
  });

  it("projects a proposal that is valid AdCP 3.2.12", { skip: NO_ADCP }, () => {
    assert.deepEqual(validationErrors(loadValidator(SCHEMAS), evaluate().projection), []);
  });

  it("builds the same request and revise bodies as v0.1", () => {
    const cmd = { command_id: "cmd-0001", principal: "p", provider: "fixture://seller/mcp" };
    const a = buildRequestProposals(golden10(), CTX10, cmd), b = buildRequestProposals(golden(), CTX, cmd);
    assert.deepEqual(a.request, b.request);
    assert.equal(a.report.profile_id, PROFILE_ID_V02);
    assert.ok(a.report.guarantees_preserved.some((g) => g.pointers.includes("/brief_ref")));
    const input = { source_proposal_id: "s", action: "revise" } as const;
    const ra = buildRefineProposals(golden10(), input, CTX10, cmd), rb = buildRefineProposals(golden(), input, CTX, cmd);
    assert.ok(ra.request);
    assert.deepEqual([ra.request, ra.post_conditions], [rb.request, rb.post_conditions]);
  });

  it("reports what AdCP does not carry, and points into the 1.0 document", () => {
    const src = readSource(golden10(), CTX10).wrapper;
    const r = compatibilityReport(evaluate(), { ctx: CTX10, source: { proposal: src.proposal!, line_item: src.line_items![0]! } });
    assert.equal(r.profile_version, "0.2");
    assert.deepEqual(r.guarantees_missing.find((g) => g.id === "hold.terms")?.pointers, [`${LI}/hold_terms/duration`]);
    assert.ok(r.guarantees_missing.some((g) => g.id === "billing.default"));
    for (const g of [...r.guarantees_preserved, ...r.guarantees_missing]) for (const p of g.pointers) assert.ok(!p.startsWith("/line_items"), p);
  });

  it("withholds min_rate everywhere", () => {
    const r = evaluate();
    assert.equal(r.fields.find((f) => f.pointer.endsWith("/min_rate"))?.value, "[redacted]");
    assert.ok(!JSON.stringify(r).includes("21.00"));
  });

  it("ignores and reports a key 1.0 does not define, without echoing its value", () => {
    const r = evaluate((_, li) => { li.pricing[0].seller_rate = dec("20.40"); li.x_note = "n"; });
    assert.equal(r.decision, "supported");
    assert.deepEqual(r.fields.filter((f) => f.rule === "op10.undefined").map((f) => [f.pointer, f.value]), [[`${LI}/pricing/0/seller_rate`, null], [`${LI}/x_note`, null]]);
  });

  const ACCEPTED: [string, (p: Doc, li: Doc) => void][] = [
    ["the whole of flight.allowed when no flight is picked", (_, li) => { delete li.flight.value; }],
    ["no transaction mechanism stated differently", (_, li) => { li.transaction_mechanism = { available: ["direct_io", "private_auction"], included: ["direct_io"], max_select: dec("1") }; }],
    ["a choice equal to the base set", (_, li) => { li.formats.selected = ["display/300x250"]; }],
    ["a zero commission and equal derived rates", (_, li) => { Object.assign(li.pricing[0], { agency_commission: dec("0"), net_rate: dec("24"), agreed_rate: dec("24.0") }); }],
    ["the billing defaults", (_, li) => { li.billing = { invoice_period: "month", over_delivery: "not_billable" }; }],
    ["options nobody chose", (_, li) => { li.cancellation_policy = { available: [{ id: "14d" }], included: [] }; li.audiences = { available: [{ id: "a", name: "A" }], included: [] }; }],
    ["a reserved profile key", (_, li) => { li.display = { environments: { available: ["web"] } }; }],
    ["domains in another case", (p) => { p.issued_to.buyer.domain = "Fixture-Agency.example"; }],
    ["an offer whose only clock is its price", (p) => { delete p.offer_window; }],
    ["an ended hold", (_, li) => { li.hold = { status: "released" }; }],
  ];
  for (const [name, mutate] of ACCEPTED) it(`accepts ${name}`, () => { assert.deepEqual(evaluate(mutate).blocking_reasons, []); });

  it("maps country targeting only to the product that enforces it", () => {
    const geo = (g: Doc) => evaluate((_, li) => { li.geo = g; });
    const us = [{ type: "country", values: ["US"] }], na = [{ type: "country", values: ["CA", "US"] }];
    const product = (r: ReturnType<typeof op>) => (r.projection as any)?.commercial_terms.purchases[0].product_id;
    assert.equal(product(geo({ allowed: us })), "fixture_news_display_us");
    assert.equal(product(geo({ allowed: na, value: { include: us, exclude: [] } })), "fixture_news_display_us");
    assert.equal(product(geo({ allowed: us, value: { include: [], exclude: [] } })), "fixture_news_display_us");
    assert.deepEqual(rules(geo({ allowed: na })), new Set(["19"]));
    assert.ok(at(geo({ allowed: us, value: { include: na } })).includes(`${LI}/geo/value`));
    assert.ok(at(geo({ allowed: na, value: { include: us, exclude: [{ type: "region", values: ["US-NY"] }] } })).includes(`${LI}/geo/value/exclude`));
    assert.ok(at(geo({ allowed: [{ type: "region", values: ["US-NY"] }] })).includes(`${LI}/geo/allowed`));
  });
});

describe("v0.2: a term the bridge cannot carry is refused at its own place", () => {
  const C: [string, (p: Doc, li: Doc) => void][] = [
    ["/proposal/seller/domain", (p) => { p.seller.domain = "other.example"; }],
    ["/proposal/issued_to/buyer/domain", (p) => { p.issued_to.buyer.domain = "other.example"; }],
    ["/proposal/issued_to/buyer", (p) => { delete p.issued_to.buyer; }],
    ["/proposal/issued_to/advertiser/domain", (p) => { p.issued_to.advertiser.domain = "other.example"; }],
    ["/proposal/issued_to/advertiser", (p) => { delete p.issued_to.advertiser; }],
    ["/proposal/issued_to/route", (p) => { p.issued_to.route = { nodes: [{ domain: "ssp.example", role: "reseller" }] }; }],
    ["/proposal/issued_to/curation", (p) => { p.issued_to.curation = { curator: "c.example" }; }],
    ["/proposal/assent", (p) => { p.assent = [{ role: "commitment", version: 1 }]; }],
    ["/proposal/status", (p) => { p.status = "sold_out"; }],
    ["/proposal/offer_window/end", (p) => { p.offer_window.end = CTX.evaluated_at; }],
    ["/proposal/offer_window/end", (p, li) => { delete p.offer_window; delete li.pricing[0].price_valid_until; }],
    ["/proposal/offer_window/start", (p) => { p.offer_window.start = "2026-11-01T00:00:00Z"; }],
    ["/proposal/description", (p) => { p.description = "x".repeat(2001); }],
    ["/proposal/sold_as/minimum", (p) => { p.sold_as = { mode: "whole", minimum: { spend: { amount: dec("100000"), currency: "USD" } } }; }],
    ["/proposal/sold_as/price", (p) => { p.sold_as = { price: {} }; }],
    ["/proposal/sold_as/unlocks", (p) => { p.sold_as = { unlocks: [{ id: "u" }] }; }],
    ["/proposal/line_items", (p) => { p.line_items.push(structuredClone(p.line_items[0])); }],
    [`${LI}/status`, (_, li) => { li.status = "sold_out"; }],
    [`${LI}/channel`, (_, li) => { li.channel = "video"; }],
    [`${LI}/medium`, (_, li) => { li.medium = "digital"; }],
    [`${LI}/service`, (_, li) => { li.service = { type: "brand_lift" }; }],
    [`${LI}/hold`, (_, li) => { li.hold = { status: "held" }; }],
    [`${LI}/properties/selected`, (_, li) => { li.properties.selected = []; }],
    [`${LI}/properties/included`, (_, li) => { li.properties.included = ["p2"]; }],
    [`${LI}/properties/total_count`, (_, li) => { li.properties.total_count = dec("2"); }],
    [`${LI}/properties/available/0/child_audience`, (_, li) => { li.properties.available[0].child_audience = "directed"; }],
    [`${LI}/properties/available/0/ids`, (_, li) => { li.properties.available[0].ids.push({ type: "app", value: "com.x" }); }],
    [`${LI}/properties/available/0/units`, (_, li) => { li.properties.available[0].units = dec("2"); }],
    [`${LI}/properties/available/0/ad_policy`, (_, li) => { li.properties.available[0].ad_policy = { prohibited_advertisers: ["x.example"] }; }],
    [`${LI}/content_scope`, (_, li) => { li.content_scope = { sections: ["markets"] }; }],
    [`${LI}/availability/unit`, (_, li) => { li.availability.unit = "spots"; }],
    [`${LI}/availability/format`, (_, li) => { li.availability.format = "display/728x90"; }],
    [`${LI}/availability/quantity`, (_, li) => { li.availability.quantity = dec("3333333"); }],
    [`${LI}/availability/weeks`, (_, li) => { li.availability.weeks = [{ week_of: "2026-11-02" }]; }],
    [`${LI}/audiences`, (_, li) => { li.audiences = { available: [{ id: "a", name: "A" }], included: ["a"] }; }],
    [`${LI}/audiences/groups`, (_, li) => { li.audiences = { available: [], included: [], groups: [{ options: ["a"], combine: "any" }] }; }],
    [`${LI}/audiences/excluded`, (_, li) => { li.audiences = { available: [], included: [], excluded: ["a"] }; }],
    [`${LI}/daypart`, (_, li) => { li.daypart = { allowed: [{ named: "prime" }] }; }],
    [`${LI}/formats/selected`, (_, li) => { li.formats.selected = ["display/728x90"]; }],
    [`${LI}/formats`, (_, li) => { delete li.formats.included; }],
    [`${LI}/specs/0/registry_version`, (_, li) => { li.specs[0].registry_version = "2027.1"; }],
    [`${LI}/specs/0/tighten`, (_, li) => { li.specs[0].tighten = { max_file_kb: dec("150") }; }],
    [`${LI}/creative_delivery`, (_, li) => { li.creative_delivery = { method: "tag" }; }],
    [`${LI}/assets`, (_, li) => { li.assets = [{ asset_id: "a" }]; }],
    [`${LI}/pricing`, (_, li) => { li.pricing.push({ ...li.pricing[0], pricing_id: "b" }); }],
    [`${LI}/pricing/0/cost_method`, (_, li) => { li.pricing[0].cost_method = "vCPM"; }],
    [`${LI}/pricing/0/gross_rate`, (_, li) => { li.pricing[0].agreed_rate = dec("22.00"); }],
    [`${LI}/pricing/0/agency_commission`, (_, li) => { li.pricing[0].agency_commission = dec("0.15"); }],
    [`${LI}/pricing/0/net_rate`, (_, li) => { li.pricing[0].net_rate = dec("20.40"); }],
    [`${LI}/pricing/0/cost_parameters`, (_, li) => { li.pricing[0].cost_parameters = { a: 1 }; }],
    [`${LI}/pricing/0/price_valid_until`, (_, li) => { li.pricing[0].price_valid_until = "2026-10-02T00:00:00Z"; }],
    [`${LI}/commitment/pricing_id`, (_, li) => { li.commitment.pricing_id = "other"; }],
    [`${LI}/commitment/basis`, (_, li) => { li.commitment.basis = "impressions"; }],
    [`${LI}/commitment/currency`, (_, li) => { li.commitment.currency = "EUR"; }],
    [`${LI}/commitment/weeks`, (_, li) => { li.commitment.weeks = [{ week_of: "2026-11-02" }]; }],
    [`${LI}/commitment/seats`, (_, li) => { li.commitment.seats = [{ platform: "d.example", seat_id: "1" }]; }],
    [`${LI}/commitment/derived/spend`, (_, li) => { li.commitment.derived = { spend: dec("79999") }; }],
    [`${LI}/commitment/amount`, (_, li) => { li.commitment.bounds[0].min = dec("80000.01"); }],
    [`${LI}/commitment/amount`, (_, li) => { li.commitment.bounds[0].max = dec("79999.99"); }],
    [`${LI}/commitment/amount`, (_, li) => { li.commitment.bounds[0].step = dec("7000"); }],
    [`${LI}/commitment/bounds/0`, (_, li) => { li.commitment.bounds[0].unit = "impressions"; }],
    [`${LI}/commitment/bounds/0`, (_, li) => { li.commitment.bounds[0].per = "week"; }],
    [`${LI}/commitment`, (_, li) => { li.commitment = { bounds: li.commitment.bounds }; }],
    [`${LI}/flight`, (_, li) => { delete li.flight; }],
    [`${LI}/flight/default`, (_, li) => { li.flight.default = li.flight.value; }],
    [`${LI}/flight/value/start`, (_, li) => { li.flight.value.start = "2026-10-31T00:00:00-04:00"; }],
    [`${LI}/flight/value/end`, (_, li) => { li.flight.value.end = "2027-01-01T00:00:01-05:00"; }],
    [`${LI}/flight`, (_, li) => { li.flight.value.end = "2026-12-21"; }],
    [`${LI}/hold_terms/renewal_right`, (_, li) => { li.hold_terms.renewal_right = true; }],
    [`${LI}/guarantee/delivery_type`, (_, li) => { li.guarantee.delivery_type = "guaranteed"; }],
    [`${LI}/guarantee/metrics`, (_, li) => { li.guarantee.metrics = [{ metric: "viewable_rate" }]; }],
    [`${LI}/guarantee/evaluation_period`, (_, li) => { li.guarantee.evaluation_period = "invoice_period"; }],
    [`${LI}/guarantee/makegood`, (_, li) => { li.guarantee.makegood = { window: "P30D", type: "same_unit" }; }],
    [`${LI}/measurement/invoiced_on`, (_, li) => { delete li.measurement; }],
    [`${LI}/measurement/invoiced_on`, (_, li) => { li.measurement.invoiced_on = "ias"; }],
    [`${LI}/measurement/available/0/measured_by`, (_, li) => { li.measurement.available[0].measured_by = "ias.com"; }],
    ...["qualifier", "final_after", "discrepancy_threshold"].map((k): [string, (p: Doc, li: Doc) => void] => [`${LI}/measurement/available/0/${k}`, (_, li) => { li.measurement.available[0][k] = "x"; }]),
    ...["cancellation_policy", "exclusivity", "reporting"].map((k): [string, (p: Doc, li: Doc) => void] => [`${LI}/${k}`, (_, li) => { li[k] = { available: [{ id: "a" }], included: ["a"] }; }]),
    [`${LI}/preemption`, (_, li) => { li.preemption = { reasons: ["higher_rate"] }; }],
    [`${LI}/transaction_mechanism`, (_, li) => { li.transaction_mechanism = { available: ["programmatic_guaranteed"], included: ["programmatic_guaranteed"] }; }],
    [`${LI}/billing/invoicing_party`, (_, li) => { li.billing = { invoicing_party: { domain: "x.example" } }; }],
    [`${LI}/billing/invoice_period`, (_, li) => { li.billing = { invoice_period: "broadcast_month" }; }],
    [`${LI}/billing/over_delivery`, (_, li) => { li.billing = { over_delivery: "billable" }; }],
    ...["placement", "device", "frequency_cap", "buyer_supplied", "serving_mode", "break_position"].map((k): [string, (p: Doc, li: Doc) => void] => [`${LI}/display/${k}`, (_, li) => { li.display = { [k]: { x: 1 } }; }]),
    ...["app", "video", "ctv", "audio", "native", "ooh", "linear_tv", "print"].map((k): [string, (p: Doc, li: Doc) => void] => [`${LI}/${k}`, (_, li) => { li[k] = { x: 1 }; }]),
  ];
  for (const [i, [pointer, mutate]] of C.entries()) {
    it(`${pointer} (${i})`, () => {
      const r = evaluate(mutate);
      assert.equal(r.decision, "unsupported");
      assert.equal(r.projection, null);
      assert.ok(at(r).includes(pointer), JSON.stringify(r.blocking_reasons));
    });
  }

  it("has a case for every refused key in the table", () => {
    const tested = new Set(C.map(([p]) => p.replace(/^\/proposal\//, "").replace(/\/(\d+)(?=\/|$)/g, "[]").replaceAll("/", ".")));
    assert.deepEqual(Object.entries(OP10_FIELDS).filter(([k, [use]]) => use === "refused" && !tested.has(k)).map(([k]) => k), []);
  });

  it("a product the connector knows to be guaranteed", () => {
    const ctx = structuredClone(CTX10);
    ctx.product_catalog.fixture_news_display!.delivery_type = "guaranteed";
    assert.deepEqual(at(evaluate(() => {}, ctx)), [`${LI}/guarantee`]);
  });

  it("a caller or seller whose domain is not verified", () => {
    assert.deepEqual(at(evaluate(() => {}, { ...CTX10, buyer: CTX.buyer })), ["/proposal/issued_to/buyer/domain"]);
    assert.deepEqual(at(evaluate(() => {}, { ...CTX10, identity_map: CTX.identity_map })), ["/proposal/seller/domain"]);
  });

  it("a document that is not 1.0-shaped, with only schema reasons", () => {
    assert.deepEqual(rules(evaluate((p) => { delete p.issued_to; p.line_items[0].pricing[0].gross_rate = "24"; })), new Set(["D-04"]));
    assert.deepEqual(rules(evaluate((_p, _l, w) => { w.line_items = []; })), new Set(["D-04"]));
  });
});

describe("v0.1 refuses 1.0 with one clear reason (step 0)", () => {
  it("for a whole 1.0 document, wrapped or bare", () => {
    const doc = golden10().proposal;
    for (const w of [{ ...golden10(), profile: PROFILE_ID }, { profile: PROFILE_ID, proposal: doc, line_items: doc.line_items }, doc]) {
      const r = op(w as Wrapper, CTX10);
      assert.equal(r.decision, "unsupported");
      assert.deepEqual([...rules(r)], ["op10.version"]);
      assert.match(r.blocking_reasons[0]!.reason, /OpenProposal 1\.0.*fixed-cpm-v0\.2/);
    }
  });

  const PLACES: Record<keyof typeof OP10_MARKERS, (g: ReturnType<typeof golden>) => Doc> = {
    proposal: (g) => g.proposal, line_item: (g) => g.line_items[0]!, pricing: (g) => g.line_items[0]!.pricing[0], commitment: (g) => g.line_items[0]!.commitment, selectable: (g) => g.line_items[0]!.formats,
  };
  for (const [place, keys] of Object.entries(OP10_MARKERS) as [keyof typeof OP10_MARKERS, readonly string[]][]) {
    it(`for a draft-1 offer carrying any 1.0 ${place} key, which v0.1 used to keep and ignore`, () => {
      for (const k of keys) {
        const g = golden();
        PLACES[place](g)[k] = ["display/728x90"];
        assert.deepEqual([...rules(op(g))], ["op10.version"], k);
      }
    });
  }

  it("never for a key draft 1 defines", () => {
    const draft = new Set(manifest.rows.flatMap((r) => [...(r as unknown as { names: string[] }).names, ...r.leaves.map((l) => l.name)]).map((n) => String(n).split(".").pop()!.replace("[]", "")));
    assert.ok(draft.has("seller_rate"));
    assert.deepEqual(Object.values(OP10_MARKERS).flat().filter((k) => draft.has(k)), []);
  });
});

describe("v0.2 against the pinned 1.0 specification", { skip: NO_OP10 }, () => {
  const L = "line_items[]";
  /** Section -> the object each of its key tables describes, in order. */
  const SECTIONS: Record<string, string[]> = {
    "4.1": [""], "4.1.4": ["issued_to", "issued_to.route.nodes", "issued_to.curation"], "4.1.5": ["assent"], "4.1.7": ["sold_as", "sold_as.unlocks"], "4.1.8": ["negotiation_history"],
    "4.2": [""], "4.2.1": ["case_studies"], "5.1": [L], "5.1.2": [`${L}.service`], "5.1.3": [`${L}.hold`], "5.2": [L],
    "5.2.1": [`${L}.properties.available[]`, `${L}.properties.available[].ids`, `${L}.properties.available[].ad_policy`], "5.2.2": [`${L}.content_scope`], "5.2.3": [`${L}.availability`],
    "5.3": [L], "5.3.1": [`${L}.audiences.available`, `${L}.audiences`], "5.3.2": [`${L}.geo`], "5.3.3": [`${L}.daypart`], "5.4": [L], "5.4.2": [`${L}.specs[]`], "5.4.3": [`${L}.creative_delivery`], "5.4.4": [`${L}.assets`],
    "5.5": [L], "5.5.1": [`${L}.pricing[]`], "5.5.2": [`${L}.commitment`], "5.5.3": [`${L}.flight`], "5.5.4": [`${L}.hold_terms`], "5.5.5": [`${L}.guarantee`], "5.5.6": [`${L}.measurement.available[]`],
    "5.5.7": [`${L}.cancellation_policy`], "5.5.8": [`${L}.exclusivity`], "5.5.9": [`${L}.preemption`], "5.6": [L], "5.6.2": [`${L}.reporting`], "5.6.3": [`${L}.external_references`], "5.6.4": [`${L}.billing`],
    "5.7.1": [`${L}.display`, `${L}.display`, `${L}.display`], "5.7.2": [L], "5.7.9": [L],
  };
  /** Sections whose keys belong to other channels, and sections that define shared shapes checked separately. */
  const ELSEWHERE = ["3.1", "3.2", "5.7.3", "5.7.4", "5.7.5", "5.7.6", "5.7.7", "5.7.8"];
  const known = (path: string) => {
    if (OP10_OBJECTS.has(path) || OP10_LISTS.has(path)) return true;
    const parts = path.split(".");
    return parts.some((_, i) => { const p = parts.slice(0, i + 1).join("."); return Object.hasOwn(OP10_FIELDS, p) || Object.hasOwn(OP10_FIELDS, p.replace(/\[\]$/, "")) && i < parts.length - 1 && !OP10_LISTS.has(p.replace(/\[\]$/, "")); });
  };

  it("lists every key the specification defines for a display offer", () => {
    const spec = readFileSync(join(OP_10, "spec", "openproposal-3.0.md"), "utf8");
    const body = spec.slice(spec.indexOf("\n## 3."), spec.indexOf("\n## 6."));
    const missing: string[] = [], unplaced = new Set<string>();
    let section = "", table = -1, inKeys = false, seen = 0;
    for (const line of body.split(/\r?\n/)) {
      const h = /^#{2,4} ([\d.]+?)\.? /.exec(line);
      if (h) { section = h[1]!; table = -1; inKeys = false; continue; }
      if (!line.startsWith("|")) { inKeys = false; continue; }
      const first = line.split("|")[1]!.trim();
      if (first === "Key" || first === "Field") { inKeys = true; table += 1; continue; }
      if (!inKeys || first.startsWith(":") || first.startsWith("-")) continue;
      if (ELSEWHERE.includes(section)) continue;
      const base = SECTIONS[section]?.[table];
      if (base === undefined) { unplaced.add(`${section}#${table}`); continue; }
      for (const m of first.matchAll(/`([^`]+)`/g)) {
        seen += 1;
        const key = m[1]!.replaceAll("[]", "");
        const path = section === "5.5.6" && key === "invoiced_on" ? `${L}.measurement.invoiced_on` : base ? `${base}.${key}` : key;
        if (!known(path)) missing.push(path);
      }
    }
    assert.deepEqual([...unplaced], []);
    assert.deepEqual(missing, []);
    assert.ok(seen > 150, `only ${seen} keys read: the parser no longer matches the document`);
  });

  it("lists the shared selectable and settable keys (3.1, 3.2)", () => {
    for (const f of ["properties", "audiences", "formats", "measurement", "cancellation_policy", "exclusivity", "transaction_mechanism", "reporting"]) {
      for (const k of ["available", "available_from", "included", "pricing", "max_select", "selected"]) assert.ok(known(`${L}.${f}.${k}`), `${f}.${k}`);
    }
    for (const f of ["geo", "daypart", "flight"]) for (const k of ["allowed", "default", "value"]) assert.ok(known(`${L}.${f}.${k}`), `${f}.${k}`);
  });

  it("refuses the published display example for the terms it cannot carry", () => {
    const read = (f: string) => parseOpYaml(readFileSync(join(OP_10, "examples", f), "utf8")) as Doc;
    const r = op({ profile: PROFILE_ID_V02, brief_ref: "bridge:brief/fixture-0001", proposal: { ...read("proposal.yaml"), line_items: [read("line-item-display.yaml")] } }, CTX10);
    assert.equal(r.decision, "unsupported");
    for (const p of ["/proposal/sold_as/minimum", `${LI}/guarantee/delivery_type`, `${LI}/content_scope`, `${LI}/creative_delivery`, `${LI}/transaction_mechanism`, `${LI}/pricing/0/agency_commission`, `${LI}/properties/selected`, `${LI}/cancellation_policy`]) assert.ok(at(r).includes(p), p);
    assert.deepEqual(r.fields.filter((f) => f.rule === "op10.undefined").map((f) => f.pointer), []);
  });
});
