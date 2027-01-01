// OpenProposal 1.0 (profile v0.2) -> the source terms the v0.1 core already executes. A 1.0 document is read against
// OP10_FIELDS first: a term the bridge cannot carry is refused before anything is mapped. What is left is one display
// line, a fixed CPM, a spend commitment, non-guaranteed, sold direct and counted by the seller. Pure.
import { createHash } from "node:crypto";
import { PROFILE_ID, PROFILE_ID_V02, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { OP10_FIELDS, OP10_LISTS, OP10_OBJECTS, type Op10Use } from "./op10-fields.ts";
import { cmp, decEq, isInstant, isPositive, money, ms, plain, wireExact, type Dec } from "./primitives.ts";
import { asArray, asRecord, type BlockingReason, type FieldRecord, type Verdict } from "./report.ts";
import { validateWrapper, validateWrapperV02 } from "./wrapper.ts";

export const FORMAT_REGISTRY = "2026.1";

export interface SourceReading {
  profile_id: string;
  /** The terms in v0.1 shape. Empty when the source could not be read at all. */
  wrapper: Wrapper;
  blockers: BlockingReason[];
  /** v0.2 only: one record per 1.0 key in the source. */
  fields: FieldRecord[];
  /** The source is not readable under its profile: nothing after this is meaningful. */
  unreadable: boolean;
}

/** Keys 1.0 introduced and draft 1 does not use. Under v0.1 they would be kept as unknown fields, and a 1.0 term would be dropped. */
export const OP10_MARKERS: Readonly<Record<"proposal" | "line_item" | "pricing" | "commitment" | "selectable", readonly string[]>> = {
  proposal: ["seller", "issued_to", "issued_from", "offer_window", "sold_as", "case_studies", "line_items"],
  line_item: ["hold", "medium", "service", "content_scope", "flight", "hold_terms", "guarantee", "measurement", "preemption", "app", "display"],
  pricing: ["pricing_id", "agency_commission", "net_rate", "min_rate", "cost_parameters"],
  commitment: ["bounds", "pricing_id", "weeks", "seats", "derived"],
  selectable: ["selected", "available_from"],
};

function op10Marker(wrapper: unknown): string | undefined {
  const w = asRecord(wrapper) ?? {};
  const find = (at: string, v: unknown, keys: readonly string[]) => {
    const k = keys.find((key) => Object.hasOwn(asRecord(v) ?? {}, key));
    return k === undefined ? undefined : `${at}/${k}`;
  };
  const top = find("", w, ["seller", "issued_to", "offer_window"]) ?? find("/proposal", w.proposal, OP10_MARKERS.proposal);
  if (top) return top;
  for (const [i, item] of asArray(w.line_items).entries()) {
    const li = asRecord(item) ?? {}, at = `/line_items/${i}`;
    const hit = find(at, li, OP10_MARKERS.line_item) ?? find(`${at}/commitment`, li.commitment, OP10_MARKERS.commitment)
      ?? asArray(li.pricing).map((p, j) => find(`${at}/pricing/${j}`, p, OP10_MARKERS.pricing)).find(Boolean)
      ?? Object.entries(li).map(([k, v]) => find(`${at}/${k}`, v, OP10_MARKERS.selectable)).find(Boolean);
    if (hit) return hit;
  }
  return undefined;
}

/** Read a wrapper under the profile it names. */
export function readSource(wrapper: Wrapper, ctx: BridgeContext): SourceReading {
  if (asRecord(wrapper)?.profile === PROFILE_ID_V02) return readOp10(wrapper, ctx);
  const marker = op10Marker(wrapper);
  const blockers = marker
    ? [{ rule: "op10.version", pointer: marker, reason: `This is an OpenProposal 1.0 document, and profile ${PROFILE_ID} reads draft 1 only. Send it under profile ${PROFILE_ID_V02}.` }]
    : validateWrapper(wrapper);
  return { profile_id: PROFILE_ID, wrapper, blockers, fields: [], unreadable: Boolean(marker) };
}

/** v0.1 pointer prefixes and the 1.0 place the value came from. Longest first. */
const POINTERS: [string, string][] = [
  ["/line_items/0/commitment/flight_start", "/proposal/line_items/0/flight"],
  ["/line_items/0/commitment/flight_end", "/proposal/line_items/0/flight"],
  ["/line_items/0/commitment/idempotency_key", "/proposal/line_items/0/commitment"],
  ["/line_items/0/hold_status/hold_available", "/proposal/line_items/0/hold_terms/available"],
  ["/line_items/0/hold_status", "/proposal/line_items/0/hold_terms"],
  ["/line_items", "/proposal/line_items"],
  ["/proposal/seller_id", "/proposal/seller/domain"],
  ["/proposal/valid_from", "/proposal/offer_window/start"],
  ["/proposal/valid_until", "/proposal/offer_window/end"],
  ["/proposal/brief_ref", "/brief_ref"],
];
export function sourcePointer(profileId: string, pointer: string): string {
  if (profileId !== PROFILE_ID_V02) return pointer;
  const hit = POINTERS.find(([from]) => pointer === from || pointer.startsWith(`${from}/`));
  return hit ? hit[1] + pointer.slice(hit[0].length) : pointer;
}

const VERDICTS: Record<Op10Use, [Verdict, string]> = {
  mapped: ["mapped", "exact"], checked: ["preserved", "opaque_preserved"], info: ["preserved", "opaque_preserved"],
  lost: ["lost", "unsupported"], withheld: ["withheld", "forbidden"], reserved: ["preserved", "opaque_preserved"], refused: ["blocked", "unsupported"],
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameDomain = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const times = (a: Dec, b: Dec): Dec => ({ kind: "dec", coef: a.coef * b.coef, scale: a.scale + b.scale, text: "" });
const THOUSAND: Dec = { kind: "dec", coef: 1000n, scale: 0, text: "1000" };
function isMultiple(a: Dec, step: Dec): boolean {
  const s = Math.max(a.scale, step.scale);
  return (a.coef * 10n ** BigInt(s - a.scale)) % (step.coef * 10n ** BigInt(s - step.scale)) === 0n;
}

function readOp10(wrapper: Wrapper, ctx: BridgeContext): SourceReading {
  const invalid = validateWrapperV02(wrapper);
  if (invalid.length) return { profile_id: PROFILE_ID_V02, wrapper: {}, blockers: invalid, fields: [], unreadable: true };
  const blockers: BlockingReason[] = [], fields: FieldRecord[] = [];
  const block = (rule: string, pointer: string, reason: string) => { blockers.push({ rule, pointer, reason }); };
  const p = wrapper.proposal as Record<string, unknown>;

  const walk = (obj: Record<string, unknown>, path: string, pointer: string) => {
    for (const [key, value] of Object.entries(obj)) {
      const at = path ? `${path}.${key}` : key, ptr = `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      const entry = Object.hasOwn(OP10_FIELDS, at) ? OP10_FIELDS[at] : undefined;
      if (entry) {
        const [use, why] = entry;
        const absent = Array.isArray(value) && !value.length;
        if (use === "refused" && !absent) block("op10.term", ptr, why);
        const [verdict, classification] = use === "refused" && absent ? VERDICTS.info : VERDICTS[use];
        fields.push({ rule: `op10.${use}`, pointer: ptr, classification, verdict, value: use === "withheld" ? "[redacted]" : plain(value), reason: why });
      } else if (OP10_OBJECTS.has(at) && asRecord(value)) walk(value as Record<string, unknown>, at, ptr);
      else if (OP10_LISTS.has(at) && Array.isArray(value)) value.forEach((v, i) => walk(asRecord(v) ?? {}, `${at}[]`, `${ptr}/${i}`));
      else if (OP10_OBJECTS.has(at) || OP10_LISTS.has(at)) {
        // A bare value where v0.2 reads keys (3.1, 3.2): the selectable code below reads the shapes it accepts.
        fields.push({ rule: "op10.checked", pointer: ptr, classification: "opaque_preserved", verdict: "preserved", value: plain(value), reason: "A bare, seller-set value." });
      } else {
        // The value is not echoed: nothing is known about it, including whether it is confidential.
        fields.push({ rule: "op10.undefined", pointer: ptr, classification: "unknown", verdict: "preserved", value: null, reason: "Not defined by OpenProposal 1.0 here; ignored and not treated as a term (section 2)." });
      }
    }
  };
  walk(p, "", "/proposal");

  // ---- parties ----
  const seller = asRecord(p.seller)!, to = asRecord(p.issued_to)!;
  const sellerId = Object.entries(ctx.identity_map ?? {}).filter(([, s]) => sameDomain(s.domain, seller.domain)).map(([id]) => id);
  if (sellerId.length !== 1) block("3", "/proposal/seller/domain", "No single configured seller has this domain (D-06).");
  const buyer = asRecord(to.buyer), advertiser = asRecord(to.advertiser);
  if (!buyer) block("op10.party", "/proposal/issued_to/buyer", "The proposal names no buyer.");
  else if (!sameDomain(buyer.domain, ctx.buyer?.domain)) block("op10.party", "/proposal/issued_to/buyer/domain", "The proposal is not issued to the authenticated buyer's verified domain.");
  if (!advertiser) block("op10.party", "/proposal/issued_to/advertiser", "1.0 requires the advertiser before agreement (5.5.2); the seller must reissue the proposal to name it.");
  else if (!sameDomain(advertiser.domain, asRecord(ctx.buyer?.brand)?.domain)) block("op10.party", "/proposal/issued_to/advertiser/domain", "The advertiser is not the authenticated brand.");
  const window = asRecord(p.offer_window) ?? {};
  if (window.end === undefined && !asArray(p.line_items).some((li) => asArray(asRecord(li)?.pricing).some((row) => asRecord(row)?.price_valid_until !== undefined))) {
    block("op10.term", "/proposal/offer_window/end", "An AdCP proposal must say when it expires. 1.0 leaves that optional, and this offer states neither an end nor a price_valid_until.");
  }

  const items = asArray(p.line_items).map((item, i) => readLine(asRecord(item) ?? {}, `/proposal/line_items/${i}`));

  function readLine(li: Record<string, unknown>, base: string): Record<string, unknown> {
    const L = "line_items[]";
    /** The chosen ids of a selectable field (3.1). v0.2 executes the seller's base set, so a different choice is refused. */
    const chosen = (key: string): string[] | undefined => {
      const v = li[key], at = `${base}/${key}`;
      if (v === undefined) return [];
      if (typeof v === "string") return [v];
      if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
      const r = asRecord(v);
      const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((y) => typeof y === "string") && new Set(x).size === x.length;
      if (!r || !strings(r.included)) { block("op10.selection", at, "No readable included[]; the seller's base set must be explicit (3.1)."); return undefined; }
      if (r.selected !== undefined && !(strings(r.selected) && sameSet(r.selected, r.included))) {
        block("op10.selection", `${at}/selected`, "The buyer's choice differs from the seller's base set. It can change the price and the product, so v0.2 refuses it."); return undefined;
      }
      const offered = asArray(r.available).map((o) => (typeof o === "string" ? o : asRecord(o)?.id));
      const unknown = r.included.find((id) => offered.filter((o) => o === id).length !== 1);
      if (unknown !== undefined) { block("op10.selection", `${at}/included`, `\`${unknown}\` is not written out once in available[] (2.2).`); return undefined; }
      return r.included;
    };
    const entries = (key: string, ids: string[] | undefined) => asArray(asRecord(li[key])?.available)
      .map((o, i) => [asRecord(o) ?? {}, `${base}/${key}/available/${i}`] as const).filter(([o]) => ids?.includes(String(o.id)));
    /** An optional selectable whose every option is a term v0.2 cannot carry. */
    const noneChosen = (key: string, why: string) => { if (chosen(key)?.length) block("op10.term", `${base}/${key}`, why); };
    const out: Record<string, unknown> = { line_item_id: li.line_item_id, status: li.status, channel: li.channel };

    // Inventory: a property's identity is its domain, because `id` is unique only within one line item.
    const props = chosen("properties");
    const domains: string[] = [];
    for (const [prop, at] of entries("properties", props)) {
      walk(prop, `${L}.properties.available[]`, at);
      if (prop.child_audience === "directed") block("op10.term", `${at}/child_audience`, "A child-directed outlet limits data and creative use, and AdCP would not carry that.");
      const ids = asArray(prop.ids).map((x) => asRecord(x) ?? {});
      if (!ids.length || ids.some((x) => x.type !== "domain" || typeof x.value !== "string")) block("op10.term", `${at}/ids`, "v0.2 executes web properties identified by domain only.");
      else domains.push(...ids.map((x) => `domain:${String(x.value).toLowerCase()}`));
    }
    if (props && !domains.length) block("19", `${base}/properties`, "No property is included.");
    const total = asRecord(li.properties)?.total_count;
    if (total !== undefined) {
      const n = money(total), listed = asArray(asRecord(li.properties)?.available).length;
      if (!n || cmp(n, money(BigInt(listed))!) > 0) block("op10.term", `${base}/properties/total_count`, `The line item runs on more properties than the ${listed} it lists.`);
    }
    out.properties = { available: domains.map((id) => ({ id })), included: domains };

    // Targeting.
    noneChosen("audiences", "Audience targeting has no AdCP mapping in v0.2.");
    const countries = readGeo(li.geo, `${base}/geo`);
    if (countries) out.geo = countries;

    // Creative.
    const formats = chosen("formats");
    if (formats) out.formats = { available: formats, included: formats };
    for (const [i, s] of asArray(li.specs).entries()) {
      const spec = asRecord(s) ?? {};
      if (spec.registry_version !== FORMAT_REGISTRY) block("op10.term", `${base}/specs/${i}/registry_version`, `The format map is reviewed against registry ${FORMAT_REGISTRY} only.`);
    }

    // Price. With the base set there are no option deltas, so the agreed rate is the gross rate.
    const prices = asArray(li.pricing).map((x) => asRecord(x) ?? {});
    out.pricing = prices.map((row, j) => {
      const at = `${base}/pricing/${j}`, gross = money(row.gross_rate);
      const commission = money(row.agency_commission), net = money(row.net_rate);
      if (row.agency_commission !== undefined && !(commission && commission.coef === 0n)) block("op10.term", `${at}/agency_commission`, "A commissionable rate has a different net price, and AdCP would carry only one of them.");
      if (row.net_rate !== undefined && !(net && gross && decEq(net, gross))) block("op10.term", `${at}/net_rate`, "The net rate differs from the gross rate.");
      return {
        cost_method: row.cost_method, gross_rate: row.gross_rate, agreed_rate: row.agreed_rate ?? row.gross_rate, currency: row.currency,
        ...(row.price_valid_until === undefined ? {} : { price_valid_until: row.price_valid_until }),
      };
    });
    const price = prices[0] ?? {};

    // Commitment and flight.
    const c = asRecord(li.commitment) ?? {}, at = `${base}/commitment`, amount = money(c.amount);
    if (c.pricing_id !== undefined && c.pricing_id !== price.pricing_id) block("op10.term", `${at}/pricing_id`, "The commitment names a price the line item does not have (unknown_pricing_id).");
    if (amount) for (const [i, b] of asArray(c.bounds).entries()) checkBound(asRecord(b) ?? {}, amount, price.pricing_id, `${at}/bounds/${i}`);
    const derived = asRecord(c.derived);
    if (derived?.spend !== undefined) {
      const spend = money(derived.spend);
      if (!spend || !amount || !decEq(spend, amount)) block("op10.term", `${at}/derived/spend`, "The derived spend differs from the amount committed.");
    }
    const flight = readFlight(li.flight, `${base}/flight`);
    if (Object.keys(c).some((k) => k !== "bounds")) {
      const key = createHash("sha256").update(JSON.stringify(plain([seller.domain, p.proposal_id, p.version, li.line_item_id, c, flight, domains, formats, countries]))).digest("hex");
      // 1.0 has no commitment key. This one names the commitment in the bridge's records and never leaves them (D-14).
      out.commitment = { basis: c.basis, amount: c.amount, currency: c.currency, flight_start: flight?.start, flight_end: flight?.end, idempotency_key: `op10:${key.slice(0, 48)}` };
    }
    checkAvailability(asRecord(li.availability), amount, money(price.gross_rate), formats, `${base}/availability`);

    // The seller's promise and who counts.
    const delivery = asRecord(li.guarantee)?.delivery_type;
    if (li.guarantee !== undefined && delivery !== "non_guaranteed") block("op10.term", `${base}/guarantee/delivery_type`, "Only non_guaranteed is executable; what the seller owes would be dropped.");
    const counted = chosen("measurement"), invoiced = asRecord(li.measurement)?.invoiced_on;
    if (typeof invoiced !== "string") block("op10.term", `${base}/measurement/invoiced_on`, "Required with a commitment (5.5.6): it says whose count is invoiced.");
    else if (counted && !counted.includes(invoiced)) block("op10.term", `${base}/measurement/invoiced_on`, "Names an option that is not included.");
    for (const [option, oat] of entries("measurement", counted)) {
      walk(option, `${L}.measurement.available[]`, oat);
      if (option.measured_by !== "seller") block("op10.term", `${oat}/measured_by`, "Third-party measurement has no AdCP mapping in v0.2.");
    }
    noneChosen("cancellation_policy", "A right to cancel has no AdCP mapping in v0.2.");
    noneChosen("exclusivity", "Exclusivity has no AdCP mapping in v0.2.");
    noneChosen("reporting", "A promised report has no AdCP mapping in v0.2.");

    // Holds, handoff and billing.
    const hold = asRecord(li.hold);
    if (li.hold !== undefined && !["declined", "expired", "released"].includes(String(hold?.status))) block("49.d", `${base}/hold`, "The source asserts a live hold. A hold needs a backend receipt; the bridge never accepts a self-declared one (D-08).");
    const offered = asRecord(li.hold_terms)?.available;
    if (offered !== undefined) out.hold_status = { hold_available: offered };
    const mechanism = li.transaction_mechanism === undefined ? ["direct_io"] : chosen("transaction_mechanism");
    if (mechanism && !sameSet(mechanism, ["direct_io"])) block("63", `${base}/transaction_mechanism`, "Only direct_io is executable; deals need a deal id and seats (D-11).");
    out.transaction_mechanism = "DIRECT_IO";
    const billing = asRecord(li.billing) ?? {};
    for (const [k, standard] of [["invoice_period", "month"], ["over_delivery", "not_billable"]] as const) {
      if (billing[k] !== undefined && billing[k] !== standard) block("op10.term", `${base}/billing/${k}`, `Only the default \`${standard}\` is executable.`);
    }
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
  }

  function checkBound(b: Record<string, unknown>, amount: Dec, pricingId: unknown, at: string) {
    if (b.unit !== "spend" || (b.per !== undefined && b.per !== "flight") || (b.pricing_id !== undefined && b.pricing_id !== pricingId)) {
      return block("op10.term", at, "Only a spend bound over the flight, on the offered price, can be checked.");
    }
    const limits = (["min", "max", "step"] as const).map((k) => [k, b[k], money(b[k])] as const);
    for (const [k, raw, v] of limits) if (raw !== undefined && !(v && wireExact(v) && (k !== "step" || isPositive(v)))) return block("op10.term", `${at}/${k}`, "Not a usable number.");
    const [min, max, step] = limits.map(([, , v]) => v);
    if ((min && cmp(amount, min) < 0) || (max && cmp(amount, max) > 0)) block("47.a", `${base0(at)}/amount`, "Outside the seller's bounds.");
    // 1.0 does not say whether steps count from zero or from `min`, so the amount must satisfy both.
    if (step && wireExact(amount)) {
      const s = Math.max(amount.scale, min?.scale ?? 0);
      const above: Dec = { kind: "dec", coef: amount.coef * 10n ** BigInt(s - amount.scale) - (min ? min.coef * 10n ** BigInt(s - min.scale) : 0n), scale: s, text: "" };
      if (!isMultiple(amount, step) || !isMultiple(above, step)) block("47.a", `${base0(at)}/amount`, `Not a multiple of the seller's step, ${step.text}.`);
    }
  }

  function checkAvailability(a: Record<string, unknown> | undefined, amount: Dec | undefined, rate: Dec | undefined, formats: string[] | undefined, at: string) {
    if (!a) return;
    if (a.unit !== "impressions") block("op10.term", `${at}/unit`, "Only impressions can be checked against a CPM commitment.");
    if (a.format !== undefined && !(formats && sameSet(formats, [String(a.format)]))) block("op10.term", `${at}/format`, "The stated availability is for another format.");
    if (a.quantity === undefined) return;
    const quantity = money(a.quantity);
    if (!quantity || !wireExact(quantity)) block("op10.term", `${at}/quantity`, "Not a usable number.");
    else if (amount && rate && wireExact(amount) && wireExact(rate) && cmp(times(amount, THOUSAND), times(quantity, rate)) > 0) {
      block("op10.term", `${at}/quantity`, "The commitment buys more impressions than the seller states are available (5.2.3).");
    }
  }

  function readFlight(v: unknown, at: string): { start: unknown; end: unknown } | undefined {
    const f = asRecord(v) ?? {}, allowed = asRecord(f.allowed), value = asRecord(f.value);
    const flight = value ?? allowed;
    if (!allowed || !flight) { block("op10.term", at, "The line item has no readable flight.allowed."); return undefined; }
    for (const k of ["start", "end"] as const) {
      const limit = allowed[k], picked = flight[k];
      if (limit !== undefined && !isInstant(limit)) block("D-10", `${at}/allowed/${k}`, "Not an RFC 3339 instant with offset.");
      else if (isInstant(limit) && isInstant(picked) && (k === "start" ? ms(picked) < ms(limit) : ms(picked) > ms(limit))) block("op10.term", `${at}/value/${k}`, "Outside flight.allowed.");
    }
    return { start: flight.start, end: flight.end };
  }

  /** Countries the ads may run in, or undefined when the line item states no geography. */
  function readGeo(v: unknown, at: string): string[] | undefined {
    if (v === undefined) return undefined;
    const g = asRecord(v) ?? {};
    const list = (x: unknown, where: string): string[] | undefined => {
      const found = asArray(x).map((e) => asRecord(e) ?? {});
      if (!found.length || found.some((e) => e.type !== "country" || !Array.isArray(e.values) || !e.values.length || e.values.some((c) => typeof c !== "string"))) {
        block("op10.term", where, "Only country targeting is executable."); return undefined;
      }
      return [...new Set(found.flatMap((e) => e.values as string[]))].sort();
    };
    const allowed = list(g.allowed, `${at}/allowed`);
    const value = asRecord(g.value);
    if (g.value !== undefined && !value) { block("op10.term", `${at}/value`, "Not readable as { include, exclude }."); return undefined; }
    if (asArray(value?.exclude).length) block("op10.term", `${at}/value/exclude`, "Geographic exclusions have no AdCP mapping in v0.2.");
    // An empty include[] means all of allowed[] (5.3.2); an absent value means the default.
    const picked = value ? (asArray(value.include).length ? list(value.include, `${at}/value/include`) : allowed) : g.default !== undefined ? list(g.default, `${at}/default`) : allowed;
    if (allowed && picked?.some((c) => !allowed.includes(c))) block("op10.term", `${at}/value`, "Outside geo.allowed.");
    return picked;
  }

  const source: Wrapper = {
    profile: PROFILE_ID, selections: {}, line_items: items,
    proposal: {
      proposal_id: p.proposal_id, version: p.version, seller_name: seller.legal_name, type: "custom", status: p.status, description: p.description,
      brief_ref: wrapper.brief_ref,
      ...(sellerId.length === 1 ? { seller_id: sellerId[0] } : {}),
      ...(window.start === undefined ? {} : { valid_from: window.start }), ...(window.end === undefined ? {} : { valid_until: window.end }),
    },
  };
  return { profile_id: PROFILE_ID_V02, wrapper: source, blockers, fields, unreadable: false };
}

/** `/…/commitment/bounds/0` -> `/…/commitment` */
const base0 = (at: string) => at.slice(0, at.lastIndexOf("/bounds/"));
