// Gateway state behind one async interface (build prompt §7). PgStore is durable: PostgreSQL via PGlite (WASM, a local
// data directory, no server and no Docker), tenant-scoped tables, compare-and-swap revisions, and the operation intent
// plus its outbox row written in one transaction before any network dispatch. MemoryStore implements the same contract
// for unit tests only (not durable).
import { PGlite } from "@electric-sql/pglite";
import { ingestArtifact, type ArtifactSource, type CompatibilityReport, type SourceArtifact } from "@nfa-op-adcp/core";

export type OperationStatus =
  | "DISPATCH_PENDING" | "DISPATCHED" | "CONFIRMED" | "REJECTED_PRE_DISPATCH" | "REJECTED_BY_UPSTREAM" | "SUCCESSOR_REJECTED"
  | "OUTCOME_UNKNOWN" | "RECONCILING" | "MANUAL_REVIEW_REQUIRED" | "RESOLVED_BY_OPERATOR";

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
  /** Binding term pointers this operation's ingress verifies itself (the IAB facade's contracted impressions). */
  profile_allow?: string[];
  /** terms_digest of the snapshot the command acted on (finalize must keep it). */
  source_digest: string | null;
  post_condition_failures: string[];
  /** Asynchronous seller task, if the seller answered `submitted`. */
  task_id?: string;
  /** Reconciliation trail: strategies tried and what each established. */
  reconciliation?: { at: string; strategy: string; result: string }[];
  reconciled_by?: string;
  reconciles?: string;
  at: string;
}

export interface BridgeProposalRecord {
  bridge_proposal_id: string;
  principal: string;
  artifact_id: string;
  seller_id: string;
  /** Optimistic-concurrency revision; every confirmed change increments it. */
  revision: number;
  /** The seller's AdCP snapshots, oldest first; never rewritten. */
  snapshots: Record<string, unknown>[];
  current_proposal_id: string;
  state: "draft" | "committed" | "accepted" | "declined";
  operations: string[];
  /** An operation in flight or with an unknown outcome; other commands are blocked until it settles (D-15). */
  pending_operation?: string;
  /** The authorized brief text the proposal was created with, so later commands re-run the same policy gate (R3-01). */
  brief?: string;
  /** The client's commitment as post-conditions, checked at finalize and accept (R2-02). */
  intent?: PostConditionRecord[];
  /** 1.0 artifacts: what the buyer committed to, recorded with the accept intent before anything is sent (D-73). */
  op10_commitment?: { proposal_id: string; version: number; record_digest: string; at: string };
  /** Ingress-specific state (the IAB facade keeps its quote and deal here). */
  ext?: Record<string, unknown>;
  /**
   * D-61: the connector terms the negotiation started under, recorded once at creation. Every later step, recovery,
   * read-back, view and replay of this proposal is evaluated under these, not the live connector configuration. The
   * product catalog and the seller's replay TTL are not part of them and stay live (D-63).
   * Absent only on records written before D-61, which fall back to the live configuration.
   */
  connector?: ConnectorTerms;
}

/** D-61: the parts of the connector configuration that decide what a seller snapshot may contain. */
export interface ConnectorTerms {
  /** null when the connector named no revision (D61-01); a recorded set without the key is read as null. */
  connector_revision?: string | null;
  seller_terms: "spend_only" | "budget_and_impressions";
  purchase_formats: "explicit" | "by_product";
}

export interface OutboxRow {
  outbox_id: string;
  operation_id: string;
  tool: string;
  request: Record<string, unknown>;
  /** pending: intent recorded, not yet sent. sent: handed to the network; outcome not yet recorded. done: settled. */
  state: "pending" | "sent" | "done";
  attempts: number;
}

export type IdempotencyClaim =
  | { kind: "new" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict" }
  | { kind: "in_flight"; operation_id: string | null };

export interface StoredArtifact { artifact: SourceArtifact; parsed: unknown }

export interface Store {
  readonly durable: boolean;
  putArtifact(a: SourceArtifact): Promise<void>;
  getArtifact(id: string): Promise<StoredArtifact | undefined>;
  insertProposal(p: BridgeProposalRecord): Promise<void>;
  getProposal(id: string): Promise<BridgeProposalRecord | undefined>;
  /**
   * Compare-and-swap on revision AND the pending-operation slot: the stored record must still have the revision and
   * the pending operation the caller read (R2-03). False if another change won. C-03: like recordIntent and settle, it
   * keeps the stored `ext`; only insertProposal and mergeExtIfAbsent write metadata, so a stale whole-record write
   * cannot erase it.
   */
  replaceProposal(p: BridgeProposalRecord, expectedRevision: number): Promise<boolean>;
  /**
   * R8-11: atomically merges `fields` into ext[ns] only while ext[ns][guard] is absent (or null); revision, pending slot
   * and every other field are untouched. Returns the stored ext[ns][guard] afterwards (the winner's), undefined if no record.
   */
  mergeExtIfAbsent(id: string, ns: string, guard: string, fields: Record<string, unknown>): Promise<unknown>;
  /** Writes an operation. A settled (terminal) operation is never overwritten by a non-settled state (R3-03). */
  putOperation(o: OperationRecord): Promise<void>;
  getOperation(id: string): Promise<OperationRecord | undefined>;
  operationsByStatus(statuses: OperationStatus[]): Promise<OperationRecord[]>;
  /** Atomically claim an idempotency scope (D-28): new, exact replay, conflict, or still in flight. */
  claimIdempotency(scope: string, fingerprint: string, at: string): Promise<IdempotencyClaim>;
  linkIdempotency(scope: string, operationId: string): Promise<void>;
  /** Records a claim's reply once. A completed reply is immutable; returns false when one was already recorded (R3-02). */
  completeIdempotency(scope: string, status: number, body: unknown): Promise<boolean>;
  /** Complete every claim linked to an operation (after recovery settles it). */
  completeIdempotencyForOperation(operationId: string, status: number, body: unknown): Promise<void>;
  /**
   * One transaction: operation intent, outbox row, the proposal's pending marker and the link from the caller's
   * idempotency claim to this operation. The proposal must be at `expectedRevision` with an EMPTY pending slot, and
   * the claim (if any) must not be linked to another operation; otherwise nothing is written (R2-03, R2-04).
   */
  recordIntent(op: OperationRecord, row: OutboxRow, proposal: BridgeProposalRecord | null, expectedRevision: number | null, scope?: string | null): Promise<boolean>;
  /** Atomically moves a row from pending to sent. False if another worker already sent or settled it (R3-03). */
  markSent(outboxId: string): Promise<boolean>;
  /**
   * One transaction: settled operation, outbox done, proposal update and, for a terminal outcome, the replay reply of
   * every idempotency claim linked to the operation. The proposal must still be at `expectedRevision` and owned by
   * this operation (its pending slot holds op.operation_id), so a late answer can never overwrite a newer owner.
   */
  /** `own`: also complete this caller's own idempotency claim in the same transaction (R8-13, operator resolution). */
  settle(op: OperationRecord, outboxId: string | null, proposal: BridgeProposalRecord | null, expectedRevision: number | null, reply?: { status: number; body: unknown }, own?: { scope: string; status: number; body: unknown }): Promise<boolean>;
  openOutbox(): Promise<OutboxRow[]>;
  recordConnectorRevision(revision: string, capabilities: unknown, at: string): Promise<void>;
  close(): Promise<void>;
}

const clone = <T>(v: T): T => structuredClone(v);
/** Settled outcomes. Nothing moves an operation out of one (R3-03). */
export const TERMINAL: OperationStatus[] = ["CONFIRMED", "REJECTED_PRE_DISPATCH", "REJECTED_BY_UPSTREAM", "SUCCESSOR_REJECTED", "RESOLVED_BY_OPERATOR"];

export class MemoryStore implements Store {
  readonly durable = false;
  private readonly artifacts = new Map<string, StoredArtifact>();
  private readonly proposals = new Map<string, BridgeProposalRecord>();
  private readonly operations = new Map<string, OperationRecord>();
  private readonly idem = new Map<string, { fingerprint: string; status: number; body: unknown; operation_id: string | null }>();
  private readonly outbox = new Map<string, OutboxRow>();
  async putArtifact(a: SourceArtifact) {
    const r = ingestArtifact({ bytes: a.bytes, content_type: a.content_type, source: a.source, retrieved_at: a.retrieved_at, retrieved_from: a.retrieved_from, ...(a.authenticated_source ? { authenticated_source: a.authenticated_source } : {}) });
    if (r.ok) this.artifacts.set(a.artifact_id, { artifact: r.artifact, parsed: r.parsed });
  }
  async getArtifact(id: string) { return this.artifacts.get(id); }
  async insertProposal(p: BridgeProposalRecord) {
    // Like PgStore's unique key: a delayed insert must never replace a record another attempt has advanced.
    if (this.proposals.has(p.bridge_proposal_id)) throw new Error(`proposal ${p.bridge_proposal_id} already exists`);
    this.proposals.set(p.bridge_proposal_id, clone(p));
  }
  async getProposal(id: string) { const p = this.proposals.get(id); return p ? clone(p) : undefined; }
  async replaceProposal(p: BridgeProposalRecord, expectedRevision: number) {
    const cur = this.proposals.get(p.bridge_proposal_id);
    if (!cur || cur.revision !== expectedRevision || cur.pending_operation !== p.pending_operation) return false;
    this.write(p);
    return true;
  }
  /** C-03: a lifecycle write keeps the stored ext (see replaceProposal). */
  private write(p: BridgeProposalRecord) {
    const next = clone(p), ext = this.proposals.get(p.bridge_proposal_id)?.ext;
    if (ext === undefined) delete next.ext; else next.ext = ext;
    this.proposals.set(p.bridge_proposal_id, next);
  }
  async mergeExtIfAbsent(id: string, ns: string, guard: string, fields: Record<string, unknown>) {
    const cur = this.proposals.get(id);
    if (!cur) return undefined;
    const n = ((cur.ext ??= {})[ns] ??= {}) as Record<string, unknown>;
    if (n[guard] === undefined || n[guard] === null) Object.assign(n, clone(fields));
    return clone(n[guard]);
  }
  async putOperation(o: OperationRecord) {
    const cur = this.operations.get(o.operation_id);
    if (cur && TERMINAL.includes(cur.status) && cur.status !== o.status) return;
    this.operations.set(o.operation_id, clone(o));
  }
  async getOperation(id: string) { const o = this.operations.get(id); return o ? clone(o) : undefined; }
  async operationsByStatus(statuses: OperationStatus[]) { return [...this.operations.values()].filter((o) => statuses.includes(o.status)).map(clone); }
  async claimIdempotency(scope: string, fingerprint: string): Promise<IdempotencyClaim> {
    const prior = this.idem.get(scope);
    if (!prior) { this.idem.set(scope, { fingerprint, status: 0, body: null, operation_id: null }); return { kind: "new" }; }
    if (prior.fingerprint !== fingerprint) return { kind: "conflict" };
    if (prior.status === 0) return { kind: "in_flight", operation_id: prior.operation_id };
    return { kind: "replay", status: prior.status, body: clone(prior.body) };
  }
  async linkIdempotency(scope: string, operationId: string) { const e = this.idem.get(scope); if (e) e.operation_id = operationId; }
  async completeIdempotency(scope: string, status: number, body: unknown) {
    const e = this.idem.get(scope);
    if (!e || e.status !== 0) return false;
    e.status = status;
    e.body = clone(body);
    return true;
  }
  async completeIdempotencyForOperation(operationId: string, status: number, body: unknown) {
    for (const e of this.idem.values()) if (e.operation_id === operationId && e.status === 0) { e.status = status; e.body = clone(body); }
  }
  async recordIntent(op: OperationRecord, row: OutboxRow, proposal: BridgeProposalRecord | null, expectedRevision: number | null, scope: string | null = null) {
    // All checks before any write: MemoryStore has no rollback.
    if (proposal && expectedRevision !== null) {
      const cur = this.proposals.get(proposal.bridge_proposal_id);
      if (!cur || cur.revision !== expectedRevision || cur.pending_operation !== undefined) return false;
    }
    const claim = scope ? this.idem.get(scope) : undefined;
    if (claim && claim.operation_id !== null && claim.operation_id !== op.operation_id) return false;
    if (proposal) this.write(proposal);
    if (claim) claim.operation_id = op.operation_id;
    this.operations.set(op.operation_id, clone(op));
    this.outbox.set(row.outbox_id, clone(row));
    return true;
  }
  async markSent(outboxId: string) {
    const r = this.outbox.get(outboxId);
    if (!r || r.state !== "pending") return false;
    r.state = "sent";
    r.attempts += 1;
    return true;
  }
  async settle(op: OperationRecord, outboxId: string | null, proposal: BridgeProposalRecord | null, expectedRevision: number | null, reply?: { status: number; body: unknown }, own?: { scope: string; status: number; body: unknown }) {
    // R8-06: the checks and every write in one synchronous section, with no await between them, so a concurrent
    // settlement cannot pass the same check and then restore its stale proposal.
    if (proposal && expectedRevision !== null) {
      const cur = this.proposals.get(proposal.bridge_proposal_id);
      if (!cur || cur.revision !== expectedRevision || cur.pending_operation !== op.operation_id) return false;
    }
    const prior = this.operations.get(op.operation_id);
    if (prior && TERMINAL.includes(prior.status) && prior.status !== op.status) return false;
    this.operations.set(op.operation_id, clone(op));
    if (outboxId) { const r = this.outbox.get(outboxId); if (r) r.state = "done"; }
    if (proposal) this.write(proposal);
    if (reply) for (const e of this.idem.values()) if (e.operation_id === op.operation_id && e.status === 0) { e.status = reply.status; e.body = clone(reply.body); }
    const mine = own ? this.idem.get(own.scope) : undefined;
    if (mine && own && mine.status === 0) { mine.status = own.status; mine.body = clone(own.body); }
    return true;
  }
  async openOutbox() { return [...this.outbox.values()].filter((r) => r.state !== "done").map(clone); }
  async recordConnectorRevision() {}
  async close() {}
}

const MIGRATIONS = [
  `create table if not exists schema_migrations (version int primary key, applied_at text not null)`,
  `create table if not exists artifacts (tenant_id text not null, artifact_id text not null, bytes bytea not null, content_type text not null,
     source jsonb not null, retrieved_at text not null, retrieved_from text not null, authenticated_source text, primary key (tenant_id, artifact_id))`,
  `create table if not exists proposals (tenant_id text not null, bridge_proposal_id text not null, principal text not null, revision int not null,
     record jsonb not null, primary key (tenant_id, bridge_proposal_id))`,
  `create table if not exists operations (tenant_id text not null, operation_id text not null, bridge_proposal_id text, principal text not null,
     status text not null, record jsonb not null, primary key (tenant_id, operation_id))`,
  `create index if not exists operations_status on operations (tenant_id, status)`,
  `create table if not exists idempotency (tenant_id text not null, scope text not null, fingerprint text not null, status int not null,
     body jsonb, operation_id text, created_at text not null, primary key (tenant_id, scope))`,
  `create table if not exists outbox (tenant_id text not null, outbox_id text not null, operation_id text not null, tool text not null,
     request jsonb not null, state text not null, attempts int not null, primary key (tenant_id, outbox_id))`,
  `create table if not exists connector_revisions (tenant_id text not null, revision text not null, capabilities jsonb not null,
     recorded_at text not null, primary key (tenant_id, revision))`,
];

type Q = Pick<PGlite, "query">;

export class PgStore implements Store {
  readonly durable = true;
  private readonly db: PGlite;
  private readonly tenant: string;

  private constructor(db: PGlite, tenant: string) {
    this.db = db;
    this.tenant = tenant;
  }

  /** Open (or create) a store in a local data directory. No server process; nothing is reachable from the network. */
  static async open(dataDir: string, tenant = "local-fixture-tenant"): Promise<PgStore> {
    const db = new PGlite(dataDir);
    await db.transaction(async (tx) => {
      for (const sql of MIGRATIONS) await tx.exec(sql);
      await tx.query(`insert into schema_migrations values (1, $1) on conflict do nothing`, [new Date(0).toISOString()]);
    });
    return new PgStore(db, tenant);
  }

  async putArtifact(a: SourceArtifact) {
    await this.db.query(
      `insert into artifacts values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
      [this.tenant, a.artifact_id, a.bytes, a.content_type, a.source, a.retrieved_at, a.retrieved_from, a.authenticated_source],
    );
  }

  /** Re-derived from the original bytes: the stored bytes are the authority, never a serialized parse. */
  async getArtifact(id: string): Promise<StoredArtifact | undefined> {
    const r = await this.db.query<{ bytes: Uint8Array; content_type: string; source: ArtifactSource; retrieved_at: string; retrieved_from: string; authenticated_source: string | null }>(
      `select bytes, content_type, source, retrieved_at, retrieved_from, authenticated_source from artifacts where tenant_id=$1 and artifact_id=$2`, [this.tenant, id]);
    const row = r.rows[0];
    if (!row) return undefined;
    const ing = ingestArtifact({ bytes: row.bytes, content_type: row.content_type, source: row.source, retrieved_at: row.retrieved_at, retrieved_from: row.retrieved_from, ...(row.authenticated_source ? { authenticated_source: row.authenticated_source } : {}) });
    if (!ing.ok || ing.artifact.artifact_id !== id) throw new Error(`stored artifact ${id} no longer verifies`);
    return { artifact: ing.artifact, parsed: ing.parsed };
  }

  async insertProposal(p: BridgeProposalRecord) {
    await this.db.query(`insert into proposals values ($1,$2,$3,$4,$5)`, [this.tenant, p.bridge_proposal_id, p.principal, p.revision, p]);
  }

  async getProposal(id: string) {
    const r = await this.db.query<{ record: BridgeProposalRecord }>(`select record from proposals where tenant_id=$1 and bridge_proposal_id=$2`, [this.tenant, id]);
    return r.rows[0]?.record;
  }

  /** CAS on revision and on the pending slot holding exactly `expectedPending` (undefined = empty). */
  private async cas(q: Q, p: BridgeProposalRecord, expectedRevision: number, expectedPending: string | undefined): Promise<boolean> {
    const r = await q.query(
      // C-03: the stored ext is kept (see replaceProposal); `record` on the right is the row's current value.
      `update proposals set record = ($1::jsonb - 'ext') || case when record ? 'ext' then jsonb_build_object('ext', record->'ext') else '{}'::jsonb end, revision=$2 where tenant_id=$3 and bridge_proposal_id=$4 and revision=$5 and (record->>'pending_operation') is not distinct from $6`,
      [p, p.revision, this.tenant, p.bridge_proposal_id, expectedRevision, expectedPending ?? null]);
    return (r.affectedRows ?? 0) === 1;
  }

  async replaceProposal(p: BridgeProposalRecord, expectedRevision: number) {
    return this.cas(this.db, p, expectedRevision, p.pending_operation);
  }

  async mergeExtIfAbsent(id: string, ns: string, guard: string, fields: Record<string, unknown>) {
    return this.db.transaction(async (tx) => {
      await tx.query(
        `update proposals set record = jsonb_set(record, '{ext}', coalesce(record->'ext', '{}'::jsonb) || jsonb_build_object($3::text, coalesce(record->'ext'->($3::text), '{}'::jsonb) || $4::jsonb))
           where tenant_id=$1 and bridge_proposal_id=$2 and coalesce(record->'ext'->($3::text)->($5::text), 'null'::jsonb) = 'null'::jsonb`,
        [this.tenant, id, ns, JSON.stringify(fields), guard]);
      const r = await tx.query<{ v: unknown }>(`select record->'ext'->($3::text)->($4::text) as v from proposals where tenant_id=$1 and bridge_proposal_id=$2`, [this.tenant, id, ns, guard]);
      return r.rows[0]?.v ?? undefined;
    });
  }

  private async upsertOperation(q: Q, o: OperationRecord) {
    await q.query(
      `insert into operations values ($1,$2,$3,$4,$5,$6) on conflict (tenant_id, operation_id) do update set status=excluded.status, record=excluded.record
         where not (operations.status = any($7) and operations.status <> excluded.status)`,
      [this.tenant, o.operation_id, o.bridge_proposal_id, o.principal, o.status, o, TERMINAL]);
  }

  async putOperation(o: OperationRecord) { await this.upsertOperation(this.db, o); }

  async getOperation(id: string) {
    const r = await this.db.query<{ record: OperationRecord }>(`select record from operations where tenant_id=$1 and operation_id=$2`, [this.tenant, id]);
    return r.rows[0]?.record;
  }

  async operationsByStatus(statuses: OperationStatus[]) {
    const r = await this.db.query<{ record: OperationRecord }>(`select record from operations where tenant_id=$1 and status = any($2) order by operation_id`, [this.tenant, statuses]);
    return r.rows.map((x) => x.record);
  }

  async claimIdempotency(scope: string, fingerprint: string, at: string): Promise<IdempotencyClaim> {
    return this.db.transaction(async (tx) => {
      const ins = await tx.query(`insert into idempotency values ($1,$2,$3,0,null,null,$4) on conflict do nothing`, [this.tenant, scope, fingerprint, at]);
      if ((ins.affectedRows ?? 0) === 1) return { kind: "new" } as const;
      const r = await tx.query<{ fingerprint: string; status: number; body: unknown; operation_id: string | null }>(
        `select fingerprint, status, body, operation_id from idempotency where tenant_id=$1 and scope=$2`, [this.tenant, scope]);
      const row = r.rows[0]!;
      if (row.fingerprint !== fingerprint) return { kind: "conflict" } as const;
      if (row.status === 0) return { kind: "in_flight", operation_id: row.operation_id } as const;
      return { kind: "replay", status: row.status, body: row.body } as const;
    });
  }

  async linkIdempotency(scope: string, operationId: string) {
    await this.db.query(`update idempotency set operation_id=$1 where tenant_id=$2 and scope=$3`, [operationId, this.tenant, scope]);
  }

  async completeIdempotency(scope: string, status: number, body: unknown) {
    const r = await this.db.query(`update idempotency set status=$1, body=$2 where tenant_id=$3 and scope=$4 and status=0`, [status, body, this.tenant, scope]);
    return (r.affectedRows ?? 0) === 1;
  }

  async completeIdempotencyForOperation(operationId: string, status: number, body: unknown) {
    await this.db.query(`update idempotency set status=$1, body=$2 where tenant_id=$3 and operation_id=$4 and status=0`, [status, body, this.tenant, operationId]);
  }

  async recordIntent(op: OperationRecord, row: OutboxRow, proposal: BridgeProposalRecord | null, expectedRevision: number | null, scope: string | null = null) {
    try {
      return await this.db.transaction(async (tx) => {
        if (proposal && expectedRevision !== null && !(await this.cas(tx, proposal, expectedRevision, undefined))) throw new Error("cas");
        if (scope) {
          const l = await tx.query(`update idempotency set operation_id=$1 where tenant_id=$2 and scope=$3 and (operation_id is null or operation_id=$1)`, [op.operation_id, this.tenant, scope]);
          const exists = await tx.query(`select 1 from idempotency where tenant_id=$1 and scope=$2`, [this.tenant, scope]);
          if (exists.rows.length && (l.affectedRows ?? 0) !== 1) throw new Error("cas");
        }
        await this.upsertOperation(tx, op);
        await tx.query(`insert into outbox values ($1,$2,$3,$4,$5,$6,$7)`, [this.tenant, row.outbox_id, row.operation_id, row.tool, row.request, row.state, row.attempts]);
        return true;
      });
    } catch (e) {
      if ((e as Error).message === "cas") return false;
      throw e;
    }
  }

  async markSent(outboxId: string) {
    const r = await this.db.query(`update outbox set state='sent', attempts=attempts+1 where tenant_id=$1 and outbox_id=$2 and state='pending'`, [this.tenant, outboxId]);
    return (r.affectedRows ?? 0) === 1;
  }

  async settle(op: OperationRecord, outboxId: string | null, proposal: BridgeProposalRecord | null, expectedRevision: number | null, reply?: { status: number; body: unknown }, own?: { scope: string; status: number; body: unknown }) {
    try {
      return await this.db.transaction(async (tx) => {
        if (proposal && expectedRevision !== null && !(await this.cas(tx, proposal, expectedRevision, op.operation_id))) throw new Error("cas");
        await this.upsertOperation(tx, op);
        if (outboxId) await tx.query(`update outbox set state='done' where tenant_id=$1 and outbox_id=$2`, [this.tenant, outboxId]);
        if (reply) {
          await tx.query(`update idempotency set status=$1, body=$2 where tenant_id=$3 and operation_id=$4 and status=0`, [reply.status, reply.body, this.tenant, op.operation_id]);
        }
        if (own) await tx.query(`update idempotency set status=$1, body=$2 where tenant_id=$3 and scope=$4 and status=0`, [own.status, own.body, this.tenant, own.scope]);
        return true;
      });
    } catch (e) {
      if ((e as Error).message === "cas") return false;
      throw e;
    }
  }

  async openOutbox() {
    const r = await this.db.query<OutboxRow>(`select outbox_id, operation_id, tool, request, state, attempts from outbox where tenant_id=$1 and state <> 'done' order by outbox_id`, [this.tenant]);
    return r.rows;
  }

  async recordConnectorRevision(revision: string, capabilities: unknown, at: string) {
    await this.db.query(`insert into connector_revisions values ($1,$2,$3,$4) on conflict do nothing`, [this.tenant, revision, capabilities, at]);
  }

  async close() { await this.db.close(); }
}
