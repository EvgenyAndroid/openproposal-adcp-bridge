// AdCP 3.2 CanonicalProposal -> OpenProposal-shaped view (bridge profile). Pure: no I/O, no dispatch.
import type { BridgeContext } from "@nfa-op-adcp/profile";
import { COMPOSITION } from "./op-to-adcp.ts";
import { isInstant, jcs, ms, plain, termsDigest } from "./primitives.ts";
import { asArray, asRecord, type AdcpToOpReport, type BlockingReason, type Evidence, type FieldRecord, type Verdict } from "./report.ts";

const PROJECTED: [string, string, string][] = [
  ["/proposal_id", "1", "derived_by_profile"], ["/parent_proposal_id", "2", "derived_by_profile"],
  ["/proposal_status", "6", "derived_by_profile"], ["/description", "11", "exact"], ["/name", "11", "derived_by_profile"],
  ["/expires_at", "8.b / 43 / 49.e", "derived_by_profile"], ["/proposal_kind", "5", "derived_by_profile"],
  ["/terms_digest", "N-01", "extension"], ["/commercial_terms/brand", "D-06", "unsupported"],
  ["/commercial_terms/start_time", "48.d", "extension"], ["/commercial_terms/end_time", "48.e", "extension"],
  ["/commercial_terms/total_budget/amount", "48.b", "exact"], ["/commercial_terms/total_budget/currency", "48.c", "exact"],
  ["/commercial_terms/purchases/0/product_id", "19", "derived_by_profile"],
  ["/commercial_terms/purchases/0/pricing_option_id", "38.b", "extension"],
  ["/commercial_terms/purchases/0/pricing/pricing_option_id", "38.b", "extension"],
  ["/commercial_terms/purchases/0/pricing/pricing_model", "39", "derived_by_profile"],
  ["/commercial_terms/purchases/0/pricing/currency", "44", "exact"],
  ["/commercial_terms/purchases/0/pricing/fixed_price", "41", "exact"],
  ["/commercial_terms/purchases/0/pricing/price_breakdown/list_price", "40", "derived_by_profile"],
  ["/commercial_terms/purchases/0/pricing/min_spend_per_package", "50", "derived_by_profile"],
  ["/commercial_terms/purchases/0/start_time", "48.d", "exact"], ["/commercial_terms/purchases/0/end_time", "48.e", "exact"],
  ["/commercial_terms/purchases/0/format_option_refs", "26", "derived_by_profile"],
  ["/commercial_terms/purchases/0/ext/nfa_op_adcp/line_item_id", "16", "extension"],
  ["/total_budget_guidance", "47.a", "extension"], ["/media_buy_id", "D-07", "extension"], ["/accepted_at", "D-07", "extension"],
];
/** Binding AdCP terms with no v0.1 OpenProposal mapping: present -> the view is inspection-only. */
export const ADCP_BLOCKING = [
  "/commercial_terms/frequency_cap", "/commercial_terms/bidding", "/commercial_terms/pacing", "/commercial_terms/budget_allocation",
  "/commercial_terms/daily_budget_cap", "/commercial_terms/cancellation_terms", "/commercial_terms/change_terms",
  "/commercial_terms/reporting_commitments", "/insertion_order", "/commercial_terms/purchases/0/targeting_overlay",
  "/commercial_terms/purchases/0/performance_standards", "/commercial_terms/purchases/0/measurement_terms",
  "/commercial_terms/purchases/0/budget", "/commercial_terms/purchases/0/optimization_goals",
  // definition_pins: 3.3.0-beta.0 and beta.1 only, absent from v3.3.0 and planned for 4.0 (D-64, D-65, D-71). Still blocked,
  // because the bridge cannot verify a pin.
  "/commercial_terms/definition_pins", "/hold_policy",
];
/**
 * R2-07: the spend-only, single-currency profile is an allowlist. Anything else under commercial_terms is a binding
 * term the view cannot carry, so it blocks (`adcp-only`) instead of riding along as opaque preservation.
 * Non-binding references (purchase order, estimate numbers, feed versions, industry) are kept.
 */
const TERMS_KEYS = new Set(["brand", "purchases", "start_time", "end_time", "total_budget", "purchase_order_ref", "agency_estimate_number", "source_feed_version", "source_pricing_version", "advertiser_industry"]);
const PURCHASE_KEYS = new Set(["product_id", "pricing_option_id", "pricing", "format_option_refs", "start_time", "end_time", "ext", "context", "agency_estimate_number"]);
const PRICING_KEYS = new Set(["pricing_option_id", "pricing_model", "currency", "fixed_price", "min_spend_per_package", "price_breakdown"]);
export function outsideProfile(pointer: string): boolean {
  const s = pointer.split("/");
  if (s[1] !== "commercial_terms" || s.length < 3) return false;
  if (!TERMS_KEYS.has(s[2]!)) return true;
  if (s[2] !== "purchases" || s.length < 5) return false;
  if (!PURCHASE_KEYS.has(s[4]!)) return true;
  return s[4] === "pricing" && s.length >= 6 && !PRICING_KEYS.has(s[5]!);
}

/** D-52: the purchase terms a `budget_and_impressions` connector accepts in addition to the spend-only profile. */
export const BUDGET_AND_IMPRESSIONS = ["/commercial_terms/purchases/0/budget", "/commercial_terms/purchases/0/impressions"];
export const sellerTermsAllow = (ctx: Pick<BridgeContext, "seller_terms"> | undefined): string[] => (ctx?.seller_terms === "budget_and_impressions" ? BUDGET_AND_IMPRESSIONS : []);
/** D-61: the format fallback is its own permission, never implied by `seller_terms`. */
export const formatsByProduct = (ctx: Pick<BridgeContext, "purchase_formats"> | undefined): boolean => ctx?.purchase_formats === "by_product";

/** Exact decimal string -> integer cents (no binary-float arithmetic); undefined unless at most two decimals. */
function cents(n: unknown): bigint | undefined {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(n));
  return m ? BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0")) : undefined;
}

/**
 * D-52 invariants of the opted-in shape: purchase budget equals the total budget, and impressions are exactly
 * floor(budget x 1000 / CPM), the seller's rounding. Anything else is a different contract and blocks.
 */
export function budgetImpressionsIssues(terms: Record<string, unknown>): { rule: string; pointer: string; reason: string }[] {
  const out: { rule: string; pointer: string; reason: string }[] = [];
  const p = asRecord(asArray(terms.purchases)[0]) ?? {};
  const total = asRecord(terms.total_budget) ?? {};
  const budget = cents(p.budget), amount = cents(total.amount), cpm = cents(asRecord(p.pricing)?.fixed_price);
  if (budget === undefined || budget !== amount) out.push({ rule: "D-52", pointer: "/commercial_terms/purchases/0/budget", reason: `Purchase budget ${String(p.budget)} must equal the total budget ${String(total.amount)} exactly.` });
  if (budget !== undefined && cpm !== undefined && cpm > 0n) {
    const expected = (budget * 1000n) / cpm;
    if (typeof p.impressions !== "number" || BigInt(Math.trunc(p.impressions)) !== expected || !Number.isInteger(p.impressions)) {
      out.push({ rule: "D-52", pointer: "/commercial_terms/purchases/0/impressions", reason: `Impressions ${String(p.impressions)} are not floor(budget x 1000 / CPM) = ${expected}.` });
    }
  } else if ("impressions" in p) {
    out.push({ rule: "D-52", pointer: "/commercial_terms/purchases/0/impressions", reason: "Impressions cannot be checked without an exact budget and CPM." });
  }
  return out;
}

/** Spend-only, single-currency, one fixed-CPM purchase: the money invariants of the profile (R2-07). */
export function profileInvariants(terms: Record<string, unknown>): { rule: string; pointer: string; reason: string }[] {
  const out: { rule: string; pointer: string; reason: string }[] = [];
  const purchases = asArray(terms.purchases);
  if (purchases.length !== 1) out.push({ rule: "S4", pointer: "/commercial_terms/purchases", reason: `Exactly one purchase is executable; got ${purchases.length}.` });
  const pricing = asRecord(asRecord(purchases[0])?.pricing) ?? {};
  // R8-03: commercial-terms.json pricing_integrity; the purchase and its pricing name the same option.
  if ("pricing_option_id" in pricing && pricing.pricing_option_id !== asRecord(purchases[0])?.pricing_option_id) out.push({ rule: "pricing_integrity", pointer: "/commercial_terms/purchases/0/pricing/pricing_option_id", reason: "The purchase's pricing_option_id differs from its pricing's pricing_option_id." });
  if (pricing.pricing_model !== "cpm" || !("fixed_price" in pricing)) out.push({ rule: "39", pointer: "/commercial_terms/purchases/0/pricing", reason: "Only fixed-price CPM is executable." });
  else if (typeof pricing.fixed_price !== "number" || !(pricing.fixed_price > 0)) out.push({ rule: "41", pointer: "/commercial_terms/purchases/0/pricing/fixed_price", reason: "The fixed CPM must be a positive number." });
  const tb = asRecord(terms.total_budget);
  if (!tb || typeof tb.amount !== "number" || !(tb.amount > 0)) out.push({ rule: "48.b", pointer: "/commercial_terms/total_budget", reason: "A positive total_budget is required by the spend-only profile." });
  else if (tb.currency !== pricing.currency) out.push({ rule: "44", pointer: "/commercial_terms/total_budget/currency", reason: `Budget currency ${String(tb.currency)} differs from pricing currency ${String(pricing.currency)}; there is no FX.` });
  return out;
}

/**
 * Everything about a seller snapshot that the profile cannot carry or that makes it untrustworthy: a digest that does
 * not hash its own terms, binding terms outside the allowlist, and the money invariants. Used at every commitment
 * boundary (R2-01, R2-02) as well as by the reverse view.
 */
export function termsProfileIssues(p: Record<string, unknown>, allow: string[] = []): { rule: string; pointer: string; reason: string }[] {
  const out: { rule: string; pointer: string; reason: string }[] = [];
  if (termsDigest(p.commercial_terms) !== p.terms_digest) out.push({ rule: "N-01", pointer: "/terms_digest", reason: "The stated terms_digest is not the digest of the terms." });
  for (const [pointer] of leaves(p)) {
    if (pointer.startsWith("/commercial_terms/") && !allow.includes(pointer) && (ADCP_BLOCKING.some((b) => under(pointer, b)) || outsideProfile(pointer))) {
      out.push({ rule: "adcp-only", pointer, reason: "Binding AdCP term with no v0.1 OpenProposal mapping." });
    }
  }
  const terms = asRecord(p.commercial_terms) ?? {};
  const optedIn = BUDGET_AND_IMPRESSIONS.every((x) => allow.includes(x));
  return [...out, ...profileInvariants(terms), ...(optedIn ? budgetImpressionsIssues(terms) : [])];
}

/** Every field the OpenProposal view must carry before it can be called complete (profile requiredness, D-04). */
export const REQUIRED_OP = [
  "/proposal/proposal_id", "/proposal/version", "/proposal/seller_id", "/proposal/seller_name", "/proposal/type",
  "/proposal/status", "/proposal/description", "/proposal/brief_ref",
  "/line_items/0/line_item_id", "/line_items/0/status", "/line_items/0/channel", "/line_items/0/properties",
  "/line_items/0/formats", "/line_items/0/pricing/0/cost_method", "/line_items/0/pricing/0/agreed_rate",
  "/line_items/0/pricing/0/currency", "/line_items/0/commitment/basis", "/line_items/0/commitment/amount",
  "/line_items/0/commitment/currency", "/line_items/0/commitment/flight_start", "/line_items/0/commitment/flight_end",
  "/line_items/0/commitment/idempotency_key", "/line_items/0/transaction_mechanism",
];

/** Leaf pointers of a JSON value. Lists of scalars (and format_option_refs) are single leaves. */
export function* leaves(obj: unknown, prefix = ""): Generator<[string, unknown]> {
  const r = asRecord(obj);
  if (r && Object.keys(r).length) {
    for (const [k, v] of Object.entries(r)) yield* leaves(v, `${prefix}/${k}`);
  } else if (Array.isArray(obj) && obj.length && obj.every((x) => asRecord(x)) && !prefix.endsWith("format_option_refs")) {
    for (const [i, v] of obj.entries()) yield* leaves(v, `${prefix}/${i}`);
  } else {
    yield [prefix, obj];
  }
}

export function getPointer(obj: unknown, pointer: string): unknown {
  let cur: unknown = obj;
  for (const part of pointer.replace(/^\//, "").split("/")) {
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(part) || Number(part) >= cur.length) return undefined;
      cur = cur[Number(part)];
    } else {
      const r = asRecord(cur);
      if (!r || !(part in r)) return undefined;
      cur = r[part];
    }
  }
  return cur;
}

/**
 * D-07: the one evidence check behind both OP `agreed` and hold `converted`. Evidence is a seller-authored accepted
 * snapshot (media_buy_id + accepted_at, as get_media_buys returns it) or a recorded accept_proposal success.
 */
export function hasAcceptanceEvidence(p: Record<string, unknown>, ctx: BridgeContext): boolean {
  return Boolean(p.media_buy_id && p.accepted_at) || (ctx.acceptance_records ?? []).includes(String(p.proposal_id));
}

const under = (pointer: string, prefix: string) => pointer === prefix || pointer.startsWith(prefix + "/");
const VERDICT: Record<string, Verdict> = { exact: "mapped", derived_by_profile: "mapped", extension: "extension", unsupported: "lost" };
const REASONS: Record<string, string> = {
  "D-06": "AdCP requires a brand; OpenProposal has no brand field, so it is lost in the OP view.",
  "47.a": "Seller recommendation, not a permitted commitment envelope; kept in ext, never commitment_bounds.",
};

export function evaluateAdcp(name: string, proposal: Record<string, unknown>, ctx: BridgeContext, evidence: Evidence, sellerEndpoint?: string): AdcpToOpReport {
  const fields: FieldRecord[] = [];
  const blockers: BlockingReason[] = [];
  const warnings: string[] = [];
  const block = (rule: string, pointer: string, reason: string) => blockers.push({ rule, pointer, reason });
  const stated = proposal.terms_digest;
  const recomputed = termsDigest(proposal.commercial_terms);
  const digestOk = stated === recomputed;
  if (!digestOk) block("N-01", "/terms_digest", `Stated ${String(stated)} but JCS recomputes ${recomputed}.`);
  const allowed = sellerTermsAllow(ctx);
  for (const [pointer, value] of leaves(proposal)) {
    if (allowed.includes(pointer)) {
      fields.push({ rule: "D-52", pointer, classification: "extension", verdict: "extension", value: plain(value), reason: "Seller purchase term carried under the connector's budget_and_impressions opt-in; verified, never dropped." });
      continue;
    }
    if (ADCP_BLOCKING.some((b) => under(pointer, b)) || outsideProfile(pointer)) {
      fields.push({ rule: "adcp-only", pointer, classification: "unsupported", verdict: "blocked", value: plain(value), reason: "Binding AdCP term with no v0.1 OpenProposal mapping." });
      block("adcp-only", pointer, "Binding AdCP term with no v0.1 OpenProposal mapping.");
      continue;
    }
    const hit = PROJECTED.find(([p]) => under(pointer, p));
    if (hit) {
      const [, rule, cls] = hit;
      fields.push({ rule, pointer, classification: cls, verdict: VERDICT[cls] ?? "preserved", value: plain(value), reason: REASONS[rule] ?? null });
    } else {
      fields.push({ rule: "S5", pointer, classification: "opaque_preserved", verdict: "preserved", value: plain(value), reason: "No OpenProposal target; kept in the source record." });
    }
  }
  const terms = asRecord(proposal.commercial_terms) ?? {};
  const purchases = asArray(terms.purchases);
  for (const i of profileInvariants(terms)) block(i.rule, i.pointer, i.reason);
  if (allowed.length) for (const i of budgetImpressionsIssues(terms)) block(i.rule, i.pointer, i.reason);
  const status = String(proposal.proposal_status);
  if (proposal.proposal_kind !== "new_media_buy") block("U-16", "/proposal_kind", "Amendments and cancellations are unsupported.");
  const pur = asRecord(purchases[0]) ?? {};
  const pricing = asRecord(pur.pricing) ?? {};
  const prod = ctx.product_catalog?.[String(pur.product_id)];
  const channel = prod?.channel ?? null;
  if (!prod) {
    block("18", "/commercial_terms/purchases/0/product_id", `No product catalog context for \`${String(pur.product_id)}\`, so channel, properties and formats cannot be derived.`);
  } else if (channel !== "display") {
    block("18", "/commercial_terms/purchases/0/product_id", `Channel \`${String(channel)}\` is not executable.`);
  }

  // Flight (rows 48.d/e): the purchase's resolved window is the line item's flight. The MediaBuy window is kept
  // in ext; a purchase outside it is incoherent and blocks.
  const outerS = terms.start_time, outerE = terms.end_time;
  const fs = pur.start_time ?? outerS, fe = pur.end_time ?? outerE;
  for (const [p, v] of [["/commercial_terms/purchases/0/start_time", fs], ["/commercial_terms/purchases/0/end_time", fe]] as const) {
    if (!isInstant(v)) block("48.d", p, `\`${String(v)}\` (or \`asap\`) cannot be projected as an OP flight instant.`);
  }
  if (isInstant(fs) && isInstant(fe) && isInstant(outerS) && isInstant(outerE)) {
    if (ms(fs) < ms(outerS) || ms(fe) > ms(outerE)) block("48.d", "/commercial_terms/purchases/0", "Purchase window falls outside the MediaBuy window.");
    if (ms(fe) <= ms(fs)) block("48.e", "/commercial_terms/purchases/0/end_time", "Purchase ends before it starts.");
  }

  // State (D-07) with one evidence check for both `agreed` and `converted`.
  const now = ms(ctx.evaluated_at);
  const acceptedOk = status === "accepted" && hasAcceptanceEvidence(proposal, ctx);
  const lapsed = (status === "draft" || status === "committed") && isInstant(proposal.expires_at) && ms(proposal.expires_at) <= now;
  let opStatus: string | undefined = status === "draft" || status === "committed" ? "published" : undefined;
  if (status === "accepted") {
    if (acceptedOk) opStatus = "agreed";
    else block("D-07", "/proposal_status", "`accepted` without acceptance evidence (seller snapshot with media_buy_id and accepted_at, or a recorded accept_proposal success). Neither `agreed` nor `converted` is projected.");
  }
  if (lapsed) {
    opStatus = "expired";
    block("D-07", "/expires_at", `expires_at ${String(proposal.expires_at)} is before the evaluation clock ${ctx.evaluated_at}.`);
  }

  const priceRow: Record<string, unknown> = {
    cost_method: pricing.pricing_model === "cpm" ? "CPM" : String(pricing.pricing_model ?? "").toUpperCase(),
    agreed_rate: pricing.fixed_price, currency: pricing.currency,
  };
  const breakdown = asRecord(pricing.price_breakdown);
  if (breakdown) priceRow.gross_rate = breakdown.list_price;
  if (status === "committed") priceRow.price_valid_until = proposal.expires_at;
  const rec = ctx.bridge_records?.[String(proposal.proposal_id)];
  const budget = asRecord(terms.total_budget) ?? {};
  const commitment: Record<string, unknown> = { basis: "spend", amount: budget.amount, currency: budget.currency, flight_start: fs, flight_end: fe };
  if (rec?.commitment_idempotency_key) commitment.idempotency_key = rec.commitment_idempotency_key;
  const line: Record<string, unknown> = {
    line_item_id: `${String(proposal.proposal_id)}/purchase/0`,
    status: opStatus,
    channel,
    pricing: [priceRow],
    commitment,
    external_references: [{ system: "adcp", namespace: sellerEndpoint ?? "unknown-seller-endpoint", id: proposal.proposal_id, role: "proposal" }],
    transaction_mechanism: ["DIRECT_IO"],
    visibility: "named",
  };
  if (prod) {
    const enforced = prod.enforces ?? {};
    const refs = asArray(pur.format_option_refs);
    const fmtIds = Object.entries(ctx.format_map ?? {}).filter(([, v]) => refs.some((r) => jcs(r) === jcs(v))).map(([k]) => k).sort();
    if (fmtIds.length !== refs.length) block("26", "/commercial_terms/purchases/0/format_option_refs", "A format option ref has no configured OP format id.");
    // D-61: with the format opt-in, a purchase that names no formats is covered by the connector's verified product.
    const coveredByProduct = formatsByProduct(ctx) && !("format_option_refs" in pur);
    if (!coveredByProduct && JSON.stringify([...(enforced.formats ?? [])].sort()) !== JSON.stringify(fmtIds)) {
      block("26", "/commercial_terms/purchases/0/format_option_refs", "Purchase formats differ from what the configured product enforces.");
    }
    for (const k of COMPOSITION) if (enforced[k]) line[k] = [...enforced[k]].sort(); // bare seller-set value, never an invented option space
  }
  if ("min_spend_per_package" in pricing) line.min_spend = pricing.min_spend_per_package;
  if (status === "committed" && !("hold_policy" in proposal)) {
    // 3.2: a committed proposal is backed by an inventory hold (N-04). A 3.3 hold_policy may mean terms-only,
    // which is a separately negotiated feature and never projects as `held`.
    line.hold_status = { hold_available: true, hold_scope: "proposal", state: lapsed ? "expired" : "held", hold_expires_at: proposal.expires_at };
  } else if (acceptedOk) {
    line.hold_status = { state: "converted" };
  }
  if (opStatus === undefined) delete line.status;
  if (allowed.length && ("budget" in pur || "impressions" in pur)) {
    // D-52 declared extension: the seller's quantity terms, its rounding and the product's delivery type, verbatim.
    line.ext = { nfa_op_adcp: { purchase_budget: pur.budget, impressions: pur.impressions, impressions_rounding: "floor(budget x 1000 / cpm)", delivery_type: prod?.delivery_type ?? "undeclared" } };
  }
  const extLi = asRecord(asRecord(pur.ext)?.nfa_op_adcp);
  if (extLi && "line_item_id" in extLi) line.line_item_id = extLi.line_item_id;
  if (rec?.correlation_id) line.correlation_id = rec.correlation_id;
  // Rows 3/4: seller identity comes from the connector's configured endpoint, never from the payload.
  const sellerEntry = Object.entries(ctx.identity_map ?? {}).find(([, v]) => sellerEndpoint && v.adcp_endpoint === sellerEndpoint);
  const opProposal: Record<string, unknown> = {
    proposal_id: rec?.op_proposal_id ?? `bridge:adcp/${String(proposal.proposal_id)}`,
    ...(sellerEntry ? { seller_id: sellerEntry[0], seller_name: sellerEntry[1].seller_name } : {}),
    // FIELD_POLICY: version = depth in the observed parent chain + 1. A stored, checked chain gives the depth; a lone
    // snapshot only shows whether it has a parent, so it gives the minimum (labelled in ext.version_basis).
    version: rec?.lineage_depth ?? (proposal.parent_proposal_id ? 2 : 1),
    type: "custom",
    status: opStatus,
    description: proposal.description || proposal.name,
  };
  if (opStatus === undefined) delete opProposal.status;
  if (rec?.brief_ref) opProposal.brief_ref = rec.brief_ref;
  if (status === "draft" && proposal.expires_at) opProposal.valid_until = proposal.expires_at;
  const ext: Record<string, unknown> = {
    terms_digest: stated, source_protocol: "adcp/3.2", adcp_status: status,
    pricing_option_id: pur.pricing_option_id, product_id: pur.product_id, version_basis: rec?.lineage_depth === undefined ? "observed parent depth (minimum)" : "stored parent chain depth",
  };
  if (outerS !== fs || outerE !== fe) ext.media_buy_window = { start_time: outerS, end_time: outerE };
  if (proposal.total_budget_guidance) ext.total_budget_guidance = proposal.total_budget_guidance;
  if (acceptedOk && proposal.media_buy_id) ext.acceptance_evidence = { media_buy_id: proposal.media_buy_id, accepted_at: proposal.accepted_at };
  const opView = { proposal: opProposal, line_items: [line], ext: { nfa_op_adcp: ext } };
  if (!proposal.description) warnings.push("description absent; OP view falls back to name");
  if (!sellerEntry) warnings.push("seller endpoint not in identity_map; seller_id omitted");
  const missing = REQUIRED_OP.filter((p) => {
    const v = getPointer(opView, p);
    return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
  });
  for (const p of missing) block("completeness", p, "Required OpenProposal field has no authoritative source; the view is inspection-only.");
  return {
    name, direction: "adcp_to_op", evidence, decision: blockers.length ? "inspection_only" : "supported", dispatched: false,
    digest: { stated, recomputed, match: digestOk }, missing_required: missing, blocking_reasons: blockers, warnings, fields,
    op_view: plain(opView) as Record<string, unknown>,
  };
}
