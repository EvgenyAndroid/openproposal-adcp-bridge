// Direction B ingress: the private Bridge API (/bridge/v1/*), a project interface, not an IAB or AdCP endpoint. A
// Bridge Profile client sends OpenProposal artifacts and commands; the bridge calls a native AdCP seller over MCP with
// its own credential (the client's token never crosses that boundary) and keeps the seller's snapshots as authority.
//
// Durability (build prompt §7): every dispatch is recorded as intent plus an outbox row in one transaction before the
// network call; the row is marked sent before the call and settled in one transaction after it. A crash at any point
// leaves an open outbox row that recover() finishes: a row never sent is sent; a row that may have been sent is
// reconciled (task status, exact replay with the same key, get_media_buys), never re-executed under a new key.
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import {
  acceptanceBindingIssues, brandCondition, classifyTaskTerminal, buildAcceptProposal, buildDeclineProposals, buildRefineProposals, buildRequestProposals, checkSuccessor, readBackBindingIssues, codeFor, compatibilityReport, intentTerms,
  evaluateAdcp, evaluateAdcpV02, evaluateOp, formatsByProduct, ingestArtifact, jcs, op10Facts, Policy, readSource, sellerTermsAllow, termsProfileIssues, type ArtifactSource, type BridgeCommand, type CompatibilityReport, type RequestBuild,
} from "@nfa-op-adcp/core";
import { InvalidRequestError, InvalidResponseError, createHttpServer } from "@nfa-op-adcp/adcp-binding";
import { manifest, PROFILE_ID, PROFILE_ID_V02, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { TERMINAL, type BridgeProposalRecord, type ConnectorTerms, type OperationRecord, type OperationStatus, type OutboxRow, type PostConditionRecord, type Store } from "./store.ts";

/** The connector's view of a seller: an AdCP tool call that returns the typed response body (AdcpClient implements it). */
export interface SellerClient {
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export type Role = "buyer" | "seller" | "operator";
/** A Bridge API principal. `role` defaults to buyer. */
export interface Principal { role?: Role; account?: { account_id: string }; brand?: { domain: string }; /** The buying company's verified domain; OpenProposal 1.0 names it in issued_to (D-72). */ domain?: string }

/** FAULT INJECTION for local tests only: the process dies at this point in the dispatch path. */
export type CrashPoint = "before_intent" | "before_dispatch" | "after_dispatch" | "after_remote_effect" | "after_settle";
export class SimulatedCrash extends Error {}
/** What a buyer key linked to an operator-resolved operation replays (R8-13). */
const resolvedReply = (opId: string) => ({ status: 409, body: { error: { code: "bridge.resolved_by_operator", message: "An operator resolved this operation.", operation_id: opId } } });

/** Another command owns the proposal, or changed it, between our read and our write (R2-03). Nothing was dispatched. */
export class ConcurrentChange extends Error {}

export interface BridgeApiConfig {
  now: () => string;
  store: Store;
  /** Bridge API bearer token -> principal. Generated at startup; never stored in the repository. */
  tokens: Map<string, string>;
  principals: Record<string, Principal>;
  /** The native AdCP seller this connector reaches, with the gateway's own MCP client. */
  seller: { seller_id: string; endpoint: string; client: SellerClient };
  /** Verified context: identity map, catalog for the seller's products, format map, seller capabilities. */
  context: Omit<BridgeContext, "evaluated_at" | "buyer" | "brief_text">;
  /** A dispatch with no answer within this many milliseconds is an unknown outcome (default 10 000). */
  dispatch_timeout_ms?: number;
  /** Local tests only. */
  faults?: { crash?: CrashPoint };
}

const KEY = /^[A-Za-z0-9_.:-]{16,255}$/;
const CONFIDENTIAL = ["seller_rate", "floor"];
const UNSETTLED: OperationStatus[] = ["DISPATCH_PENDING", "DISPATCHED", "OUTCOME_UNKNOWN", "RECONCILING"];
/** `pending`: the reply describes an unsettled operation; the idempotency claim stays open until it settles. */
type Reply = { status: number; body: unknown; pending?: boolean };
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: { code, message, ...extra } } });
const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;

/**
 * #6: a snapshot's depth in the stored chain, oldest first. A snapshot with a new proposal_id must name the previous
 * one as its parent. A broken link gives undefined, and the view falls back to the observed minimum.
 */
export function lineageDepth(snapshots: Record<string, unknown>[], snapshot: Record<string, unknown>): number | undefined {
  const ids: string[] = [];
  for (const s of snapshots) {
    const id = String(s.proposal_id);
    if (ids.at(-1) !== id) {
      if (ids.length ? s.parent_proposal_id !== ids.at(-1) : s.parent_proposal_id !== undefined) return undefined;
      ids.push(id);
    }
    if (id === String(snapshot.proposal_id)) return ids.length;
  }
  return undefined;
}

function readJson(req: IncomingMessage, limit = 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

export class BridgeApi {
  private readonly cfg: BridgeApiConfig;
  private readonly policy = new Policy(manifest);
  constructor(cfg: BridgeApiConfig) {
    this.cfg = cfg;
  }

  /** Fires once, then disarms. Read live, so a test can arm it after setup. */
  private maybeCrash(point: CrashPoint) {
    if (this.cfg.faults?.crash !== point) return;
    delete this.cfg.faults.crash;
    throw new SimulatedCrash(`simulated crash at ${point}`);
  }

  private ctx(principal: string, briefText: Record<string, string> = {}, rec?: BridgeProposalRecord): BridgeContext {
    const p = this.cfg.principals[principal];
    return { ...this.cfg.context, ...this.connector(rec), evaluated_at: this.cfg.now(), buyer: { account: p?.account, brand: p?.brand, ...(p?.domain ? { domain: p.domain } : {}), authenticated: true }, brief_text: briefText } as BridgeContext;
  }

  /** D-61: the live connector terms, which a proposal created now records (the IAB facade's quotes too). */
  currentConnector(): ConnectorTerms {
    return connectorTerms(this.cfg.context);
  }

  /**
   * D-61: the connector terms a negotiation is evaluated under: its recorded ones, else (no record yet) the live ones.
   * A recorded set without a revision named none, so it stays null rather than taking the live one (D61-01).
   */
  private connector(rec?: BridgeProposalRecord): ConnectorTerms {
    return rec?.connector ? { connector_revision: null, ...rec.connector } : connectorTerms(this.cfg.context);
  }

  /** Downstream identity for one logical command: stable across client retries and restarts (D-14). */
  private command(principal: string, logicalKey: string): BridgeCommand {
    return { command_id: createHash("sha256").update(`${principal}\u0000${logicalKey}`).digest("hex"), principal, provider: this.cfg.seller.endpoint };
  }

  private newOp(partial: Partial<OperationRecord> & Pick<OperationRecord, "principal" | "command" | "status">): OperationRecord {
    return {
      operation_id: newId("op"), bridge_proposal_id: null, tool: null, dispatched: false, evidence: "fixture", request: null, response: null,
      report: null, post_conditions: [], source_digest: null, post_condition_failures: [], at: this.cfg.now(), ...partial,
    };
  }

  private async wrapperOf(artifactId: string): Promise<Wrapper | undefined> {
    return (await this.cfg.store.getArtifact(artifactId))?.parsed as Wrapper | undefined;
  }

  /** The source terms in the v0.1 shape the gateway reads, whichever profile the artifact names (D-72). */
  private terms(w: Wrapper): Wrapper {
    return readSource(w, this.cfg.context as BridgeContext).wrapper;
  }

  private async view(rec: BridgeProposalRecord, snapshot: Record<string, unknown>, principal: string) {
    const raw = (await this.wrapperOf(rec.artifact_id)) ?? {}, facts = op10Facts(raw), c = rec.op10_commitment;
    const w = this.terms(raw) as { proposal?: Record<string, unknown>; line_items?: Record<string, unknown>[] };
    const li = w.line_items?.[0] ?? {};
    const ctx: BridgeContext = {
      ...this.ctx(principal, {}, rec),
      bridge_records: { [String(snapshot.proposal_id)]: {
        adcp_proposal_id: String(snapshot.proposal_id), op_proposal_id: String(w.proposal?.proposal_id), brief_ref: w.proposal?.brief_ref as string | undefined,
        commitment_idempotency_key: (li.commitment as Record<string, unknown> | undefined)?.idempotency_key as string | undefined, correlation_id: li.correlation_id as string | undefined,
        lineage_depth: lineageDepth(rec.snapshots, snapshot),
      } },
      acceptance_records: rec.state === "accepted" ? [String(snapshot.proposal_id)] : [],
      ...(facts ? { op10: facts } : {}), ...(c ? { op10_commitments: { [c.proposal_id]: c } } : {}),
    };
    const ev = (raw.profile === PROFILE_ID_V02 ? evaluateAdcpV02 : evaluateAdcp)(`bridge proposal ${rec.bridge_proposal_id}`, snapshot, ctx, "fixture", this.cfg.seller.endpoint);
    return compatibilityReport(ev, { ctx, operation: "inspect" });
  }

  /**
   * Effectful POSTs need a caller key: exact replay returns the stored reply; a changed payload conflicts (D-14). The
   * claim is durable. A reply about an unsettled operation leaves it open; recovery completes it once the operation settles.
   */
  private async idempotent(principal: string, req: IncomingMessage, path: string, body: unknown, run: (scope: string) => Promise<Reply>): Promise<Reply & { replayed?: boolean }> {
    const key = String(req.headers["idempotency-key"] ?? "");
    if (!KEY.test(key)) return err(400, "bridge.idempotency_key_required", "Send an Idempotency-Key header of 16-255 characters from [A-Za-z0-9_.:-].");
    const scope = JSON.stringify([principal, key]);
    const fingerprint = createHash("sha256").update(jcs([req.method, path, body])).digest("hex");
    const claim = await this.cfg.store.claimIdempotency(scope, fingerprint, this.cfg.now());
    if (claim.kind === "conflict") return err(409, "bridge.idempotency_conflict", "This Idempotency-Key was used with a different request.");
    if (claim.kind === "replay") return { status: claim.status, body: claim.body, replayed: true };
    if (claim.kind === "in_flight" && claim.operation_id) {
      // Linked to an operation: replay it once it has settled (recovery may have settled it after a crash).
      const op = await this.cfg.store.getOperation(claim.operation_id);
      const rec = op?.bridge_proposal_id ? await this.cfg.store.getProposal(op.bridge_proposal_id) : undefined;
      if (op && rec && !UNSETTLED.includes(op.status) && op.status !== "MANUAL_REVIEW_REQUIRED") {
        const settled = await this.ingressReply(rec, op);
        await this.cfg.store.completeIdempotency(scope, settled.status, settled.body);
        return { status: settled.status, body: settled.body, replayed: true };
      }
      return err(409, "bridge.idempotency_in_flight", "The first request with this key has not settled; retry later with the same key.", { operation_id: claim.operation_id });
    }
    // A new claim, or one with no operation linked: the first attempt died before recording any intent, so nothing was
    // sent. Running again is safe: recordIntent links the claim atomically, so at most one attempt can dispatch (R2-04).
    let reply: Reply;
    try {
      reply = await run(scope); // a SimulatedCrash propagates and leaves the claim open, as a real crash would
    } catch (e) {
      if (!(e instanceof ConcurrentChange)) throw e;
      // R3-02: losing a race never lets this attempt speak for the key. If another attempt with the same key owns or
      // completed it, report that attempt's result; only a key still unlinked records the conflict as its own reply.
      const observed = await this.observeKey(scope, fingerprint);
      if (observed) return observed;
      reply = err(409, "bridge.revision_conflict", e.message);
    }
    if (!reply.pending && !(await this.cfg.store.completeIdempotency(scope, reply.status, reply.body))) {
      return (await this.observeKey(scope, fingerprint)) ?? reply; // already completed by its winner: that reply stands
    }
    return reply;
  }

  /** What a key currently says when another attempt holds or completed it; undefined while it is still unlinked. */
  private async observeKey(scope: string, fingerprint: string): Promise<(Reply & { replayed?: boolean }) | undefined> {
    const now = await this.cfg.store.claimIdempotency(scope, fingerprint, this.cfg.now());
    if (now.kind === "replay") return { status: now.status, body: now.body, replayed: true };
    if (now.kind !== "in_flight" || !now.operation_id) return undefined;
    const op = await this.cfg.store.getOperation(now.operation_id);
    const rec = op?.bridge_proposal_id ? await this.cfg.store.getProposal(op.bridge_proposal_id) : undefined;
    if (op && rec && TERMINAL.includes(op.status)) {
      const settled = await this.ingressReply(rec, op);
      await this.cfg.store.completeIdempotency(scope, settled.status, settled.body);
      return { status: settled.status, body: settled.body, replayed: true };
    }
    return err(409, "bridge.idempotency_in_flight", "Another attempt with this key holds the proposal; retry later with the same key.", { operation_id: now.operation_id });
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (r: Reply & { replayed?: boolean }) => {
      res.writeHead(r.status, { "content-type": "application/json", ...(r.replayed ? { "idempotent-replayed": "true" } : {}) }).end(JSON.stringify(r.body));
    };
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const principal = token ? this.cfg.tokens.get(token) : undefined;
    const who = principal ? this.cfg.principals[principal] : undefined;
    if (!principal || !who) return send(err(401, "bridge.unauthenticated", "A valid bearer token is required."));
    const role: Role = who.role ?? "buyer";
    const path = (req.url ?? "").split("?")[0] ?? "";
    let body: Record<string, any> = {};
    if (req.method === "POST") {
      try { body = (await readJson(req)) as Record<string, any>; } catch { return send(err(400, "bridge.invalid_json", "The request body is not valid JSON.")); }
    }
    const need = (...roles: Role[]) => (roles.includes(role) ? undefined : err(403, "bridge.forbidden", `This route needs the ${roles.join(" or ")} role.`));
    const key = String(req.headers["idempotency-key"] ?? "");
    try {
      let m: RegExpExecArray | null;
      if (req.method === "GET" && path === "/bridge/v1/capabilities") return send(this.capabilities());
      if (req.method === "POST" && path === "/bridge/v1/artifacts") return send(need("buyer", "seller") ?? (await this.ingest(principal, role, body)));
      if (req.method === "POST" && path === "/bridge/v1/projections") return send(need("buyer", "seller") ?? (await this.project(principal, body)));
      if (req.method === "POST" && path === "/bridge/v1/proposals") return send(need("buyer") ?? (await this.idempotent(principal, req, path, body, (scope) => this.create(principal, body, key, scope))));
      if (req.method === "POST" && (m = /^\/bridge\/v1\/proposals\/([^/]+)\/commands$/.exec(path))) {
        const id = m[1]!;
        return send(need("buyer") ?? (await this.idempotent(principal, req, path, body, (scope) => this.commandOn(principal, id, body, scope))));
      }
      if (req.method === "POST" && (m = /^\/bridge\/v1\/operations\/([^/]+)\/reconcile$/.exec(path))) {
        const id = m[1]!;
        return send(need("buyer", "operator") ?? (await this.idempotent(principal, req, path, body, () => this.reconcileRoute(principal, role, id))));
      }
      if (req.method === "GET" && (m = /^\/bridge\/v1\/proposals\/([^/]+)$/.exec(path))) return send(await this.readProposal(principal, role, m[1]!));
      if (req.method === "GET" && (m = /^\/bridge\/v1\/operations\/([^/]+)$/.exec(path))) {
        const op = await this.cfg.store.getOperation(m[1]!);
        return send(op && (op.principal === principal || role === "operator") ? { status: 200, body: op } : err(404, "bridge.not_found", "No such operation."));
      }
      if (req.method === "GET" && path === "/bridge/v1/operator/operations") {
        return send(need("operator") ?? { status: 200, body: { operations: await this.cfg.store.operationsByStatus([...UNSETTLED, "MANUAL_REVIEW_REQUIRED"]) } });
      }
      if (req.method === "POST" && path === "/bridge/v1/operator/recover") return send(need("operator") ?? { status: 200, body: await this.recover() });
      if (req.method === "POST" && (m = /^\/bridge\/v1\/operator\/operations\/([^/]+)\/resolve$/.exec(path))) {
        const id = m[1]!;
        return send(need("operator") ?? (await this.idempotent(principal, req, path, body, (scope) => this.resolve(principal, id, body, scope))));
      }
      return send(err(404, "bridge.not_found", "No such route."));
    } catch (e) {
      if (e instanceof SimulatedCrash) {
        res.destroy(); // the process "died" mid-request: no reply reaches the client
        return;
      }
      return send(err(500, "bridge.internal", (e as Error).message));
    }
  }

  private capabilities(): Reply {
    const caps = this.cfg.context.seller_capabilities;
    return { status: 200, body: {
      api: "nfa-op-adcp bridge API v1 (project interface, not an IAB or AdCP endpoint)", profile_id: PROFILE_ID, source_profiles: { [PROFILE_ID]: "OpenProposal 3.0 draft-1", [PROFILE_ID_V02]: "OpenProposal 1.0" }, mapping_version: manifest.manifest_version,
      operations: ["artifacts", "projections", "proposals", "commands:revise", "commands:finalize", "commands:accept", "commands:decline", "operations:reconcile", "operator:operations", "operator:recover", "operator:resolve"],
      roles: ["buyer", "seller", "operator"], store: { durable: this.cfg.store.durable }, evidence: "fixture",
      sellers: [{ seller_id: this.cfg.seller.seller_id, adcp_version: caps?.adcp_version, lifecycle_tools: caps?.lifecycle_tools, supported_dimensions: caps?.supported_dimensions }],
    } };
  }

  /** Rules 42 and 45 (reject_input): only the seller may submit its net rate or floor. They never reach a buyer view (D-17). */
  private async ingest(principal: string, role: Role, body: Record<string, any>): Promise<Reply> {
    if (typeof body.content !== "string") return err(400, "bridge.artifact_rejected", "Send the artifact as a UTF-8 string in `content`.");
    const ingestAs = (source: ArtifactSource) => ingestArtifact({
      bytes: new TextEncoder().encode(body.content), content_type: String(body.content_type ?? ""), source,
      retrieved_at: this.cfg.now(), retrieved_from: "bridge-api:/bridge/v1/artifacts", authenticated_source: principal,
    });
    let r = ingestAs(body.source ?? { protocol: "openproposal", version: "3.0-draft-1" });
    if (r.ok && !body.source && (r.parsed as Wrapper | null)?.profile === PROFILE_ID_V02) r = ingestAs({ protocol: "openproposal", version: "1.0" });
    if (!r.ok) return err(422, "bridge.artifact_rejected", "The artifact was refused.", { reasons: r.reasons, artifact_id: r.artifact_id });
    if (role !== "seller") {
      const items = ((r.parsed as Wrapper).line_items ?? []) as Record<string, any>[];
      const found = items.flatMap((li, i) => ((li.pricing ?? []) as Record<string, unknown>[]).flatMap((p, j) => CONFIDENTIAL.filter((k) => k in p).map((k) => ({ pointer: `/line_items/${i}/pricing/${j}/${k}`, rule: k === "seller_rate" ? "42" : "45" }))));
      if (found.length) return err(422, "bridge.field_not_permitted", "Only the seller may submit seller_rate or floor (rules 42 and 45).", { fields: found });
    }
    await this.cfg.store.putArtifact(r.artifact);
    return { status: 201, body: { artifact_id: r.artifact.artifact_id, byte_length: r.artifact.byte_length } };
  }

  /** Pure projection for inspection: no seller call (operation `project`, dispatched false). */
  private async project(principal: string, body: Record<string, any>): Promise<Reply> {
    const stored = await this.cfg.store.getArtifact(String(body.artifact_id));
    if (!stored) return err(404, "bridge.not_found", "Unknown artifact_id.");
    const w = stored.parsed as Wrapper, src = this.terms(w);
    const ctx = this.ctx(principal, body.brief ? { [String((src.proposal ?? {}).brief_ref)]: String(body.brief) } : {});
    const ev = evaluateOp("projection", w, ctx, this.policy, "fixture");
    return { status: 200, body: compatibilityReport(ev, { ctx, artifact: stored.artifact, source: { proposal: src.proposal ?? {}, line_item: (src.line_items?.[0] ?? {}) as Record<string, unknown> } }) };
  }

  /** Call the seller with a bounded wait. A timeout or transport failure is an unknown outcome, never a rejection (D-15). */
  private async send(tool: string, request: Record<string, unknown>): Promise<{ status: OperationStatus; response: Record<string, unknown> | null }> {
    const ms = this.cfg.dispatch_timeout_ms ?? 10_000;
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([
        this.cfg.seller.client.call(tool, request),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms); }),
      ]);
      if (response.status === "submitted" && response.task_id) return { status: "RECONCILING", response };
      return { status: response.status === "failed" ? "REJECTED_BY_UPSTREAM" : "CONFIRMED", response };
    } catch (e) {
      // The client refused the request against the 3.2.12 schema before sending: a definite refusal, not an unknown.
      if (e instanceof InvalidRequestError) return { status: "REJECTED_PRE_DISPATCH", response: { request_error: e.message } };
      // The seller answered, but not validly: still unknown for a mutation; a task poll escalates it (R8-01).
      if (e instanceof InvalidResponseError) return { status: "OUTCOME_UNKNOWN", response: { invalid_response: e.message, elapsed_ms: Date.now() - started, timeout_ms: ms } };
      // elapsed_ms: diagnostics for the load flake, so a timeout can be told apart from a transport failure.
      return { status: "OUTCOME_UNKNOWN", response: { transport_error: (e as Error).message, elapsed_ms: Date.now() - started, timeout_ms: ms } };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Interpret a seller response for a command: the same checks for a direct call, a task result and a reconciliation. */
  private interpret(connector: ConnectorTerms, command: string, status: OperationStatus, response: Record<string, unknown> | null, post: PostConditionRecord[], sourceDigest: string | null, state: BridgeProposalRecord["state"], request: Record<string, unknown> | null, allow: string[] = []) {
    let final: OperationStatus = status;
    let failures: string[] = [];
    let next: Record<string, unknown> | undefined;
    let nextState = state;
    // R8-01: a confirmation without its evidence is never a success. A possible commitment stays uncertain.
    if (status === "CONFIRMED" && !response) return { final: (command === "request" || command === "revise" ? "SUCCESSOR_REJECTED" : "MANUAL_REVIEW_REQUIRED") as OperationStatus, failures: ["evidence.missing"], next, nextState };
    if (status === "CONFIRMED" && response) {
      const result = (response.results as Record<string, any>[] | undefined)?.[0];
      if (command === "request") {
        next = (response.proposals as Record<string, unknown>[] | undefined)?.[0];
        if (!next) final = "REJECTED_BY_UPSTREAM";
      } else if (command === "revise") {
        if (result?.outcome === "revised") next = result.proposals?.[0]; else final = "REJECTED_BY_UPSTREAM";
      } else if (command === "finalize") {
        if (result?.outcome === "finalized") { next = result.proposal; nextState = "committed"; } else final = "REJECTED_BY_UPSTREAM";
      } else if (command === "accept") {
        next = response.accepted_proposal as Record<string, unknown> | undefined; nextState = "accepted";
      } else if (command === "decline") {
        if (result?.outcome === "declined") nextState = "declined"; else final = "REJECTED_BY_UPSTREAM";
      }
      if (final === "CONFIRMED" && command !== "decline") {
        // R8-02: an opening draft is held to the authenticated brand too; the later steps carry every condition.
        failures = checkSuccessor(command === "accept" ? response : (next ?? {}), command === "request" ? post.filter((c) => c.id === "intent.brand") : post, sourceDigest ?? undefined);
        // R8-03: the schemas' cross-field verifier constraints, on the response before anything is normalized.
        if (command === "accept") failures.push(...acceptanceBindingIssues(response));
        // R2-01: identity and profile, not just the post-conditions. A stated digest is checked against its terms.
        const source = command === "accept" ? request?.proposal_id : (request?.refinements as Record<string, unknown>[] | undefined)?.[0]?.proposal_id;
        if (next && command === "accept" && next.proposal_id !== source) failures.push("identity.accepted_proposal");
        if (next && (command === "revise" || command === "finalize") && next.parent_proposal_id !== source) failures.push("identity.parent_proposal");
        if (next) failures.push(...termsProfileIssues(next, [...allow, ...sellerTermsAllow(connector)]).map((i) => `profile.${i.rule}:${i.pointer}`));
        failures = [...new Set(failures)];
        // A draft carries no commitment, so a bad one is simply refused. A bad committed or accepted snapshot may
        // still mean the seller holds inventory or booked a buy: that is uncertain, never "not applied" (R2-01).
        if (failures.length) final = command === "finalize" || command === "accept" ? "MANUAL_REVIEW_REQUIRED" : "SUCCESSOR_REJECTED";
      }
    }
    return { final, failures, next, nextState };
  }

  /**
   * R3-01: the preview's evaluation (evaluateOp under the profile) as the gate for every effectful command. Returns a
   * pre-dispatch refusal report when the preview would refuse, else the projected purchase terms as binding intent.
   */
  private sourcePolicy(w: Wrapper, ctx: BridgeContext): { refusal?: CompatibilityReport; terms?: PostConditionRecord } {
    const ev = evaluateOp("source policy", w, ctx, this.policy, "fixture");
    if (ev.decision !== "supported" || !ev.projection) {
      const src = this.terms(w);
      const report = compatibilityReport(ev, { ctx, source: { proposal: (src.proposal ?? {}) as Record<string, unknown>, line_item: (src.line_items?.[0] ?? {}) as Record<string, unknown> } });
      return { refusal: { ...report, dispatched: false, pre_dispatch_result: "PRE_MUTATION_UNSUPPORTED", projection: null, projection_label: null } };
    }
    const expected = { ...intentTerms(ev.projection), ...(formatsByProduct(ctx) ? { formats_by_product: true } : {}) };
    return { terms: { id: "intent.terms", pointer: "/commercial_terms/purchases/0", expected, why: "The artifact's projected product, pricing option, CPM, currency and formats bind the seller's snapshot." } };
  }

  /** The reply each ingress promises for a settled operation, so a replay after recovery matches a live answer. */
  private async ingressReply(rec: BridgeProposalRecord, op: OperationRecord): Promise<Reply> {
    if (op.status === "RESOLVED_BY_OPERATOR") return resolvedReply(op.operation_id);
    const snapshot = rec.snapshots.at(-1);
    if (op.command === "request" && op.status === "CONFIRMED" && snapshot) {
      return { status: 201, body: { bridge_proposal_id: rec.bridge_proposal_id, revision: rec.revision, operation_id: op.operation_id, adcp_proposal_id: snapshot.proposal_id, view: await this.view(rec, snapshot, rec.principal) } };
    }
    return this.replyFor(rec, op, op.status === "CONFIRMED" && snapshot ? { view: await this.view(rec, snapshot, rec.principal) } : {});
  }

  private replyFor(rec: BridgeProposalRecord, op: OperationRecord, extra: Record<string, unknown> = {}): Reply {
    const status = op.status === "CONFIRMED" ? 200 : op.status === "RECONCILING" ? 202 : UNSETTLED.includes(op.status) ? 502 : op.status === "MANUAL_REVIEW_REQUIRED" ? 503 : 422;
    return { status, pending: UNSETTLED.includes(op.status) || op.status === "MANUAL_REVIEW_REQUIRED", body: { bridge_proposal_id: rec.bridge_proposal_id, revision: rec.revision, state: rec.state, operation: op, ...extra } };
  }

  private async create(principal: string, body: Record<string, any>, clientKey: string, scope: string): Promise<Reply> {
    const stored = await this.cfg.store.getArtifact(String(body.artifact_id));
    if (!stored) return err(404, "bridge.not_found", "Unknown artifact_id.");
    const w = stored.parsed as Wrapper;
    const src = readSource(w, this.cfg.context as BridgeContext);
    const proposal = (src.wrapper.proposal ?? {}) as Record<string, unknown>;
    // A source its profile cannot read goes on to the policy gate, which says why.
    if (!src.unreadable && proposal.seller_id !== this.cfg.seller.seller_id) return err(422, "bridge.authority_missing", "No connector is configured for this seller_id.");
    const ctx = this.ctx(principal, body.brief && proposal.brief_ref ? { [String(proposal.brief_ref)]: String(body.brief) } : {});
    // R3-01: the same authoritative source-policy evaluation as the preview. An offer the preview refuses (withdrawn,
    // legal acceptance required, non-default selections, ...) never reaches the seller.
    const policy = this.sourcePolicy(w, ctx);
    if (policy.refusal) {
      const op = this.newOp({ principal, command: "request", status: "REJECTED_PRE_DISPATCH", report: policy.refusal });
      await this.cfg.store.putOperation(op);
      return { status: 422, body: { operation: op } };
    }
    const build = buildRequestProposals(w, ctx, this.command(principal, clientKey));
    if (!build.request) {
      const op = this.newOp({ principal, command: "request", status: "REJECTED_PRE_DISPATCH", report: build.report });
      await this.cfg.store.putOperation(op);
      return { status: 422, body: { operation: op } };
    }
    // R2-02: the client's commitment, as the exact checks any snapshot must pass before finalize or accept. It is the
    // same set of post-conditions a revise would carry, derived once from the verified artifact and kept on the record.
    const intentBuild = buildRefineProposals(w, { source_proposal_id: "intent", action: "revise" }, ctx, this.command(principal, `${clientKey}:intent`));
    const brand = brandCondition(ctx.buyer?.brand);
    const intent = intentBuild.request ? [...intentBuild.post_conditions, policy.terms!, brand] : undefined;
    // The record exists before dispatch, so recovery has somewhere to land the seller's draft.
    const rec: BridgeProposalRecord = { bridge_proposal_id: newId("bp"), principal, artifact_id: stored.artifact.artifact_id, seller_id: this.cfg.seller.seller_id, revision: 0, snapshots: [], current_proposal_id: "", state: "draft", operations: [], connector: connectorTerms(this.cfg.context), ...(intent ? { intent } : {}), ...(body.brief ? { brief: String(body.brief) } : {}) };
    await this.cfg.store.insertProposal(rec);
    const op = await this.dispatchDurably(rec, "request", "request_proposals", build, null, scope);
    return this.ingressReply((await this.cfg.store.getProposal(rec.bridge_proposal_id))!, op);
  }

  /**
   * The durable dispatch path: intent, outbox row and the proposal's pending marker in one transaction (CAS on the
   * revision); the row marked sent; the seller called; the outcome settled in one transaction.
   */
  private async dispatchDurably(rec: BridgeProposalRecord, command: string, tool: string, build: RequestBuild, sourceDigest: string | null, scope: string | null, allow: string[] = []): Promise<OperationRecord> {
    // R8-02: the brand recorded at creation binds every step, including recovered outcomes.
    const brand = rec.intent?.find((c) => c.id === "intent.brand") ?? (command === "request" ? brandCondition((build.request as Record<string, unknown> | null)?.brand) : undefined);
    const post = brand && !build.post_conditions.some((c) => c.id === "intent.brand") ? [...build.post_conditions, brand] : build.post_conditions;
    const op = this.newOp({
      bridge_proposal_id: rec.bridge_proposal_id, principal: rec.principal, command, tool, status: "DISPATCH_PENDING",
      request: build.request, report: build.report, post_conditions: post, source_digest: sourceDigest,
      ...(allow.length ? { profile_allow: allow } : {}),
    });
    const row: OutboxRow = { outbox_id: newId("ob"), operation_id: op.operation_id, tool, request: build.request!, state: "pending", attempts: 0 };
    const claimed: BridgeProposalRecord = { ...rec, pending_operation: op.operation_id, operations: [...rec.operations, op.operation_id] };
    this.maybeCrash("before_intent");
    // One transaction: the proposal must be at rec.revision with no pending operation, and the idempotency claim must
    // not be linked elsewhere. The loser of a race learns it here, before any seller contact (R2-03).
    if (!(await this.cfg.store.recordIntent(op, row, claimed, rec.revision, scope))) {
      throw new ConcurrentChange(`Proposal ${rec.bridge_proposal_id} is owned by another command or changed since revision ${rec.revision}.`);
    }
    this.maybeCrash("before_dispatch");
    return this.sendRow(op, row);
  }

  /** Mark the row sent, call the seller, settle. Used for a first dispatch and for a row recovered unsent. */
  private async sendRow(op: OperationRecord, row: OutboxRow, trail?: { strategy: string; result: string }): Promise<OperationRecord> {
    if (!(await this.cfg.store.markSent(row.outbox_id))) {
      // R3-03: another worker (recovery, or the original request) already owns this send. Stand down and report
      // whatever it has reached; the outbox row and its reconciliation stay with that worker.
      return (await this.cfg.store.getOperation(op.operation_id)) ?? op;
    }
    const sent: OperationRecord = { ...op, status: "DISPATCHED", dispatched: true };
    await this.cfg.store.putOperation(sent);
    this.maybeCrash("after_dispatch");
    const { status, response } = await this.send(row.tool, row.request);
    this.maybeCrash("after_remote_effect");
    // A request the client refused against the schema never left the bridge (D-54).
    return this.finish(status === "REJECTED_PRE_DISPATCH" ? { ...sent, dispatched: false } : sent, row.outbox_id, status, response, trail);
  }

  /** Settle an operation from a seller answer (direct, task result or reconciliation) and update its proposal. */
  private async finish(op: OperationRecord, outboxId: string | null, status: OperationStatus, response: Record<string, unknown> | null, trail?: { strategy: string; result: string }): Promise<OperationRecord> {
    const rec = op.bridge_proposal_id ? await this.cfg.store.getProposal(op.bridge_proposal_id) : undefined;
    if (!rec) throw new Error(`operation ${op.operation_id} has no proposal`);
    const { final, failures, next, nextState } = this.interpret(this.connector(rec), op.command, status, response, op.post_conditions, op.source_digest, rec.state, op.request, op.profile_allow);
    const settled: OperationRecord = {
      ...op, status: final, response, post_condition_failures: failures,
      ...(final === "RECONCILING" && response?.task_id ? { task_id: String(response.task_id) } : {}),
      ...(trail ? { reconciliation: [...(op.reconciliation ?? []), { at: this.cfg.now(), ...trail }] } : {}),
    };
    const terminal = !UNSETTLED.includes(final) && final !== "MANUAL_REVIEW_REQUIRED";
    const updated: BridgeProposalRecord = { ...rec };
    if (terminal) {
      delete updated.pending_operation;
      if (final === "CONFIRMED") {
        if (next) { updated.snapshots = [...rec.snapshots, next]; updated.current_proposal_id = String(next.proposal_id); }
        updated.state = nextState;
        updated.revision = rec.revision + 1;
      }
    }
    // One transaction: the settled operation, the outbox row, the proposal (still owned by this operation) and, when
    // terminal, the replay reply of every claim linked to it. No crash can separate them (R2-04).
    const reply = terminal ? await this.ingressReply(updated, settled) : undefined;
    if (!(await this.cfg.store.settle(settled, terminal ? outboxId : null, updated, rec.revision, reply ? { status: reply.status, body: reply.body } : undefined))) {
      // R3-03: another worker settled this operation first; its settlement stands and nothing regresses.
      const current = await this.cfg.store.getOperation(op.operation_id);
      if (current && TERMINAL.includes(current.status)) return current;
      throw new ConcurrentChange(`Operation ${op.operation_id} no longer owns proposal ${rec.bridge_proposal_id}.`);
    }
    this.maybeCrash("after_settle");
    return settled;
  }

  private async commandOn(principal: string, id: string, body: Record<string, any>, scope: string): Promise<Reply> {
    const rec = await this.cfg.store.getProposal(id);
    if (!rec || rec.principal !== principal) return err(404, "bridge.not_found", "No such proposal.");
    if (rec.pending_operation) return err(409, "bridge.outcome_unknown", `Operation ${rec.pending_operation} has not settled; reconcile it before sending another command.`, { operation_id: rec.pending_operation });
    if (body.expected_revision !== rec.revision) return err(409, "bridge.revision_conflict", `expected_revision ${String(body.expected_revision)} does not match the current revision ${rec.revision}.`, { revision: rec.revision });
    if (rec.state === "declined" || rec.state === "accepted") return err(409, "bridge.not_live", `The proposal is ${rec.state}.`);
    const wrapper = (await this.wrapperOf(rec.artifact_id))!;
    const current = rec.snapshots.at(-1)!;
    const proposalRef = String((this.terms(wrapper).proposal ?? {}).brief_ref ?? "");
    const ctx = this.ctx(principal, rec.brief && proposalRef ? { [proposalRef]: rec.brief } : {}, rec);
    // R3-01: every commitment step re-runs the source-policy gate (time, state and selections can change the answer).
    if (body.command !== "decline") {
      const policy = this.sourcePolicy(wrapper, ctx);
      if (policy.refusal) {
        const op = this.newOp({ bridge_proposal_id: id, principal, command: String(body.command), status: "REJECTED_PRE_DISPATCH", report: policy.refusal });
        await this.cfg.store.putOperation(op);
        return { status: 422, body: { bridge_proposal_id: id, revision: rec.revision, state: rec.state, operation: op } };
      }
    }
    const cmd = this.command(principal, `${id}:${String(body.command)}:${rec.revision}`);
    let build: RequestBuild;
    let tool: string;
    switch (body.command) {
      case "revise": {
        tool = "refine_proposals";
        build = buildRefineProposals(wrapper, { source_proposal_id: rec.current_proposal_id, action: "revise" }, ctx, cmd);
        // The successor must keep every projected term the revise does not change (product, price, formats).
        const terms = rec.intent?.find((c) => c.id === "intent.terms");
        if (build.request && terms) build = { ...build, post_conditions: [...build.post_conditions, terms] };
        break;
      }
      case "finalize": tool = "refine_proposals"; build = buildRefineProposals(wrapper, { source_proposal_id: rec.current_proposal_id, action: "finalize" }, ctx, cmd); break;
      case "accept": tool = "accept_proposal"; build = buildAcceptProposal(current, ctx, cmd, rec.seller_id); break;
      case "decline": tool = "decline_proposals"; build = buildDeclineProposals(rec.current_proposal_id, String(body.reason ?? ""), body.detail, ctx, cmd, rec.seller_id); break;
      default: return err(400, "bridge.unknown_command", "command must be revise, finalize, accept or decline.");
    }
    // R2-02: finalize and accept are commitment boundaries. The seller's current snapshot must already satisfy the
    // client's recorded commitment (and the profile); skipping revise is fine only when it does.
    if (build.request && (body.command === "finalize" || body.command === "accept")) {
      const failures = rec.intent ? [...checkSuccessor(current, rec.intent), ...termsProfileIssues(current, sellerTermsAllow(this.connector(rec))).map((i) => `profile.${i.rule}:${i.pointer}`)] : ["intent.unrecorded"];
      if (failures.length) {
        const coded = codeFor("intent.not_met");
        build = { ...build, request: null, report: {
          ...build.report, decision: "unsupported", dispatched: false, pre_dispatch_result: "PRE_MUTATION_UNSUPPORTED", projection: null, projection_label: null,
          blocking_reasons: [{ rule: "intent.not_met", pointer: "/commercial_terms", reason: `The seller's current snapshot does not meet the client's commitment: ${[...new Set(failures)].join(", ")}.`, ...coded }],
        } as CompatibilityReport };
      }
    }
    // 1.0: a commitment names the version and the record it binds to (4.1.5). Checked against the view before any dispatch.
    let committing = rec;
    if (build.request && body.command === "accept" && wrapper.profile === PROFILE_ID_V02) {
      const seen = (await this.view(rec, current, principal)).projection as { proposal?: { version?: number }; ext?: { nfa_op_adcp?: { record_digest?: string } } } | null;
      const version = seen?.proposal?.version, digest = seen?.ext?.nfa_op_adcp?.record_digest;
      if (!digest || version === undefined) return err(422, "bridge.projection_incomplete", "The seller's terms have no complete 1.0 view, so there is no record to commit to.");
      if (body.version !== version) return err(409, "bridge.stale_version", `A 1.0 commitment names the current version, ${version}.`, { version });
      if (body.record_digest !== digest) return err(409, "bridge.record_mismatch", "record_digest does not match the binding record at this version.", { version });
      committing = { ...rec, op10_commitment: { proposal_id: rec.current_proposal_id, version, record_digest: digest, at: this.cfg.now() } };
    }
    if (!build.request) {
      const op = this.newOp({ bridge_proposal_id: id, principal, command: String(body.command), tool, status: "REJECTED_PRE_DISPATCH", report: build.report });
      await this.cfg.store.putOperation(op);
      return { status: 422, body: { bridge_proposal_id: id, revision: rec.revision, state: rec.state, operation: op } };
    }
    const op = await this.dispatchDurably(committing, String(body.command), tool, build, String(current.terms_digest), scope);
    return this.ingressReply((await this.cfg.store.getProposal(id))!, op);
  }

  /**
   * Reconcile one unsettled operation (D-15, D-29): poll its task if the seller answered `submitted`; otherwise resend
   * the exact request with the same key, so the seller replays the original outcome; if the key is past the replay
   * window, look an accept up with get_media_buys. Absence is not proof of failure: anything still undetermined goes to
   * manual review. A new key is never tried.
   */
  async reconcileOperation(opId: string): Promise<OperationRecord> {
    const op = (await this.cfg.store.getOperation(opId))!;
    const outboxId = (await this.cfg.store.openOutbox()).find((r) => r.operation_id === opId)?.outbox_id ?? null;
    if (op.task_id) {
      // R8-01: ask for the terminal result (include_result defaults to false) in the operation's account scope; the
      // client validates that result against the originating tool's response schema.
      const account = this.cfg.principals[op.principal]?.account;
      const r = await this.send("get_task_status", { task_id: op.task_id, include_result: true, ...(account ? { account } : {}) });
      const t = r.response ?? {};
      const trail = (result: string) => ({ strategy: "get_task_status", result });
      const polling = { ...op.response, task_id: op.task_id };
      // R8-04: a failed lookup proves nothing about the task. A transient one is retried; anything else escalates.
      // (A poll reporting a failed task is a successful lookup: `send` reads its status "failed" as a rejection.)
      if (r.status !== "CONFIRMED" && !(r.status === "REJECTED_BY_UPSTREAM" && !t.adcp_error && t.task_id)) {
        if (t.invalid_response) return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", t, trail("the task status answer fails the 3.2.12 schema"));
        const e = (t.adcp_error ?? {}) as Record<string, unknown>;
        if (r.status === "OUTCOME_UNKNOWN" || e.recovery === "transient") return this.finish(op, outboxId, "RECONCILING", polling, trail(`lookup ${r.status}; still polling`));
        return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", t, trail(`lookup refused (${String(e.code)}); the task's outcome is undetermined`));
      }
      if (t.task_id !== op.task_id || t.task_type !== op.tool) return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", t, trail(`the poll answered for ${String(t.task_type)} task ${String(t.task_id)}, not ${String(op.tool)} task ${op.task_id}`));
      // C-02: status, canonical result and error summary must agree (the shared classifier); a conflict, including a
      // completed task whose result is still in flight, keeps the fence for manual review.
      const c = classifyTaskTerminal(t);
      if (c.outcome === "success") return this.finish(op, outboxId, "CONFIRMED", c.result, trail("completed"));
      if (c.outcome === "failure") return this.finish(op, outboxId, "REJECTED_BY_UPSTREAM", t, trail(c.reason));
      if (c.outcome === "conflict") return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", t, trail(`${c.reason}; conflicting evidence`));
      if (c.outcome === "canceled") return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", t, trail(c.reason));
      return this.finish(op, outboxId, "RECONCILING", polling, trail(String(t.status)));
    }
    if (!op.request || !op.tool) throw new Error(`operation ${opId} has no stored request`);
    // security.mdx: past the declared replay window a resend may be treated as new, so check the natural key instead.
    const pastWindow = this.pastReplayWindow(op);
    let lastAnswer: Record<string, unknown> | null = null;
    if (!pastWindow) {
      const replay = await this.send(op.tool, op.request);
      if (replay.status === "RECONCILING") {
        await this.finish(op, outboxId, "RECONCILING", replay.response, { strategy: "exact_replay", result: "submitted; polling the task" });
        return this.reconcileOperation(opId);
      }
      if (replay.status === "OUTCOME_UNKNOWN") return this.finish(op, outboxId, "OUTCOME_UNKNOWN", replay.response, { strategy: "exact_replay", result: "no answer" });
      const error = (replay.response?.adcp_error ?? {}) as Record<string, unknown>;
      // Rule 9: the original may still be executing; a transient error is not proof of failure either.
      if (error.code === "IDEMPOTENCY_IN_FLIGHT" || error.recovery === "transient") {
        return this.finish(op, outboxId, "OUTCOME_UNKNOWN", replay.response, { strategy: "exact_replay", result: `${String(error.code)}: still undetermined` });
      }
      if (error.code !== "IDEMPOTENCY_EXPIRED") {
        return this.finish(op, outboxId, replay.status, replay.response, { strategy: "exact_replay", result: replay.response?.replayed === true ? "the seller replayed the original outcome" : `the seller answered ${replay.status}` });
      }
      lastAnswer = replay.response;
    }
    const why = pastWindow ? "past the declared replay window, so not resent" : "IDEMPOTENCY_EXPIRED";
    if (op.command === "accept") {
      const look = await this.findAcceptedBuys(String(op.request?.proposal_id));
      const buys = look.buys;
      // Uniqueness is only known after the whole listing was read; an unfinished scan never confirms (D-54).
      // R8-03: the compact fields must agree with the nested accepted snapshot before it is evidence of anything.
      const inconsistent = buys.flatMap((b) => readBackBindingIssues(b));
      if (look.status === "CONFIRMED" && look.complete && buys.length === 1 && !inconsistent.length) {
        const b = buys[0]!;
        const evidence = { status: b.status, media_buy_id: b.media_buy_id, revision: b.revision, confirmed_at: b.confirmed_at, accepted_proposal: b.accepted_proposal, packages: b.packages };
        return this.finish(op, outboxId, "CONFIRMED", evidence, { strategy: "get_media_buys", result: `${why}; accepted as ${String(b.media_buy_id)}` });
      }
      return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", look.response, { strategy: "get_media_buys", result: `${why}; ${buys.length} matching media buys${look.complete ? "" : ` in an incomplete listing (${look.incomplete})`}${inconsistent.length ? `; inconsistent read-back (${[...new Set(inconsistent)].join(", ")})` : ""}; absence does not prove failure` });
    }
    return this.finish(op, outboxId, "MANUAL_REVIEW_REQUIRED", lastAnswer, { strategy: pastWindow ? "none" : "exact_replay", result: `${why}; AdCP 3.2 has no read-back for ${op.command}` });
  }

  /**
   * The natural-key read-back for an acceptance: every media buy whose accepted_proposal_id is this proposal. The id
   * the acceptance would have returned may be lost with it, so the lookup lists buys in every status (3.2.12 defaults
   * status_filter to ["active"], which would miss a buy pending creatives) and follows cursors, up to a bound. The
   * listing is complete only when the seller reports no more pages; a bound reached, a missing cursor or a repeated
   * cursor leaves it incomplete.
   */
  private async findAcceptedBuys(proposalId: string): Promise<{ status: OperationStatus; response: Record<string, unknown> | null; buys: Record<string, any>[]; complete: boolean; incomplete?: string }> {
    const statuses = ["pending_creatives", "pending_start", "active", "paused", "completed", "rejected", "canceled"];
    const buys: Record<string, any>[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    let last: { status: OperationStatus; response: Record<string, unknown> | null } = { status: "OUTCOME_UNKNOWN", response: null };
    for (let page = 0; page < 20; page++) {
      last = await this.send("get_media_buys", { adcp_version: "3.2", status_filter: statuses, pagination: { max_results: 100, ...(cursor ? { cursor } : {}) } });
      if (last.status !== "CONFIRMED") return { ...last, buys, complete: false, incomplete: "a page was not read" };
      buys.push(...((last.response?.media_buys ?? []) as Record<string, any>[]).filter((b) => b.accepted_proposal_id === proposalId));
      const pg = (last.response?.pagination ?? {}) as { has_more?: boolean; cursor?: string };
      if (!pg.has_more) return { ...last, buys, complete: true };
      if (!pg.cursor) return { ...last, buys, complete: false, incomplete: "has_more without a cursor" };
      if (seen.has(pg.cursor)) return { ...last, buys, complete: false, incomplete: "repeated cursor" };
      seen.add(pg.cursor);
      cursor = pg.cursor;
    }
    return { ...last, buys, complete: false, incomplete: "more than 20 pages" };
  }

  /** True when the first send may be older than the seller's declared replay window, less the 60 s skew allowance. */
  private pastReplayWindow(op: OperationRecord): boolean {
    const ttl = this.cfg.context.seller_capabilities?.replay_ttl_seconds;
    if (typeof ttl !== "number") return true;
    return Date.parse(this.cfg.now()) - Date.parse(op.at) > (ttl - 60) * 1000;
  }

  private async reconcileRoute(principal: string, role: Role, opId: string): Promise<Reply> {
    const op = await this.cfg.store.getOperation(opId);
    if (!op || (op.principal !== principal && role !== "operator")) return err(404, "bridge.not_found", "No such operation.");
    if (!UNSETTLED.includes(op.status)) return err(409, "bridge.not_unknown", `Operation ${opId} is ${op.status}; only an unsettled outcome is reconciled.`);
    const rec = op.bridge_proposal_id ? await this.cfg.store.getProposal(op.bridge_proposal_id) : undefined;
    if (!rec || rec.pending_operation !== opId) return err(409, "bridge.not_unknown", "The operation is not the proposal's pending operation.");
    const settled = await this.settleOpen(op);
    const after = (await this.cfg.store.getProposal(rec.bridge_proposal_id))!;
    const reply = this.replyFor(after, settled, { replayed_by_seller: settled.response?.replayed === true });
    return { ...reply, pending: false }; // the reconcile request itself is complete, whatever the operation became
  }

  /** Finish one unsettled operation: an unsent row is sent (its first send); anything else is reconciled. */
  private async settleOpen(op: OperationRecord): Promise<OperationRecord> {
    const row = (await this.cfg.store.openOutbox()).find((r) => r.operation_id === op.operation_id);
    if (row?.state === "pending") return this.sendRow(op, row, { strategy: "outbox_send", result: "intent recorded before a crash; sent now for the first time" });
    return this.reconcileOperation(op.operation_id);
  }

  /**
   * For another ingress (the IAB facade, Direction C): run one command on a proposal record through the same durable
   * path, post-conditions and reconciliation as the Bridge API. The caller owns its own idempotency.
   */
  async dispatchOn(recId: string, command: string, tool: string, build: RequestBuild, sourceDigest: string | null, opts: { profile_allow?: string[] } = {}): Promise<OperationRecord> {
    const rec = await this.cfg.store.getProposal(recId);
    if (!rec) throw new Error(`no proposal ${recId}`);
    if (rec.pending_operation) throw new ConcurrentChange(`operation ${rec.pending_operation} has not settled`);
    return this.dispatchDurably(rec, command, tool, build, sourceDigest, null, opts.profile_allow ?? []);
  }

  /** Try to settle one unsettled operation now (send if never sent, otherwise reconcile). */
  async settleOperation(opId: string): Promise<OperationRecord> {
    const op = await this.cfg.store.getOperation(opId);
    if (!op) throw new Error(`no operation ${opId}`);
    return UNSETTLED.includes(op.status) ? this.settleOpen(op) : op;
  }

  /** Finish every open outbox row (on startup after a crash, or on operator request). */
  async recover(): Promise<{ recovered: { operation_id: string; status: OperationStatus }[] }> {
    const recovered: { operation_id: string; status: OperationStatus }[] = [];
    for (const row of await this.cfg.store.openOutbox()) {
      const op = await this.cfg.store.getOperation(row.operation_id);
      if (!op || !UNSETTLED.includes(op.status)) continue;
      try {
        const settled = await this.settleOpen(op);
        recovered.push({ operation_id: settled.operation_id, status: settled.status });
      } catch (e) {
        // Another worker is settling this row; recovery stays usable for the rest of the queue (R3-03).
        if (!(e instanceof ConcurrentChange)) throw e;
        const current = await this.cfg.store.getOperation(op.operation_id);
        recovered.push({ operation_id: op.operation_id, status: current?.status ?? op.status });
      }
    }
    return { recovered };
  }

  /** Operator decision on an operation under manual review, with the evidence it rests on. */
  private async resolve(principal: string, opId: string, body: Record<string, any>, scope: string): Promise<Reply> {
    const op = await this.cfg.store.getOperation(opId);
    if (!op) return err(404, "bridge.not_found", "No such operation.");
    if (op.status !== "MANUAL_REVIEW_REQUIRED") return err(409, "bridge.not_in_review", `Operation ${opId} is ${op.status}.`);
    if (!["executed", "not_executed"].includes(body.outcome) || typeof body.evidence !== "string" || !body.evidence) {
      return err(400, "bridge.resolution_invalid", "Send outcome executed or not_executed, and the evidence it rests on.");
    }
    const outboxId = (await this.cfg.store.openOutbox()).find((r) => r.operation_id === opId)?.outbox_id ?? null;
    const rec = (await this.cfg.store.getProposal(op.bridge_proposal_id!))!;
    const updated: BridgeProposalRecord = { ...rec };
    delete updated.pending_operation;
    // The decision is recorded; without a seller snapshot the proposal state does not advance.
    const resolved: OperationRecord = { ...op, status: "RESOLVED_BY_OPERATOR", reconciliation: [...(op.reconciliation ?? []), { at: this.cfg.now(), strategy: `operator:${principal}`, result: `${String(body.outcome)}: ${String(body.evidence)}` }] };
    // R8-13: the decision, the buyer keys' replies and the operator key's own reply in one transaction.
    const reply = { status: 200, body: { operation: resolved, proposal_state: updated.state, note: "Recorded. The proposal does not advance without a seller snapshot." } };
    if (!(await this.cfg.store.settle(resolved, outboxId, updated, rec.revision, resolvedReply(opId), { scope, ...reply }))) throw new Error("The proposal changed concurrently.");
    return reply;
  }

  private async readProposal(principal: string, role: Role, id: string): Promise<Reply> {
    const rec = await this.cfg.store.getProposal(id);
    if (!rec || (rec.principal !== principal && role !== "operator")) return err(404, "bridge.not_found", "No such proposal.");
    const snapshot = rec.snapshots.at(-1);
    return { status: 200, body: { ...rec, view: snapshot ? ((await this.view(rec, snapshot, rec.principal)) as CompatibilityReport) : null } };
  }
}

/**
 * D-61: the connector terms one negotiation is evaluated under, with the defaults stated, recorded at its creation. An
 * unset revision is recorded as null, so a later live revision cannot fill it in (D61-01).
 */
export function connectorTerms(ctx: Pick<BridgeContext, "connector_revision" | "seller_terms" | "purchase_formats">): ConnectorTerms {
  return {
    connector_revision: ctx.connector_revision ?? null,
    seller_terms: ctx.seller_terms ?? "spend_only",
    purchase_formats: ctx.purchase_formats ?? "explicit",
  };
}

export async function startBridgeApi(cfg: BridgeApiConfig, port = 0): Promise<{ url: string; http: HttpServer; api: BridgeApi; close: () => Promise<void> }> {
  const api = new BridgeApi(cfg);
  await cfg.store.recordConnectorRevision(String(cfg.context.connector_revision ?? "unknown"), cfg.context.seller_capabilities ?? {}, cfg.now());
  const http = createHttpServer((req, res) => { void api.handle(req, res); });
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const addr = http.address();
  return { url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}`, http, api, close: () => new Promise((r) => http.close(() => r())) };
}
