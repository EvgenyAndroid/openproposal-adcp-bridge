// OpenProposal (private wrapper) -> AdCP 3.2 draft CanonicalProposal. Pure: no I/O, no dispatch.
import { PROFILE_ID, type BridgeContext, type BridgeRecord, type DirectionRule, type LeafRule, type Manifest, type Product, type RowRule, type Wrapper } from "@nfa-op-adcp/profile";
import { cmp, isInstant, isPositive, money, ms, plain, termsDigest, wireExact, wireNumber, type Dec, decEq } from "./primitives.ts";
import { asArray, asRecord, dedupe, type BlockingReason, type Evidence, type FieldRecord, type OpToAdcpReport, type Verdict } from "./report.ts";
import { readSource, sourcePointer } from "./op10.ts";

export const CONFIDENTIAL = new Set(["seller_rate", "floor"]);
/** Selectable/settable composition and targeting terms; each present term must be enforced exactly by one product (D-12). */
export const COMPOSITION = ["properties", "environments", "audiences", "activation_route", "formats", "production", "geo", "device", "daypart"] as const;
const SETTABLE = new Set(["geo", "device", "daypart"]);
/** D-07: the only OP states that are live offers. */
export const OFFER_STATES = ["published", "under_review"] as const;
const BINDING_TERMS: [string, string][] = [
  ["frequency_cap", "37"], ["cancellation_policy", "51"], ["exclusivity", "52"], ["creative_policy", "53"],
  ["committed_metrics", "54"], ["measurement_source", "55"], ["shortfall_remedy", "56"], ["reporting", "57"],
  ["billing", "70"], ["assets", "30"],
];
const CURRENCY = /^[A-Z]{3}$/;

export class Policy {
  private readonly byName = new Map<string, RowRule>();
  readonly manifest: Manifest;
  constructor(manifest: Manifest) {
    this.manifest = manifest;
    for (const r of manifest.rows) {
      for (const n of r.names) {
        const key = n.startsWith("pricing[].") ? n.replace("[]", "") : (n.replace("[]", "").split(".")[0] ?? n);
        this.byName.set(`${r.scope}:${key}`, r);
      }
    }
  }
  row(scope: string, name: string): RowRule | undefined {
    return this.byName.get(`${scope}:${name}`);
  }
  leaf(row: number, name: string): LeafRule | undefined {
    // Leaf names may carry the draft's array marker (`segments[]`); match on the bare key.
    return this.manifest.rows[row - 1]?.leaves.find((lf) => lf.name.split(",").map((s) => s.trim().replace(/\[\]$/, "")).includes(name.replace(/\[\]$/, "")));
  }
}

/** Marks a declaration whose meaning the draft leaves open (bounds without a chosen value, SOURCE_REVIEW A-6). */
export const AMBIGUOUS = Symbol("ambiguous");

/** Effective value of a selectable/settable term as a sorted list: explicit included[], or a bare value. */
export function effective(value: unknown): string[] | typeof AMBIGUOUS {
  const r = asRecord(value);
  if (r) return Array.isArray(r.included) ? r.included.map(String).sort() : AMBIGUOUS;
  if (Array.isArray(value)) return value.map(String).sort();
  return [String(plain(value))];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function containsCatalogRef(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(containsCatalogRef);
  const r = asRecord(v);
  return r ? "catalog_ref" in r || Object.values(r).some(containsCatalogRef) : false;
}

export function matchProduct(li: Record<string, unknown>, terms: Record<string, string[]>, ctx: BridgeContext): [string, Product][] {
  const want = Object.keys(terms).sort();
  return Object.entries(ctx.product_catalog ?? {}).filter(([, prod]) => {
    if (prod.channel !== li.channel) return false;
    const have = Object.keys(prod.enforces ?? {}).sort();
    return sameList(have, want) && want.every((k) => sameList([...(prod.enforces[k] ?? [])].sort(), terms[k] ?? []));
  });
}

const VERDICT: Record<string, Verdict> = {
  exact: "mapped", derived_by_profile: "mapped", extension: "extension", opaque_preserved: "preserved", unsupported: "lost", forbidden: "withheld",
};

/** Evaluate an offer under the profile its wrapper names: v0.1 for draft 1, v0.2 for OpenProposal 1.0. */
export function evaluateOp(name: string, wrapper: Wrapper, ctx: BridgeContext, policy: Policy, evidence: Evidence): OpToAdcpReport {
  const src = readSource(wrapper, ctx);
  if (src.unreadable) {
    return { name, direction: "op_to_adcp", profile_id: src.profile_id, evidence, decision: "unsupported", dispatched: false, blocking_reasons: src.blockers, fields: [], projection: null, bridge_record: null };
  }
  const r = evaluateTerms(name, src.wrapper, ctx, policy, evidence, src.blockers);
  if (src.profile_id === PROFILE_ID) return r;
  // The line promises nothing, so a product the connector knows to be guaranteed is not what was offered.
  const product = ctx.product_catalog?.[String(asRecord(asArray(asRecord(r.projection?.commercial_terms)?.purchases)[0])?.product_id)];
  if (product?.delivery_type === "guaranteed") return { ...r, profile_id: src.profile_id, fields: src.fields, decision: "unsupported", projection: null, bridge_record: null, blocking_reasons: [{ rule: "op10.term", pointer: "/proposal/line_items/0/guarantee", reason: "The configured product is guaranteed, and the offer is not." }] };
  return { ...r, profile_id: src.profile_id, fields: src.fields, blocking_reasons: dedupe(r.blocking_reasons.map((b) => ({ ...b, pointer: sourcePointer(src.profile_id, b.pointer) }))) };
}

function evaluateTerms(name: string, wrapper: Wrapper, ctx: BridgeContext, policy: Policy, evidence: Evidence, found: BlockingReason[]): OpToAdcpReport {
  const fields: FieldRecord[] = [];
  const blockers: BlockingReason[] = [];
  const proposal = asRecord(wrapper.proposal) ?? {};
  const items = asArray(wrapper.line_items).map((x) => asRecord(x) ?? {});
  const selections = asRecord(wrapper.selections) ?? {};
  const now = ms(ctx.evaluated_at);
  const block = (rule: string, pointer: string, reason: string) => blockers.push({ rule, pointer, reason });
  blockers.push(...found);
  const record = (rule: string, pointer: string, unit: { op_to_adcp: DirectionRule | null } | undefined, value: unknown) => {
    const o2a = unit?.op_to_adcp ?? null;
    const cls = o2a?.classification ?? "unknown";
    fields.push({
      rule, pointer, classification: cls, adcp_target: o2a?.adcp_target ?? null,
      verdict: VERDICT[cls] ?? "preserved",
      value: CONFIDENTIAL.has(pointer.split("/").pop() ?? "") ? "[redacted]" : plain(value),
      reason: o2a?.reason ?? "Not in the field catalog; preserved opaquely (S5).",
    });
  };

  // ---- proposal level ----
  for (const [key, value] of Object.entries(proposal)) {
    if (key === "valid_from" || key === "valid_until") {
      record(`8.${key === "valid_from" ? "a" : "b"}`, `/proposal/${key}`, policy.leaf(8, key), value);
      if (!isInstant(value)) block("D-10", `/proposal/${key}`, "Offer window must be an RFC 3339 instant with offset.");
      continue;
    }
    const row = policy.row("proposal", key);
    record(row ? String(row.row) : "S5", `/proposal/${key}`, row, value);
  }
  for (const [req, rule] of [["proposal_id", "1"], ["seller_id", "3"], ["description", "11"]] as const) {
    if (!proposal[req]) block(rule, `/proposal/${req}`, "Required for execution.");
  }
  const version = money(proposal.version);
  if (!version || !isPositive(version) || version.scale !== 0) block("2", "/proposal/version", "Version must be a positive integer.");
  if (proposal.type !== "custom") {
    block("5", "/proposal/type", "Only `custom` (brief-driven) proposals map to request_proposals; `standard` is inspection-only (U-19).");
  } else if (!proposal.brief_ref) {
    block("N-OP6", "/proposal/brief_ref", "REQUIRED when type is custom.");
  } else if (!(String(proposal.brief_ref) in (ctx.brief_text ?? {}))) {
    block("9", "/proposal/brief_ref", "No authorized brief text supplied for this reference; the bridge does not dereference brief_ref itself.");
  }
  if (!(String(proposal.seller_id) in (ctx.identity_map ?? {}))) block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).");
  if (!ctx.buyer?.brand) block("D-06", "identity_context/brand", "AdCP requires a brand; OpenProposal has none, so it must come from the authenticated identity context.");
  if (typeof proposal.description === "string" && proposal.description.length > 2000) {
    block("11", "/proposal/description", "Longer than AdCP's 2000-character limit; the bridge does not truncate.");
  }

  // Eligibility (D-07, D-09): one check on state and clocks before any projection.
  if (!(OFFER_STATES as readonly unknown[]).includes(proposal.status)) {
    block("6", "/proposal/status", `Proposal status \`${String(proposal.status)}\` is not a live offer; only ${JSON.stringify(OFFER_STATES)} are executable.`);
  }
  const vf = proposal.valid_from, vu = proposal.valid_until;
  if (isInstant(vf) && ms(vf) > now) block("8.a", "/proposal/valid_from", `Offer is not valid until ${vf} (evaluation clock ${ctx.evaluated_at}).`);
  if (isInstant(vu) && ms(vu) <= now) block("8.b", "/proposal/valid_until", `Offer expired at ${vu}.`);
  if (isInstant(vf) && isInstant(vu) && ms(vu) <= ms(vf)) block("8.b", "/proposal/valid_until", "Offer window ends before it starts.");

  if (items.length !== 1) block("S4", "/line_items", `Exactly one line item is executable; got ${items.length}.`);
  let product: [string, Product] | undefined;
  const li = items[0];
  if (li) {
    const base = "/line_items/0";
    for (const [key, value] of Object.entries(li)) {
      const row = policy.row("line_item", key);
      if (key === "pricing") {
        record("38.a", `${base}/pricing`, policy.leaf(38, "pricing[] cardinality"), `${asArray(value).length} row(s)`);
        asArray(value).forEach((prow, j) => {
          for (const [pk, pv] of Object.entries(asRecord(prow) ?? {})) {
            const pr = policy.row("line_item", `pricing.${pk}`);
            record(pr ? String(pr.row) : "S5", `${base}/pricing/${j}/${pk}`, pr, pv);
          }
        });
        continue;
      }
      const sub = asRecord(value);
      if (row && row.leaves.length && sub) {
        for (const [k, v] of Object.entries(sub)) {
          const lf = policy.leaf(row.row, k);
          record(lf ? lf.rule_id : "S5", `${base}/${key}/${k}`, lf, v);
        }
        continue;
      }
      record(row ? String(row.row) : "S5", `${base}/${key}`, row, value);
    }

    if (!li.line_item_id) block("16", `${base}/line_item_id`, "Required for execution.");
    if (!(OFFER_STATES as readonly unknown[]).includes(li.status)) block("17", `${base}/status`, `Line status \`${String(li.status)}\` is not a live offer.`);
    if (li.channel !== "display") block("18", `${base}/channel`, `Channel \`${String(li.channel)}\` is not executable in v0.1 (display only).`);
    if (containsCatalogRef(li)) block("S3", base, "Unresolved catalog_ref; no resolver is configured (OQ-2).");

    // Composition and targeting (D-12): selections must equal the declared default; every present term must be
    // enforced exactly by one configured product, or execution blocks. Nothing is silently dropped.
    const terms: Record<string, string[]> = {};
    for (const k of COMPOSITION) {
      if (!(k in li)) continue;
      const eff = effective(li[k]);
      if (eff === AMBIGUOUS) {
        block(SETTABLE.has(k) ? "S2" : "S1", `${base}/${k}`, "Declaration without an explicit included/default value; the draft leaves its meaning open (A-6).");
        continue;
      }
      terms[k] = eff;
    }
    for (const [k, chosen] of Object.entries(selections)) {
      if (!(COMPOSITION as readonly string[]).includes(k)) {
        block("S1", `/selections/${k}`, `\`${k}\` is not a selectable or settable term this profile executes.`);
        continue;
      }
      const ce = effective(chosen);
      if (ce === AMBIGUOUS || !terms[k] || !sameList(ce, terms[k])) {
        block("S1", `/selections/${k}`, `Selection ${JSON.stringify(plain(chosen))} differs from the seller's declared default; v0.1 executes defaults only (D-12).`);
      }
      fields.push({ rule: "S1", pointer: `/selections/${k}`, classification: "extension", adcp_target: null, verdict: "extension", value: plain(chosen), reason: "Buyer selection sidecar (D-12)." });
    }
    const hits = matchProduct(li, terms, ctx);
    if (hits.length === 1) product = hits[0];
    else if (!hits.length) {
      block("19", `${base}/properties`, `No configured product enforces exactly ${JSON.stringify(terms)} on channel \`${String(li.channel)}\`; unenforced terms are not dropped (D-12).`);
    } else block("19", `${base}/properties`, `${hits.length} configured products match; the mapping is ambiguous.`);
    for (const fmt of terms.formats ?? []) {
      if (!(fmt in (ctx.format_map ?? {}))) block("26", `${base}/formats`, `Format \`${fmt}\` has no configured format option mapping (OQ-4).`);
    }
    if (!terms.formats) block("26", `${base}/formats`, "No included format.");

    const pricing = asArray(li.pricing).map((x) => asRecord(x) ?? {});
    if (pricing.length !== 1) block("38.a", `${base}/pricing`, "Exactly one pricing row is executable.");
    let currency: unknown;
    const prow = pricing[0];
    if (prow) {
      const p = `${base}/pricing/0`;
      if (prow.cost_method !== "CPM") block("39", `${p}/cost_method`, "Only CPM is executable.");
      const agreed = money(prow.agreed_rate), gross = money(prow.gross_rate);
      if (!("agreed_rate" in prow)) block("41", `${p}/agreed_rate`, "No seller-provenanced agreed_rate; the bridge never computes one.");
      else if (!agreed || !isPositive(agreed)) block("41", `${p}/agreed_rate`, "Rate must be a positive number.");
      else if (!gross || !decEq(gross, agreed)) block("40", `${p}/gross_rate`, "gross_rate differs from agreed_rate; fees or discounts cannot be inferred (U-05).");
      else if (!wireExact(agreed)) block("D-05", `${p}/agreed_rate`, `${agreed.text} cannot travel as an exact JSON number; it is refused, not rounded.`);
      currency = prow.currency;
      if (typeof currency !== "string" || !CURRENCY.test(currency)) block("44", `${p}/currency`, "ISO-4217 alpha code required.");
      const pvu = prow.price_valid_until;
      if (pvu !== undefined && !isInstant(pvu)) block("43", `${p}/price_valid_until`, "Must be an RFC 3339 instant.");
      else if (isInstant(pvu) && ms(pvu) <= now) block("43", `${p}/price_valid_until`, `Posted rate expired at ${pvu}.`);
      for (const conf of CONFIDENTIAL) {
        if (conf in prow) fields.push({ rule: "D-17", pointer: `${p}/${conf}`, classification: "forbidden", adcp_target: null, verdict: "withheld", value: "[redacted]", reason: "Confidential; never emitted to an AdCP buyer." });
      }
    }
    const c = asRecord(li.commitment) ?? {};
    if (!Object.keys(c).length) block("48", `${base}/commitment`, "No buyer commitment.");
    else {
      if (c.basis !== "spend") block("48.a", `${base}/commitment/basis`, "Only spend basis is executable.");
      if (!c.idempotency_key) block("48.g", `${base}/commitment/idempotency_key`, "Required (N-OP7).");
      if (c.currency !== currency) block("44", `${base}/commitment/currency`, "Commitment currency must equal pricing currency (no FX).");
      const fs = c.flight_start, fe = c.flight_end;
      for (const [k, v, rule] of [["flight_start", fs, "48.d"], ["flight_end", fe, "48.e"]] as const) {
        if (!isInstant(v)) block(rule, `${base}/commitment/${k}`, `\`${String(v)}\` is not an RFC 3339 instant with offset; no time zone is guessed (D-10).`);
      }
      if (isInstant(fs) && isInstant(fe)) {
        if (ms(fe) <= ms(fs)) block("48.e", `${base}/commitment/flight_end`, "Flight ends before it starts.");
        else if (ms(fe) <= now) block("48.e", `${base}/commitment/flight_end`, `Flight already ended at ${fe}.`);
      }
      const amount = money(c.amount);
      const bounds = asRecord(li.commitment_bounds) ?? {};
      if (!amount || !isPositive(amount)) block("48.b", `${base}/commitment/amount`, "Amount must be a positive number.");
      else if (!wireExact(amount)) block("D-05", `${base}/commitment/amount`, `${amount.text} cannot travel as an exact JSON number; it is refused, not rounded.`);
      else {
        const lo = money(bounds.min_budget), hi = money(bounds.max_budget);
        for (const [k, v] of [["min_budget", lo], ["max_budget", hi]] as const) {
          if (v && !wireExact(v)) block("D-05", `${base}/commitment_bounds/${k}`, `${v.text} cannot travel as an exact JSON number.`);
        }
        if ((lo && cmp(amount, lo) < 0) || (hi && cmp(amount, hi) > 0)) block("47.a", `${base}/commitment/amount`, "Outside commitment_bounds.");
        if ("min_spend" in li) {
          const minSpend = money(li.min_spend);
          if (!minSpend || cmp(amount, minSpend) < 0) block("50", `${base}/commitment/amount`, "Below min_spend.");
          else if (!wireExact(minSpend)) block("D-05", `${base}/min_spend`, `${minSpend.text} cannot travel as an exact JSON number.`);
        }
      }
    }
    const hold = asRecord(li.hold_status) ?? {};
    if (["held", "converted", "requested"].includes(String(hold.state))) {
      block("49.d", `${base}/hold_status/state`, `Source asserts \`${String(hold.state)}\`. A hold needs a backend receipt; the bridge never accepts a self-declared hold (D-08).`);
    }
    const caps = ctx.seller_capabilities;
    if (hold.hold_available === true && caps && !caps.lifecycle_tools.includes("refine_proposals")) {
      block("49.a", `${base}/hold_status/hold_available`, "The connector cannot produce a hold receipt: the seller does not list refine_proposals, and in 3.2 only finalize places an inventory hold (N-04).");
    }
    if (hold.state === "requested" && "hold_duration" in hold) block("49.b", `${base}/hold_status/hold_duration`, "AdCP 3.2 cannot request a hold duration.");
    if ("hold_scope" in hold && !["line_item", "proposal"].includes(String(hold.hold_scope))) block("49.c", `${base}/hold_status/hold_scope`, "Unknown hold scope.");
    if ("hold_expires_at" in hold && hold.state !== "held") block("49.e", `${base}/hold_status/hold_expires_at`, "A hold expiry without a seller-granted hold is not accepted.");
    const mech = "transaction_mechanism" in li ? effective(li.transaction_mechanism) : undefined;
    if (mech === undefined || mech === AMBIGUOUS || !sameList(mech, ["DIRECT_IO"])) {
      block("63", `${base}/transaction_mechanism`, `Included mechanism ${JSON.stringify(mech === AMBIGUOUS ? "ambiguous" : mech ?? null)} is not executable. v0.1 executes only DIRECT_IO, a fixed-price direct order; PG and deals need deal-id issuance, and auctions are not fixed-price (D-11).`);
    }
    if (li.terms_acceptance_required === true) block("61", `${base}/terms_acceptance_required`, "Legal terms acceptance is unsupported (U-12).");
    const br = asRecord(li.buyer_requirements) ?? {};
    if (br.seat_required === true) block("66.a", `${base}/buyer_requirements/seat_required`, "DSP seat routing is unsupported (U-13).");
    for (const k of ["dsp_seat_id", "dsp_id", "seat_owner_entity"]) {
      if (k in br) block("66", `${base}/buyer_requirements/${k}`, "Buyer seat identity needs a seat identity map (U-13).");
    }
    for (const [k, rule] of BINDING_TERMS) if (k in li) block(rule, `${base}/${k}`, "Binding term with no v0.1 mapping; blocks rather than being dropped.");
    const bs = asRecord(li.buyer_supplied) ?? {};
    for (const k of ["segments", "suppression_list"]) if (k in bs) block("25", `${base}/buyer_supplied/${k}`, "Buyer audience data egress is unsupported (U-09).");
    const cb = asRecord(li.commitment_bounds) ?? {};
    if ("min_impressions" in cb || "max_impressions" in cb) block("47.b", `${base}/commitment_bounds`, "Units bounds are unsupported (spend basis only).");
    if (["registry_gated", "named"].includes(String(li.visibility)) && !ctx.buyer?.authenticated) block("58", `${base}/visibility`, "Caller not authorized for a gated line item.");
    if (asArray(li.required_credentials).length) block("59", `${base}/required_credentials`, "No connector configuration satisfies the declared credential requirement.");
    if ("eligible_bidders" in li) {
      const account = asRecord(ctx.buyer?.account)?.account_id;
      if (!asArray(li.eligible_bidders).map(String).includes(String(account))) block("60", `${base}/eligible_bidders`, "The authenticated account is not a listed eligible buyer.");
    }
  }

  const unique = dedupe(blockers);
  let projection: Record<string, unknown> | null = null;
  let bridgeRecord: BridgeRecord | null = null;
  if (!unique.length && li && product) [projection, bridgeRecord] = projectToAdcp(proposal, li, ctx, product);
  return {
    name, direction: "op_to_adcp", evidence, decision: unique.length ? "unsupported" : "supported", dispatched: false,
    blocking_reasons: unique, fields, projection: projection ? (plain(projection) as Record<string, unknown>) : null, bridge_record: bridgeRecord,
  };
}

/**
 * Direction A: the bridge acts as the (fixture) seller agent and authors a 3.2 draft CanonicalProposal.
 * Returns the proposal and the bridge's id-map record. The record holds identities only.
 */
export function projectToAdcp(p: Record<string, unknown>, li: Record<string, unknown>, ctx: BridgeContext, [productId, prod]: [string, Product]): [Record<string, unknown>, BridgeRecord] {
  const price = asRecord(asArray(li.pricing)[0]) ?? {};
  const c = asRecord(li.commitment) ?? {};
  const pricing: Record<string, unknown> = {
    pricing_option_id: prod.pricing_option_id,
    pricing_model: "cpm",
    currency: price.currency,
    fixed_price: wireNumber(money(price.agreed_rate) as Dec),
    // gross_rate == agreed_rate is enforced above. 3.2.12 price_breakdown requires >= 1 adjustment,
    // so an unadjusted list price cannot be carried; gross_rate is a declared loss (row 40).
  };
  if ("min_spend" in li) pricing.min_spend_per_package = wireNumber(money(li.min_spend) as Dec);
  const formats = effective(li.formats) as string[];
  const terms = {
    brand: ctx.buyer.brand,
    purchases: [{
      product_id: productId,
      pricing_option_id: prod.pricing_option_id,
      pricing,
      format_option_refs: formats.map((f) => ctx.format_map[f]),
      start_time: c.flight_start,
      end_time: c.flight_end,
      ext: { nfa_op_adcp: { line_item_id: li.line_item_id } },
    }],
    start_time: c.flight_start,
    end_time: c.flight_end,
    total_budget: { amount: wireNumber(money(c.amount) as Dec), currency: c.currency },
  };
  const clocks = [p.valid_until, price.price_valid_until].filter(isInstant).sort((a, b) => ms(a) - ms(b));
  const proposal: Record<string, unknown> = {
    proposal_id: `bridge:${String(p.proposal_id)}@${String(plain(p.version ?? 1))}`,
    proposal_kind: "new_media_buy",
    proposal_status: "draft",
    name: `${String(p.seller_name)}: ${String(li.line_item_id)}`,
    description: p.description,
    commercial_terms: terms,
    terms_digest: termsDigest(terms),
  };
  if (clocks[0]) proposal.expires_at = clocks[0];
  // commitment_bounds are validated, not projected: AdCP total_budget_guidance is a seller recommendation,
  // not a permitted commitment envelope (row 47.a).
  const record: BridgeRecord = {
    adcp_proposal_id: String(proposal.proposal_id), op_proposal_id: String(p.proposal_id),
    brief_ref: p.brief_ref as string | undefined, commitment_idempotency_key: c.idempotency_key as string | undefined,
    correlation_id: li.correlation_id as string | undefined,
  };
  return [proposal, record];
}
