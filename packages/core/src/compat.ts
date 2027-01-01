// The compatibility report (CLAUDE_BUILD_PROMPT §4): one shape for both directions and every operation. Bridge
// diagnostics only: codes live in the `bridge.*` namespace and are never serialized as AdCP wire errors (D-16).
import { manifest, PROFILE_ID, type BridgeContext } from "@nfa-op-adcp/profile";
import { provenance, type SourceArtifact } from "./artifact.ts";
import { sourcePointer } from "./op10.ts";
import { termsDigest } from "./primitives.ts";
import { asArray, asRecord, type AdcpToOpReport, type BlockingReason, type Evidence, type FieldRecord, type OpToAdcpReport } from "./report.ts";

export type Decision = "supported" | "supported_with_declared_extension" | "unsupported";
export type Operation = "inspect" | "project" | "request_proposals" | "refine_proposals" | "accept_proposal" | "decline_proposals";

export interface Guarantee {
  id: string;
  description: string;
  pointers: string[];
}

export interface CodedReason extends BlockingReason {
  code: string;
  resolution: string;
}

export interface AuthoritativeCall {
  call: string;
  target: string;
  why: string;
}

export interface CompatibilityReport {
  report_version: "0.1.0";
  decision: Decision;
  profile_id: string;
  profile_version: string;
  mapping_version: string;
  direction: "op_to_adcp" | "adcp_to_op";
  operation: Operation;
  evidence: Evidence;
  source_commit: string | null;
  connector_revision: string | null;
  source_artifact_id: string | null;
  source_hash: string | null;
  source: ReturnType<typeof provenance> | null;
  field_mappings: FieldRecord[];
  declared_extensions: string[];
  guarantees_preserved: Guarantee[];
  guarantees_missing: Guarantee[];
  blocking_reasons: CodedReason[];
  required_authoritative_calls: AuthoritativeCall[];
  dispatched: false;
  /** Local pre-dispatch discriminator for a refused mutating operation. Never an AdCP error code (D-16). */
  pre_dispatch_result: "PRE_MUTATION_UNSUPPORTED" | null;
  projection: Record<string, unknown> | null;
  projection_label: "executable" | "inspection_only" | null;
}

/** Blocking rule -> bridge diagnostic code and the evidence or configuration that would resolve it. */
const CODES: [RegExp, string, string][] = [
  [/^D-04$/, "bridge.wrapper_invalid", "Fix the wrapper so it validates against the profile's wrapper schema."],
  [/^ingest\./, "bridge.artifact_rejected", "Supply a UTF-8 YAML or JSON artifact within the limits, with retrieval provenance."],
  [/^(S1|S2|19|21|22|24|33|34|35|36)$/, "bridge.composition_unenforced", "Select the seller's declared default, or configure a product that enforces every composition and targeting term exactly."],
  [/^26$/, "bridge.format_unmapped", "Configure the format option mapping and a product that enforces the included formats."],
  [/^18$/, "bridge.channel_unsupported", "v0.1 executes display only; provide product catalog context for the purchase."],
  [/^(6|17|8\.a|8\.b|43|D-07)$/, "bridge.not_live", "Use a live offer: published or under review, inside its validity window and price clock, not expired; acceptance needs seller evidence."],
  [/^(D-10|48\.d|48\.e)$/, "bridge.time_invalid", "Supply RFC 3339 instants with an explicit offset, ordered, inside the MediaBuy window and not yet ended."],
  [/^(3|D-06|9|58|59|60)$/, "bridge.authority_missing", "Configure the seller identity mapping, the authenticated brand and account, the authorized brief text, and an eligible buyer identity."],
  [/^(1|2|11|16|48\.g|N-OP6|48)$/, "bridge.required_field_missing", "Supply the required field named in the pointer."],
  [/^(38\.a|39|40|41|44|47\.a|47\.b|48\.a|48\.b|50)$/, "bridge.commercial_terms_unsupported", "v0.1 executes one positive fixed CPM row in one currency, a spend commitment inside the seller's bounds and minimum spend, and no fees."],
  [/^49\./, "bridge.hold_unsupported", "Holds come only from a seller's backend receipt; do not assert or request a hold in the source artifact."],
  [/^(25|30|37|51|52|53|54|55|56|57|61|63|66|66\.a|70|adcp-only)$/, "bridge.binding_term_unsupported", "Remove the binding term or wait for a profile that maps it; v0.1 refuses rather than drops it."],
  [/^op10\.version$/, "bridge.profile_mismatch", "Send the OpenProposal 1.0 document under profile nfa-op-adcp/fixed-cpm-v0.2, with the document as published under `proposal`."],
  [/^op10\.party$/, "bridge.authority_missing", "Use a proposal the seller issued to the authenticated buyer for the authenticated brand."],
  [/^op10\.selection$/, "bridge.composition_unenforced", "Choose the seller's base set, written out in available[]."],
  [/^op10\.term$/, "bridge.binding_term_unsupported", "Ask the seller for an offer without this term, or wait for a profile that maps it; v0.2 refuses rather than drops it."],
  [/^S3$/, "bridge.reference_unresolved", "Resolve every catalog_ref under the fetch policy before conversion."],
  [/^(S4|5|U-16)$/, "bridge.scope_unsupported", "v0.1 executes one custom proposal with one line item and one purchase for a new media buy."],
  [/^intent\.not_met$/, "bridge.intent_not_met", "Revise to the client's commitment first, or send a commitment the seller's current snapshot already meets."],
  [/^D-05$/, "bridge.money_inexact", "Send an amount or rate that a JSON number carries exactly; the bridge refuses rather than rounds (D-05)."],
  [/^N-01$/, "bridge.digest_mismatch", "The stated terms_digest does not match the commercial terms; obtain the seller's authoritative snapshot again."],
  [/^completeness$/, "bridge.projection_incomplete", "Supply the missing authoritative source for the field: catalog context, seller identity or the bridge's own request record."],
  [/^capability\./, "bridge.capability_missing", "The seller must declare the capability before the bridge sends this operation."],
];
const DEFAULT_CODE = "bridge.unsupported_semantics";

export function codeFor(rule: string): { code: string; resolution: string } {
  const hit = CODES.find(([re]) => re.test(rule));
  return hit ? { code: hit[1], resolution: hit[2] } : { code: DEFAULT_CODE, resolution: "See the field policy rule named in `rule`." };
}

const g = (id: string, description: string, pointers: string[] = []): Guarantee => ({ id, description, pointers });

function opToAdcpGuarantees(src: { proposal: Record<string, unknown>; line_item: Record<string, unknown> }, p: Record<string, any>) {
  const preserved: Guarantee[] = [], missing: Guarantee[] = [];
  const li = src.line_item, price = asRecord(asArray(li.pricing)[0]) ?? {}, c = asRecord(li.commitment) ?? {};
  const terms = p.commercial_terms, pur = terms.purchases[0], pricing = pur.pricing;
  preserved.push(g("price.fixed_cpm", "The agreed CPM is the purchase's fixed price, exactly.", ["/line_items/0/pricing/0/agreed_rate"]));
  preserved.push(g("price.currency", "One currency across price and budget; no FX.", ["/line_items/0/pricing/0/currency", "/line_items/0/commitment/currency"]));
  if (terms.total_budget && pricing) preserved.push(g("budget.total", "The commitment amount is the total budget, exactly.", ["/line_items/0/commitment/amount"]));
  if (pur.start_time === c.flight_start && pur.end_time === c.flight_end) preserved.push(g("flight.exact", "The flight instants are carried unchanged.", ["/line_items/0/commitment/flight_start", "/line_items/0/commitment/flight_end"]));
  if (termsDigest(terms) === p.terms_digest) preserved.push(g("terms.digest", "terms_digest recomputes over the projected commercial_terms (RFC 8785)."));
  preserved.push(g("composition.enforced", "Every composition and targeting term is enforced by the configured product.", [`product:${String(pur.product_id)}`]));
  preserved.push(g("identity.verified", "Seller, brand and pricing option come from verified context, not from the artifact."));
  if ("seller_rate" in price || "floor" in price) preserved.push(g("confidential.withheld", "seller_rate and floor are withheld from the projection.", ["/line_items/0/pricing/0"]));
  if ("gross_rate" in price) missing.push(g("price.list_rate", "gross_rate is not carried: 3.2.12 price_breakdown needs at least one adjustment (row 40).", ["/line_items/0/pricing/0/gross_rate"]));
  if ("valid_from" in src.proposal) missing.push(g("offer.window_start", "AdCP has no offer-start field (row 8.a).", ["/proposal/valid_from"]));
  if (src.proposal.valid_until && p.expires_at !== src.proposal.valid_until) missing.push(g("offer.window_end", `The offer window end is narrowed to the earliest clock, ${String(p.expires_at)} (rows 8.b, 43).`, ["/proposal/valid_until"]));
  if ("commitment_bounds" in li) missing.push(g("commitment.envelope", "commitment_bounds are validated, not carried; AdCP has no commitment envelope (row 47.a).", ["/line_items/0/commitment_bounds"]));
  const optionSpace = Object.entries(li).filter(([, v]) => {
    const r = asRecord(v);
    return r && Array.isArray(r.available) && Array.isArray(r.included) && r.available.length > r.included.length;
  }).map(([k]) => `/line_items/0/${k}`);
  if (optionSpace.length) missing.push(g("option_space", "Options beyond the included defaults are not offered on the AdCP side (S1).", optionSpace));
  if ("hold_status" in li) missing.push(g("hold.capability", "A 3.2 draft carries no hold capability or duration (row 49).", ["/line_items/0/hold_status"]));
  return { preserved, missing };
}

function adcpToOpGuarantees(view: Record<string, any>, digestOk: boolean) {
  const preserved: Guarantee[] = [], missing: Guarantee[] = [];
  if (digestOk) preserved.push(g("terms.digest", "The stated terms_digest matches the commercial terms (RFC 8785)."));
  const li = view.line_items?.[0] ?? {};
  if (li.pricing?.[0]?.agreed_rate !== undefined) preserved.push(g("price.fixed_cpm", "The fixed price is the agreed rate, exactly.", ["/line_items/0/pricing/0/agreed_rate"]));
  if (li.commitment?.flight_start) preserved.push(g("flight.exact", "The purchase's own flight is the line item's flight.", ["/line_items/0/commitment/flight_start", "/line_items/0/commitment/flight_end"]));
  if (li.hold_status?.state === "held") preserved.push(g("hold.inventory", "A 3.2 committed proposal is an inventory hold; the hold expiry is the seller's.", ["/line_items/0/hold_status"]));
  missing.push(g("identity.brand", "OpenProposal has no brand field; the AdCP brand is not represented.", ["/commercial_terms/brand"]));
  missing.push(g("option_space", "A single AdCP snapshot does not define a seller-approved option space; terms are bare values."));
  if (view.ext?.nfa_op_adcp?.total_budget_guidance) missing.push(g("budget.guidance", "total_budget_guidance is advice; it stays in ext and never becomes commitment_bounds.", ["/total_budget_guidance"]));
  return { preserved, missing };
}

/** The same guarantees for a 1.0 view (D-73), at 1.0 places. */
function adcpToOp10Guarantees(view: Record<string, any>, digestOk: boolean) {
  const preserved: Guarantee[] = [], li = view.proposal?.line_items?.[0] ?? {}, at = "/proposal/line_items/0";
  if (digestOk) preserved.push(g("terms.digest", "The stated terms_digest matches the commercial terms (RFC 8785)."));
  if (li.pricing?.[0]?.gross_rate !== undefined) preserved.push(g("price.fixed_cpm", "The fixed price is the gross rate, exactly.", [`${at}/pricing/0/gross_rate`]));
  if (li.flight) preserved.push(g("flight.exact", "The purchase's own flight is the line item's flight.", [`${at}/flight`]));
  if (li.hold?.status === "held") preserved.push(g("hold.inventory", "A 3.2 committed proposal is an inventory hold; the hold expiry is the seller's.", [`${at}/hold`]));
  if (view.proposal?.assent) preserved.push(g("assent.recorded", "The buyer's digest and the seller's acceptance name the same version.", ["/proposal/assent"]));
  const missing = [g("option_space", "A single AdCP snapshot does not define a seller-approved option space; only what it states is offered.")];
  if (view.ext?.nfa_op_adcp?.total_budget_guidance) missing.push(g("budget.guidance", "total_budget_guidance is advice; it stays in ext and never becomes commitment.bounds.", ["/total_budget_guidance"]));
  return { preserved, missing };
}

const extensionPointers = (v: unknown, prefix = ""): string[] => {
  const r = asRecord(v);
  if (!r) return Array.isArray(v) ? v.flatMap((x, i) => extensionPointers(x, `${prefix}/${i}`)) : [];
  return Object.entries(r).flatMap(([k, x]) => (k === "ext" && asRecord(x)?.nfa_op_adcp ? [`${prefix}/ext/nfa_op_adcp`] : extensionPointers(x, `${prefix}/${k}`)));
};

export interface CompatOptions {
  operation?: Operation;
  artifact?: SourceArtifact;
  ctx: BridgeContext;
  /** For op_to_adcp guarantees: the evaluated wrapper's proposal and first line item. */
  source?: { proposal: Record<string, unknown>; line_item: Record<string, unknown> };
}

export function compatibilityReport(evaluation: OpToAdcpReport | AdcpToOpReport, opts: CompatOptions): CompatibilityReport {
  const profileId = evaluation.profile_id ?? PROFILE_ID;
  const blockers = evaluation.blocking_reasons.map((b) => ({ ...b, ...codeFor(b.rule) }));
  const operation = opts.operation ?? "project";
  const isOp = evaluation.direction === "op_to_adcp";
  const projection = isOp ? evaluation.projection : evaluation.op_view;
  const executable = blockers.length === 0;
  const extensions = projection ? extensionPointers(projection) : [];
  let guarantees = { preserved: [] as Guarantee[], missing: [] as Guarantee[] };
  if (isOp && executable && projection && opts.source) guarantees = opToAdcpGuarantees(opts.source, projection);
  if (!isOp) guarantees = profileId === PROFILE_ID ? adcpToOpGuarantees(evaluation.op_view as Record<string, any>, evaluation.digest.match) : adcpToOp10Guarantees(evaluation.op_view as Record<string, any>, evaluation.digest.match);

  if (isOp && profileId !== PROFILE_ID) {
    const at = (x: Guarantee) => ({ ...x, pointers: x.pointers.map((ptr) => sourcePointer(profileId, ptr)) });
    const lost = evaluation.fields.filter((f) => f.verdict === "lost").map((f) => f.pointer);
    guarantees = { preserved: guarantees.preserved.map(at), missing: guarantees.missing.map(at) };
    if (executable && lost.length) guarantees.missing.push(g("hold.terms", "AdCP 3.2 sets a hold's length when the seller commits; these hold terms are not carried.", lost));
    if (executable) guarantees.missing.push(g("billing.default", "1.0 invoices by calendar month and never above the amount committed (5.6.4). AdCP carries neither rule; the seller applies them."));
  }

  const calls: AuthoritativeCall[] = [];
  if (isOp && executable) {
    calls.push({ call: "seller authorization", target: `connector for ${String(opts.source?.proposal.seller_id ?? "the seller")}`, why: "Direction A: the bridge may issue this proposal only as the seller's configured, authorized agent." });
  }
  if (!isOp) {
    const view = evaluation.op_view as Record<string, any>;
    if (view.ext?.nfa_op_adcp?.adcp_status === "accepted" && view.proposal?.status !== "agreed") {
      calls.push({ call: "get_media_buys", target: "seller endpoint", why: "Confirm the accepted snapshot (media_buy_id, accepted_at) before projecting agreement (D-07, D-15)." });
    }
  }
  const prov = opts.artifact ? provenance(opts.artifact) : null;
  const profileVersion = profileId.split("-v").pop() ?? "";
  return {
    report_version: "0.1.0",
    decision: !executable ? "unsupported" : extensions.length ? "supported_with_declared_extension" : "supported",
    profile_id: profileId,
    profile_version: profileVersion,
    mapping_version: manifest.manifest_version,
    direction: evaluation.direction,
    operation,
    evidence: evaluation.evidence,
    source_commit: prov?.commit ?? null,
    connector_revision: opts.ctx.connector_revision ?? null,
    source_artifact_id: prov?.artifact_id ?? null,
    source_hash: prov?.sha256 ?? null,
    source: prov,
    field_mappings: evaluation.fields,
    declared_extensions: extensions,
    guarantees_preserved: guarantees.preserved,
    guarantees_missing: guarantees.missing,
    blocking_reasons: blockers,
    required_authoritative_calls: calls,
    dispatched: false,
    pre_dispatch_result: !executable && operation !== "inspect" && operation !== "project" ? "PRE_MUTATION_UNSUPPORTED" : null,
    projection: projection ?? null,
    projection_label: projection ? (executable ? "executable" : "inspection_only") : null,
  };
}
