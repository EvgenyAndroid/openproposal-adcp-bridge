// How the core enforces each field-policy rule that has an execution effect (anything other than `preserve`).
// tests/core/rules.test.ts fails if a manifest rule is missing here, or if a listed check id is not a literal in
// op-to-adcp.ts.
import type { Manifest } from "@nfa-op-adcp/profile";

/** Rules checked directly in evaluateOp under their own id (OpenProposal -> AdCP). */
export const ENFORCED: Record<string, string> = {
  "1": "proposal_id present", "2": "version is a positive integer", "3": "seller_id present and in identity_map",
  "5": "type is custom (U-19)", "6": "proposal status is a live offer (D-07)", "8.a": "offer already valid", "8.b": "offer not expired; window ordered",
  "9": "brief text supplied for brief_ref", "11": "description present, at most 2000 characters", "16": "line_item_id present",
  "17": "line status is a live offer", "18": "channel is display", "19": "one product enforces every composition term (D-12)",
  "26": "formats enforced and mapped", "37": "frequency_cap blocks", "38.a": "exactly one pricing row", "39": "cost_method CPM",
  "40": "gross_rate equals agreed_rate", "41": "agreed_rate positive, seller-provided", "43": "price_valid_until an instant, not lapsed",
  "44": "currency ISO-4217; commitment currency equal", "47.a": "amount within commitment_bounds", "47.b": "units bounds block",
  "48.a": "basis spend", "48.b": "amount positive number", "48.d": "flight_start instant", "48.e": "flight_end instant, ordered, not ended",
  "48.g": "idempotency_key present", "49.a": "hold_available needs a seller that lists refine_proposals (3.2 finalize is the inventory hold)", "49.b": "requested hold with duration blocks", "49.c": "known hold scope",
  "49.d": "self-declared hold blocks", "49.e": "hold expiry only with a granted hold", "50": "amount at least min_spend",
  "51": "cancellation_policy blocks", "52": "exclusivity blocks", "53": "creative_policy blocks", "54": "committed_metrics block",
  "55": "measurement_source blocks", "56": "shortfall_remedy blocks", "57": "reporting blocks", "58": "gated visibility needs authentication",
  "59": "required_credentials block", "60": "account in eligible_bidders", "61": "terms acceptance blocks", "63": "only DIRECT_IO",
  "66.a": "seat_required blocks", "70": "billing blocks",
};

/** Rules enforced by another check; the target id must be a literal check id in op-to-adcp.ts. */
export const DELEGATED: Record<string, { via: string; why: string }> = {
  "21": { via: "19", why: "environments must be enforced by the matched product" },
  "22": { via: "19", why: "audiences must be enforced by the matched product" },
  "24": { via: "19", why: "activation_route must be enforced by the matched product" },
  "33": { via: "19", why: "production must be enforced by the matched product" },
  "34": { via: "19", why: "geo bare value must be enforced by the matched product; bounds-only blocks as S2" },
  "35": { via: "19", why: "device, as geo" },
  "36": { via: "19", why: "daypart, as geo" },
  "38.b": { via: "19", why: "pricing_option_id comes only from the matched product" },
  "38.c": { via: "39", why: "leaf rows 39-45 carry their own checks" },
  "48.c": { via: "44", why: "commitment currency checked with pricing currency" },
  "25.d": { via: "25", why: "buyer segments block" },
  "25.e": { via: "25", why: "buyer suppression list blocks" },
  "30.a": { via: "30", why: "assets block" },
  "30.b": { via: "30", why: "assets (with any approval_status) block" },
  "66.c": { via: "66", why: "buyer seat identity blocks" },
  "66.d": { via: "66", why: "buyer seat identity blocks" },
  "66.e": { via: "66", why: "buyer seat identity blocks" },
};

/** Rules enforced at Bridge API ingress, where the submitting principal's role is known; the id is a literal in bridge-api.ts. */
export const INGRESS: Record<string, string> = {
  "42": "reject_input: only a seller principal may submit seller_rate; it is also withheld from every projection (D-17)",
  "45": "reject_input: only a seller principal may submit floor; it is also withheld from every projection (D-17)",
};

/** Rules the pure core cannot enforce yet, with the phase that adds the missing context. Empty since Phase 3. */
export const DEFERRED: Record<string, string> = {};

/** Manifest rules with an execution effect that are neither enforced, delegated nor deferred. */
export function enforcementGaps(m: Manifest): string[] {
  const gaps: string[] = [];
  for (const r of m.rows) {
    const units = r.leaves.length ? r.leaves.map((l) => [l.rule_id, l.execution_effect] as const) : [[String(r.row), r.execution_effect] as const];
    for (const [id, effect] of units) {
      if (effect === "preserve" || effect === "see leaves") continue;
      if (!(id in ENFORCED) && !(id in DELEGATED) && !(id in INGRESS) && !(id in DEFERRED)) gaps.push(id);
    }
  }
  return gaps;
}
