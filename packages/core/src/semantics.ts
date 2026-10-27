// R8-03: the pinned 3.2.7 schemas state cross-field `x-adcp-validation.verifier_constraints` that JSON Schema does not
// enforce. These checks run at the authoritative-response boundary, before any field is normalized or discarded. The
// terms digest cannot stand in for them: several of these fields are outside the digested terms.
import { asArray, asRecord } from "./report.ts";

/** media-buy-commitment-response.json: the outer media buy is the accepted snapshot's, and bindings are a bijection. */
export function acceptanceBindingIssues(response: Record<string, unknown>): string[] {
  const accepted = asRecord(response.accepted_proposal);
  if (!accepted) return ["semantic.accepted_proposal_missing"];
  const out: string[] = [];
  if (accepted.proposal_status !== "accepted") out.push("semantic.proposal_status");
  if (typeof response.media_buy_id !== "string" || response.media_buy_id !== accepted.media_buy_id) out.push("semantic.media_buy_id");
  if ("purchase_bindings" in response) {
    const purchases = asArray(asRecord(accepted.commercial_terms)?.purchases).map((x) => asRecord(x) ?? {});
    const bindings = asArray(response.purchase_bindings).map((x) => asRecord(x) ?? {});
    const indexes = new Set(bindings.map((b) => b.purchase_index));
    const packages = new Set(bindings.map((b) => b.package_id));
    if (bindings.length !== purchases.length || indexes.size !== bindings.length || packages.size !== bindings.length) out.push("semantic.purchase_bindings");
    else if (bindings.some((b) => typeof b.purchase_index !== "number" || purchases[b.purchase_index]?.product_id !== b.product_id)) out.push("semantic.purchase_bindings");
  }
  return out;
}

/** get-media-buys-response.json `accepted_proposal_binding`: compact fields agree with the nested accepted snapshot. */
export function readBackBindingIssues(buy: Record<string, unknown>): string[] {
  const accepted = asRecord(buy.accepted_proposal);
  if (!accepted) return ["semantic.accepted_proposal_missing"];
  const out: string[] = [];
  if (buy.accepted_proposal_id !== accepted.proposal_id) out.push("semantic.accepted_proposal_id");
  if (buy.accepted_proposal_terms_digest !== accepted.terms_digest) out.push("semantic.accepted_proposal_terms_digest");
  if (typeof buy.media_buy_id !== "string" || buy.media_buy_id !== accepted.media_buy_id) out.push("semantic.media_buy_id");
  if (accepted.proposal_status !== "accepted") out.push("semantic.proposal_status");
  return out;
}
