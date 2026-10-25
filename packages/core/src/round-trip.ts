// Golden fixture -> AdCP draft -> OpenProposal view, compared leaf by leaf.
import type { BridgeContext, Wrapper } from "@nfa-op-adcp/profile";
import { evaluateAdcp, leaves } from "./adcp-to-op.ts";
import { AMBIGUOUS, effective } from "./op-to-adcp.ts";
import { isDec, plain } from "./primitives.ts";
import { asRecord, type BlockingReason, type OpToAdcpReport } from "./report.ts";

/**
 * Every difference a round trip may produce, by pointer prefix, with the rule that causes it. A difference not
 * listed here fails, and so does an entry here that no longer occurs.
 */
export const EXPECTED_LOSS: Record<string, string> = {
  "/proposal/valid_from": "Row 8.a: AdCP has no offer-start field.",
  "/proposal/valid_until": "Rows 8.b/43: a 3.2 draft has one expires_at = earliest of valid_until and price_valid_until, so the offer window narrows to the price clock.",
  "/line_items/0/pricing/0/price_valid_until": "Row 43: a draft AdCP rate holds nothing, so price_valid_until is not projected back from a draft.",
  "/line_items/0/pricing/0/gross_rate": "Row 40: 3.2.7 price_breakdown needs at least one adjustment, so an unadjusted list price is not carried.",
  "/line_items/0/hold_status": "Row 49: a 3.2 draft has no hold; seller hold capability and duration are not on the AdCP proposal.",
  "/line_items/0/commitment_bounds": "Row 47.a: bounds are validated, not projected; AdCP total_budget_guidance is advice, not an envelope.",
  "/line_items/0/properties": "Row 19 / S1: the option space (available[]) is not reconstructable; the included set returns as a bare seller-set value (checked separately).",
  "/line_items/0/formats": "Row 26 / S1: as properties.",
  "/line_items/0/transaction_mechanism": "Row 63 / S1: as properties.",
};
/** Fields the OP view adds that have no source counterpart (bridge-derived, labelled). */
const BRIDGE_ADDED = ["/ext", "/line_items/0/external_references"];
const COLLAPSED = ["properties", "formats", "transaction_mechanism"];

export interface RoundTripResult {
  name: string;
  digest: { stated: unknown; recomputed: string; match: boolean };
  decision: string;
  missing_required: string[];
  blocking_reasons: BlockingReason[];
  fields: { pointer: string; source: unknown; returned: unknown; preserved: boolean; declared_loss: string | null }[];
  undeclared: string[];
  unused_declarations: string[];
  collapsed_checks: { field: string; source_included: unknown; returned: unknown; equal: boolean }[];
  op_view: Record<string, unknown>;
}

const under = (p: string, prefix: string) => p === prefix || p.startsWith(prefix + "/");

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  const num = (v: unknown) => (isDec(v) ? Number(v.text) : typeof v === "number" ? v : undefined);
  const na = num(a), nb = num(b);
  if (na !== undefined || nb !== undefined) return na !== undefined && nb !== undefined && na === nb;
  return a === b;
}

export function roundTrip(golden: Wrapper, goldenReport: OpToAdcpReport, ctx: BridgeContext): RoundTripResult {
  if (!goldenReport.projection || !goldenReport.bridge_record) throw new Error("round trip needs a supported projection");
  const rec = goldenReport.bridge_record;
  const back = evaluateAdcp("round trip: golden -> AdCP -> OP", structuredClone(goldenReport.projection), { ...ctx, bridge_records: { [rec.adcp_proposal_id]: rec } }, "fixture", "fixture://seller/mcp");
  const src = { proposal: golden.proposal, line_items: golden.line_items };
  const out = { proposal: back.op_view.proposal, line_items: back.op_view.line_items };
  const s = new Map(leaves(src)), o = new Map(leaves(out));
  const results: RoundTripResult["fields"] = [];
  const undeclared: string[] = [];
  const used = new Set<string>();
  for (const p of [...new Set([...s.keys(), ...o.keys()])].sort()) {
    if (BRIDGE_ADDED.some((b) => under(p, b)) && !s.has(p)) continue;
    const ok = s.has(p) && o.has(p) && same(s.get(p), o.get(p));
    const declared = Object.keys(EXPECTED_LOSS).find((k) => under(p, k));
    if (!ok) {
      if (declared) used.add(declared);
      else undeclared.push(p);
    }
    results.push({ pointer: p, source: plain(s.get(p)) ?? null, returned: plain(o.get(p)) ?? null, preserved: ok, declared_loss: ok ? null : declared ? (EXPECTED_LOSS[declared] ?? null) : "UNDECLARED LOSS" });
  }
  const gli = asRecord(golden.line_items?.[0]) ?? {};
  const bli = asRecord((back.op_view.line_items as unknown[])[0]) ?? {};
  const collapsed = COLLAPSED.map((k) => {
    const want = effective(gli[k]);
    const got = Array.isArray(bli[k]) ? [...(bli[k] as unknown[])].map(String).sort() : [];
    return { field: k, source_included: want === AMBIGUOUS ? "ambiguous" : want, returned: got, equal: want !== AMBIGUOUS && JSON.stringify(want) === JSON.stringify(got) };
  });
  return {
    name: back.name, digest: back.digest, decision: back.decision, missing_required: back.missing_required, blocking_reasons: back.blocking_reasons,
    fields: results, undeclared, unused_declarations: Object.keys(EXPECTED_LOSS).filter((k) => !used.has(k)).sort(),
    collapsed_checks: collapsed, op_view: back.op_view,
  };
}
