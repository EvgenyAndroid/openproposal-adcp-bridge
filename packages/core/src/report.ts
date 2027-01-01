// Report shapes shared by both directions. Bridge diagnostics, never AdCP wire errors (D-16).
import type { BridgeRecord } from "@nfa-op-adcp/profile";

export type Evidence = "fixture" | "upstream_example" | "upstream_local" | "partner_sandbox" | "production";
export type Verdict = "mapped" | "extension" | "preserved" | "lost" | "withheld" | "blocked";

export interface BlockingReason {
  rule: string;
  pointer: string;
  reason: string;
}

export interface FieldRecord {
  rule: string;
  pointer: string;
  classification: string;
  adcp_target?: string | null;
  verdict: Verdict;
  value: unknown;
  reason: string | null;
}

export interface OpToAdcpReport {
  name: string;
  direction: "op_to_adcp";
  /** Absent: profile v0.1. */
  profile_id?: string;
  evidence: Evidence;
  decision: "supported" | "unsupported";
  dispatched: false;
  blocking_reasons: BlockingReason[];
  fields: FieldRecord[];
  projection: Record<string, unknown> | null;
  bridge_record: BridgeRecord | null;
  schema_errors?: string[];
}

export interface AdcpToOpReport {
  name: string;
  direction: "adcp_to_op";
  /** Absent: profile v0.1. */
  profile_id?: string;
  evidence: Evidence;
  decision: "supported" | "inspection_only";
  dispatched: false;
  digest: { stated: unknown; recomputed: string; match: boolean };
  missing_required: string[];
  blocking_reasons: BlockingReason[];
  warnings: string[];
  fields: FieldRecord[];
  op_view: Record<string, unknown>;
  schema_errors?: string[];
}

export function dedupe(blockers: BlockingReason[]): BlockingReason[] {
  const seen = new Set<string>();
  return blockers.filter((b) => {
    const k = `${b.rule}\u0000${b.pointer}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) && (v as { kind?: unknown }).kind !== "dec"
    ? (v as Record<string, unknown>)
    : undefined;

export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
