// AdCP 3.2 CanonicalProposal -> OpenProposal 1.0 document (profile v0.2, D-73). The v0.1 reverse evaluation decides what
// the AdCP side may contain; this file only writes 1.0. A 1.0 field AdCP has no source for comes from `ctx.op10`: the 1.0
// artifact the negotiation started from, or the connector's verified configuration. Without a source the view is
// inspection-only. Nothing is invented. Pure.
import { PROFILE_ID_V02, type BridgeContext, type Op10Facts, type Wrapper } from "@nfa-op-adcp/profile";
import { evaluateAdcp, getPointer } from "./adcp-to-op.ts";
import { recordDigest } from "./op10-digest.ts";
import { isDec, plain, wireExact, wireNumber } from "./primitives.ts";
import { asArray, asRecord, type AdcpToOpReport, type BlockingReason, type Evidence } from "./report.ts";

/** Every field a 1.0 view must carry before it can be called complete. */
const LI = "/proposal/line_items/0";
export const REQUIRED_OP10 = [
  ...["proposal_id", "version", "seller/domain", "seller/legal_name", "issued_to/buyer/domain", "issued_to/buyer/legal_name", "issued_to/advertiser/domain", "issued_to/advertiser/legal_name", "status", "description"].map((k) => `/proposal/${k}`),
  ...["line_item_id", "name", "status", "channel", "properties/available", "formats/included", "pricing/0/pricing_id", "pricing/0/cost_method", "pricing/0/gross_rate", "pricing/0/currency",
    "commitment/basis", "commitment/amount", "commitment/currency", "flight/allowed/start", "flight/allowed/end", "guarantee/delivery_type", "measurement/invoiced_on"].map((k) => `${LI}/${k}`),
  "/brief_ref",
];

/** Exact decimals as JSON numbers; undefined when one cannot be. */
function toJson(v: unknown): unknown {
  if (isDec(v)) { if (!wireExact(v)) throw new RangeError("inexact"); return wireNumber(v); }
  if (Array.isArray(v)) return v.map(toJson);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
  return v;
}
const sameDomain = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** What a v0.2 source artifact states that an AdCP proposal cannot. */
export function op10Facts(wrapper: Wrapper): Op10Facts | undefined {
  if (wrapper.profile !== PROFILE_ID_V02) return undefined;
  const p = wrapper.proposal ?? {}, li = asRecord(asArray(p.line_items)[0]) ?? {};
  const properties = asArray(asRecord(li.properties)?.available).map((x) => asRecord(x) ?? {});
  try {
    return toJson({
      seller: p.seller, issued_to: p.issued_to, ...(p.name === undefined ? {} : { name: p.name }), line_item_name: li.name, properties, measurement: li.measurement,
      ...(asRecord(li.guarantee)?.delivery_type === undefined ? {} : { delivery_type: asRecord(li.guarantee)!.delivery_type }),
    }) as Op10Facts;
  } catch {
    return undefined; // a number JSON cannot carry exactly: the view then lacks its source and stays inspection-only
  }
}

export function evaluateAdcpV02(name: string, adcp: Record<string, unknown>, ctx: BridgeContext, evidence: Evidence, sellerEndpoint?: string): AdcpToOpReport {
  const base = evaluateAdcp(name, adcp, ctx, evidence, sellerEndpoint);
  const old = base.op_view as { proposal: Record<string, any>; line_items: Record<string, any>[]; ext: Record<string, any> };
  const was = old.line_items[0]!, facts: Partial<Op10Facts> = ctx.op10 ?? {};
  const blockers: BlockingReason[] = base.blocking_reasons.filter((b) => b.rule !== "completeness");
  const block = (rule: string, pointer: string, reason: string) => { blockers.push({ rule, pointer, reason }); };
  const terms = asRecord(adcp.commercial_terms) ?? {}, purchase = asRecord(asArray(terms.purchases)[0]) ?? {}, pricing = asRecord(purchase.pricing) ?? {};
  const product = ctx.product_catalog?.[String(purchase.product_id)], rec = ctx.bridge_records?.[String(adcp.proposal_id)];
  const status = String(adcp.proposal_status);

  // Parties. AdCP states the brand; the rest must come from a verified source that agrees with it.
  const brand = asRecord(terms.brand) ?? {}, advertiser = facts.issued_to?.advertiser;
  if (advertiser && !sameDomain(advertiser.domain, brand.domain)) block("op10.party", "/commercial_terms/brand/domain", "The brand is not the advertiser the proposal was issued for.");
  const configured = Object.values(ctx.identity_map ?? {}).find((s) => sellerEndpoint && s.adcp_endpoint === sellerEndpoint)?.domain;
  const seller = facts.seller ?? undefined;
  if (seller && !sameDomain(seller.domain, configured)) block("op10.party", "/proposal/seller/domain", "The seller's domain is not the one verified for this endpoint.");
  for (const k of ["brand_id", "countries"]) if (k in brand) block("op10.term", `/commercial_terms/brand/${k}`, "1.0 names an advertiser by domain only, so this part of the brand would be lost.");

  // Price. A list price with adjustments is not 1.0's gross rate with option deltas.
  if ("price_breakdown" in pricing) block("op10.term", "/commercial_terms/purchases/0/pricing/price_breakdown", "1.0 explains a rate by option deltas and commission, and these adjustments are neither.");
  const price = { pricing_id: pricing.pricing_option_id ?? purchase.pricing_option_id, cost_method: was.pricing[0].cost_method, gross_rate: pricing.fixed_price, currency: pricing.currency, agreed_rate: pricing.fixed_price };

  // Inventory. The product says which domains it enforces; the entry for each comes from the verified source.
  const wanted = product?.enforces.properties ?? [];
  const entries = (facts.properties ?? []).filter((p) => p.ids.length > 0 && p.ids.every((id) => wanted.includes(`${id.type}:${id.value.toLowerCase()}`)));
  const covered = new Set(entries.flatMap((p) => p.ids.map((id) => `${id.type}:${id.value.toLowerCase()}`)));
  const complete = wanted.length > 0 && wanted.every((w) => covered.has(w));
  const unsupported = Object.keys(product?.enforces ?? {}).filter((k) => !["properties", "formats", "geo"].includes(k));
  for (const k of unsupported) block("op10.term", `product:${String(purchase.product_id)}/${k}`, "The product enforces a term v0.2 does not write.");

  // The promise. A guaranteed AdCP product owes more than a v0.2 document can say; an undeclared one says nothing.
  const delivery = product?.delivery_type ?? facts.delivery_type;
  if (delivery === "guaranteed") block("op10.term", `product:${String(purchase.product_id)}`, "The product is guaranteed, and v0.2 cannot state what is owed.");
  const own = ["budget", "impressions"].filter((k) => k in purchase);
  for (const k of own) block("op10.term", `/commercial_terms/purchases/0/${k}`, "v0.2 does not write the seller's own quantity terms.");

  // A revision keeps its proposal_id in 1.0 and gets a new one in AdCP, so only a first draft names itself.
  const id = rec?.op_proposal_id ?? (adcp.parent_proposal_id ? undefined : adcp.proposal_id);
  if (id === undefined) block("completeness", "/proposal/proposal_id", "A revision's 1.0 id is its first version's, and the chain is not recorded.");
  const window = { start: was.commitment.flight_start, end: was.commitment.flight_end };
  const line: Record<string, unknown> = {
    line_item_id: /^[A-Za-z0-9._~-]{1,64}$/.test(String(was.line_item_id)) ? was.line_item_id : "purchase-0",
    name: facts.line_item_name ?? adcp.name, status: was.status, channel: was.channel,
    ...(complete ? { properties: { available: entries, included: entries.map((p) => p.id) } } : {}),
    ...(was.formats ? { formats: { available: was.formats, included: was.formats } } : {}),
    ...(product?.enforces.geo ? { geo: { allowed: [{ type: "country", values: [...product.enforces.geo].sort() }] } } : {}),
    pricing: [price],
    commitment: {
      ...("min_spend_per_package" in pricing ? { bounds: [{ unit: "spend", min: pricing.min_spend_per_package }] } : {}),
      pricing_id: price.pricing_id, basis: "spend", amount: was.commitment.amount, currency: was.commitment.currency,
    },
    flight: { allowed: window, value: window }, // the snapshot offers exactly this flight
    ...(delivery === undefined ? {} : { guarantee: { delivery_type: delivery } }),
    ...(facts.measurement ? { measurement: facts.measurement } : {}),
    external_references: [{ system: "adcp", namespace: sellerEndpoint ?? "unknown-seller-endpoint", id: adcp.proposal_id, reference_type: "proposal" }],
  };
  const doc = clean({
    proposal_id: id, name: facts.name, version: old.proposal.version, seller, issued_to: facts.issued_to, status: old.proposal.status,
    // A draft's clock is the offer's. A committed proposal's clock is the hold's, below, and an accepted one has none.
    ...(status === "draft" && adcp.expires_at ? { offer_window: { end: adcp.expires_at } } : {}),
    description: old.proposal.description, line_items: [clean(line)],
  });
  const view: Record<string, unknown> = { profile: PROFILE_ID_V02, ...(rec?.brief_ref ? { brief_ref: rec.brief_ref } : {}), proposal: doc };
  if (typeof line.name === "string" && line.name.length > 120) block("op10.term", `${LI}/name`, "Longer than 1.0's 120 characters; the bridge does not shorten it.");

  const missing = REQUIRED_OP10.filter((p) => { const v = getPointer(view, p); return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length); });
  for (const p of missing) if (p !== "/proposal/proposal_id") block("completeness", p, "Required 1.0 field has no authoritative source; the view is inspection-only.");

  // Agreement (4.1.5) and holds (5.1.3): both bind to the digest of this document.
  const item = (doc.line_items as Record<string, unknown>[])[0]!, ids = [String(item.line_item_id)];
  let digest: string | undefined;
  if (!missing.length) digest = recordDigest(doc, ids);
  if (digest && status === "committed" && was.hold_status?.state === "held") {
    item.hold = { status: "held", version: doc.version, record_digest: digest, valid_until: adcp.expires_at };
  }
  if (status === "accepted" && old.proposal.status === "agreed") {
    const c = ctx.op10_commitments?.[String(adcp.proposal_id)];
    if (!c) block("D-07", "/proposal/assent", "1.0 reads agreement only from assent[], and no buyer commitment with a record_digest is recorded.");
    else if (c.record_digest !== digest || c.version !== doc.version || !adcp.accepted_at) block("D-07", "/proposal/assent", "The accepted terms are not the ones the buyer's record_digest names.");
    else {
      doc.assent = [
        { role: "commitment", version: c.version, line_item_ids: ids, record_digest: digest, at: c.at },
        { role: "acceptance", version: c.version, line_item_ids: ids, record_digest: digest, at: adcp.accepted_at },
      ];
      item.hold = { status: "converted", version: c.version, record_digest: digest };
    }
    if (!doc.assent) { delete doc.status; delete item.status; } // never `agreed` without the record that decides it
  }
  const op_view = plain({ ...view, ext: { nfa_op_adcp: { ...old.ext.nfa_op_adcp, ...(digest ? { record_digest: digest } : {}) } } }) as Record<string, unknown>;
  const fields = base.fields.map((f) => (f.pointer === "/commercial_terms/brand/domain" ? { ...f, classification: "exact", verdict: "mapped" as const, reason: "issued_to.advertiser.domain" } : f));
  return { ...base, profile_id: PROFILE_ID_V02, decision: blockers.length ? "inspection_only" : "supported", missing_required: missing, blocking_reasons: blockers, fields, op_view };
}

const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Record<string, unknown>;
