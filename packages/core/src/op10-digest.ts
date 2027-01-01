// OpenProposal 1.0 record_digest (section 4.1.5): what a commitment, an acceptance or a hold is bound to. Pure.
import { createHash } from "node:crypto";
import { jcs } from "./primitives.ts";
import { asArray, asRecord } from "./report.ts";

/** The paths 1.0 removes from the binding record, and no others. tests/core/op10-write.test.ts checks them against the specification. */
export const DIGEST_EXCLUDED = [
  "$.version", "$.status", "$.assent", "$.negotiation_history", "$.case_studies",
  "$.line_items[*].status", "$.line_items[*].hold", "$.line_items[*].availability", "$.line_items[*].assets", "$.line_items[*].external_references",
  "$.line_items[*].pricing[*].min_rate", "$.line_items[*].*.addressable_scale", "$.line_items[*].*.audience_metrics",
  "$.line_items[*].*.buyer_supplied.segments", "$.line_items[*].*.buyer_supplied.suppression_list",
  "$.line_items[*].linear_tv.rotation", "$.line_items[*].ooh.frames", "$.line_items[*].print.material_reference",
] as const;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && (v as { kind?: unknown }).kind !== "dec";

/** A copy of `value` without what `steps` selects. `*` selects every member or element (RFC 9535). */
function without(value: unknown, steps: string[]): unknown {
  const [step, ...rest] = steps;
  const visit = (v: unknown) => without(v, rest);
  if (Array.isArray(value)) return step === "*" ? (rest.length ? value.map(visit) : []) : value;
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (step !== "*" && step !== k ? [[k, v]] : rest.length ? [[k, visit(v)]] : [])));
}

/** The proposal with the buyer's writes applied, holding only these line items, less the excluded paths. */
export function bindingRecord(proposal: Record<string, unknown>, lineItemIds: readonly string[]): Record<string, unknown> {
  const items = asArray(proposal.line_items).filter((li) => lineItemIds.includes(String(asRecord(li)?.line_item_id)));
  if (!lineItemIds.length || items.length !== new Set(lineItemIds).size) throw new Error("The binding record needs each named line item exactly once.");
  return DIGEST_EXCLUDED.reduce<unknown>((doc, path) => without(doc, path.slice(2).replaceAll("[*]", ".*").split(".")), { ...proposal, line_items: items }) as Record<string, unknown>;
}

/** `sha256:` and 64 lower-case hex digits. Throws when a number does not survive RFC 8785 exactly. */
export function recordDigest(proposal: Record<string, unknown>, lineItemIds: readonly string[]): string {
  return `sha256:${createHash("sha256").update(jcs(bindingRecord(proposal, lineItemIds)), "utf8").digest("hex")}`;
}
