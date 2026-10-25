// Gateway state behind one interface. Phase 2 ships only MemoryStore: NOT durable, per process, a declared local-demo
// limit (DECISIONS D-26). Phase 3 replaces it with PostgreSQL or PGlite behind the same interface, with the outbox.
import type { CompatibilityReport, SourceArtifact } from "@nfa-op-adcp/core";
import type { Wrapper } from "@nfa-op-adcp/profile";

export type OperationStatus = "CONFIRMED" | "REJECTED_PRE_DISPATCH" | "REJECTED_BY_UPSTREAM" | "SUCCESSOR_REJECTED" | "OUTCOME_UNKNOWN";

/** What a dispatched command must satisfy, kept so a reconciliation applies the same checks. */
export interface PostConditionRecord { id: string; pointer: string; expected: unknown; why: string }

export interface OperationRecord {
  operation_id: string;
  bridge_proposal_id: string | null;
  principal: string;
  command: string;
  /** The AdCP tool dispatched, if any. */
  tool: string | null;
  status: OperationStatus;
  dispatched: boolean;
  evidence: "fixture";
  request: Record<string, unknown> | null;
  response: Record<string, unknown> | null;
  report: CompatibilityReport | null;
  post_conditions: PostConditionRecord[];
  /** terms_digest of the snapshot the command acted on (finalize must keep it). */
  source_digest: string | null;
  post_condition_failures: string[];
  /** Set on an OUTCOME_UNKNOWN operation once reconciled, and on the reconciling operation. */
  reconciled_by?: string;
  reconciles?: string;
  at: string;
}

export interface BridgeProposalRecord {
  bridge_proposal_id: string;
  principal: string;
  artifact_id: string;
  seller_id: string;
  wrapper: Wrapper;
  /** Optimistic-concurrency revision; every confirmed change increments it. */
  revision: number;
  /** The seller's AdCP snapshots, oldest first; never rewritten. */
  snapshots: Record<string, unknown>[];
  current_proposal_id: string;
  state: "draft" | "committed" | "accepted" | "declined";
  operations: string[];
  /** An operation whose outcome is unknown; further commands are blocked until it is reconciled (D-15). */
  pending_unknown?: string;
}

export interface IdempotencyEntry {
  fingerprint: string;
  status: number;
  body: unknown;
}

export interface Store {
  readonly durable: boolean;
  putArtifact(a: SourceArtifact, parsed: unknown): void;
  getArtifact(id: string): { artifact: SourceArtifact; parsed: unknown } | undefined;
  putProposal(p: BridgeProposalRecord): void;
  getProposal(id: string): BridgeProposalRecord | undefined;
  /** Compare-and-swap on revision; returns false if another change won. */
  replaceProposal(p: BridgeProposalRecord, expectedRevision: number): boolean;
  putOperation(o: OperationRecord): void;
  getOperation(id: string): OperationRecord | undefined;
  getIdempotency(scope: string): IdempotencyEntry | undefined;
  putIdempotency(scope: string, e: IdempotencyEntry): void;
}

export class MemoryStore implements Store {
  readonly durable = false;
  private readonly artifacts = new Map<string, { artifact: SourceArtifact; parsed: unknown }>();
  private readonly proposals = new Map<string, BridgeProposalRecord>();
  private readonly operations = new Map<string, OperationRecord>();
  private readonly idem = new Map<string, IdempotencyEntry>();
  putArtifact(a: SourceArtifact, parsed: unknown) { this.artifacts.set(a.artifact_id, { artifact: a, parsed }); }
  getArtifact(id: string) { return this.artifacts.get(id); }
  putProposal(p: BridgeProposalRecord) { this.proposals.set(p.bridge_proposal_id, structuredClone(p)); }
  getProposal(id: string) { const p = this.proposals.get(id); return p ? structuredClone(p) : undefined; }
  replaceProposal(p: BridgeProposalRecord, expectedRevision: number) {
    const cur = this.proposals.get(p.bridge_proposal_id);
    if (!cur || cur.revision !== expectedRevision) return false;
    this.proposals.set(p.bridge_proposal_id, structuredClone(p));
    return true;
  }
  putOperation(o: OperationRecord) { this.operations.set(o.operation_id, structuredClone(o)); }
  getOperation(id: string) { const o = this.operations.get(id); return o ? structuredClone(o) : undefined; }
  getIdempotency(scope: string) { return this.idem.get(scope); }
  putIdempotency(scope: string, e: IdempotencyEntry) { this.idem.set(scope, e); }
}
