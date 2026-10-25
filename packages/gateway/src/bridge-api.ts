// Direction B ingress: the private Bridge API (/bridge/v1/*), a project interface, not an IAB or AdCP endpoint. A
// Bridge Profile client sends OpenProposal artifacts and commands; the bridge calls a native AdCP seller over MCP with
// its own credential (the client's token never crosses that boundary) and keeps the seller's snapshots as authority.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import {
  buildAcceptProposal, buildDeclineProposals, buildRefineProposals, buildRequestProposals, checkSuccessor, compatibilityReport,
  evaluateAdcp, evaluateOp, ingestArtifact, jcs, Policy, type BridgeCommand, type CompatibilityReport, type RequestBuild,
} from "@nfa-op-adcp/core";
import { manifest, PROFILE_ID, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import type { BridgeProposalRecord, OperationRecord, OperationStatus, PostConditionRecord, Store } from "./store.ts";

export interface BridgeApiConfig {
  now: () => string;
  store: Store;
  /** Bridge API bearer token -> principal. Generated at startup; never stored in the repository. */
  tokens: Map<string, string>;
  principals: Record<string, { account: { account_id: string }; brand: { domain: string } }>;
  /** The native AdCP seller this connector reaches, with the gateway's own MCP client. */
  seller: { seller_id: string; endpoint: string; client: SellerClient };
  /** Verified context: identity map, catalog for the seller's products, format map, seller capabilities. */
  context: Omit<BridgeContext, "evaluated_at" | "buyer" | "brief_text">;
}

/** The connector's view of a seller: an AdCP tool call that returns the typed response body (AdcpClient implements it). */
export interface SellerClient {
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const KEY = /^[A-Za-z0-9_.:-]{16,255}$/;
type Reply = { status: number; body: unknown };
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: { code, message, ...extra } } });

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
  private seq = 0;

  constructor(cfg: BridgeApiConfig) {
    this.cfg = cfg;
  }

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${String(this.seq).padStart(4, "0")}`;
  }

  private ctx(principal: string, briefText: Record<string, string> = {}): BridgeContext {
    const p = this.cfg.principals[principal]!;
    return { ...this.cfg.context, evaluated_at: this.cfg.now(), buyer: { account: p.account, brand: p.brand, authenticated: true }, brief_text: briefText } as BridgeContext;
  }

  /** Downstream identity for one logical command: stable across client retries (D-14). */
  private command(principal: string, clientKey: string): BridgeCommand {
    return { command_id: createHash("sha256").update(`${principal}\u0000${clientKey}`).digest("hex"), principal, provider: this.cfg.seller.endpoint };
  }

  private record(op: Omit<OperationRecord, "operation_id" | "at" | "evidence" | "post_conditions" | "source_digest" | "tool"> & Partial<Pick<OperationRecord, "post_conditions" | "source_digest" | "tool">>): OperationRecord {
    const full: OperationRecord = { post_conditions: [], source_digest: null, tool: null, ...op, operation_id: this.id("op"), at: this.cfg.now(), evidence: "fixture" };
    this.cfg.store.putOperation(full);
    return full;
  }

  /** Dispatch a pre-validated request. A transport failure is an unknown outcome, never a rejection (D-15). */
  private async dispatch(tool: string, build: RequestBuild): Promise<{ status: OperationStatus; response: Record<string, unknown> | null }> {
    if (!build.request) return { status: "REJECTED_PRE_DISPATCH", response: null };
    try {
      const response = await this.cfg.seller.client.call(tool, build.request);
      return { status: response.status === "failed" ? "REJECTED_BY_UPSTREAM" : "CONFIRMED", response };
    } catch (e) {
      return { status: "OUTCOME_UNKNOWN", response: { transport_error: (e as Error).message } };
    }
  }

  private view(rec: BridgeProposalRecord, snapshot: Record<string, unknown>, principal: string) {
    const w = rec.wrapper as { proposal: Record<string, unknown>; line_items: Record<string, unknown>[] };
    const li = w.line_items[0] ?? {};
    const ctx: BridgeContext = {
      ...this.ctx(principal),
      bridge_records: { [String(snapshot.proposal_id)]: {
        adcp_proposal_id: String(snapshot.proposal_id), op_proposal_id: String(w.proposal.proposal_id), brief_ref: w.proposal.brief_ref as string | undefined,
        commitment_idempotency_key: (li.commitment as Record<string, unknown> | undefined)?.idempotency_key as string | undefined, correlation_id: li.correlation_id as string | undefined,
      } },
      acceptance_records: rec.state === "accepted" ? [String(snapshot.proposal_id)] : [],
    };
    const ev = evaluateAdcp(`bridge proposal ${rec.bridge_proposal_id}`, snapshot, ctx, "fixture", this.cfg.seller.endpoint);
    return compatibilityReport(ev, { ctx, operation: "inspect" });
  }

  /** Effectful POSTs need a caller key: exact replay returns the stored reply; a changed payload conflicts (D-14). */
  private async idempotent(principal: string, req: IncomingMessage, path: string, body: unknown, run: () => Promise<Reply>): Promise<Reply & { replayed?: boolean }> {
    const key = String(req.headers["idempotency-key"] ?? "");
    if (!KEY.test(key)) return err(400, "bridge.idempotency_key_required", "Send an Idempotency-Key header of 16-255 characters from [A-Za-z0-9_.:-].");
    const scope = JSON.stringify([principal, key]);
    const fingerprint = createHash("sha256").update(jcs([req.method, path, body])).digest("hex");
    const prior = this.cfg.store.getIdempotency(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) return err(409, "bridge.idempotency_conflict", "This Idempotency-Key was used with a different request.");
      if (prior.status === 0) return err(409, "bridge.idempotency_in_flight", "The first request with this key is still running; retry later with the same key.");
      return { status: prior.status, body: prior.body, replayed: true };
    }
    this.cfg.store.putIdempotency(scope, { fingerprint, status: 0, body: null }); // claim before any await
    const reply = await run();
    this.cfg.store.putIdempotency(scope, { fingerprint, status: reply.status, body: reply.body });
    return reply;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (r: Reply & { replayed?: boolean }) => {
      res.writeHead(r.status, { "content-type": "application/json", ...(r.replayed ? { "idempotent-replayed": "true" } : {}) }).end(JSON.stringify(r.body));
    };
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const principal = token ? this.cfg.tokens.get(token) : undefined;
    if (!principal || !this.cfg.principals[principal]) return send(err(401, "bridge.unauthenticated", "A valid bearer token is required."));
    const path = (req.url ?? "").split("?")[0] ?? "";
    let body: Record<string, any> = {};
    if (req.method === "POST") {
      try { body = (await readJson(req)) as Record<string, any>; } catch { return send(err(400, "bridge.invalid_json", "The request body is not valid JSON.")); }
    }
    try {
      if (req.method === "GET" && path === "/bridge/v1/capabilities") return send(this.capabilities());
      if (req.method === "POST" && path === "/bridge/v1/artifacts") return send(this.ingest(principal, body));
      if (req.method === "POST" && path === "/bridge/v1/projections") return send(this.project(principal, body));
      if (req.method === "POST" && path === "/bridge/v1/proposals") return send(await this.idempotent(principal, req, path, body, () => this.create(principal, body, String(req.headers["idempotency-key"]))));
      let m = /^\/bridge\/v1\/proposals\/([^/]+)\/commands$/.exec(path);
      if (req.method === "POST" && m) return send(await this.idempotent(principal, req, path, body, () => this.commandOn(principal, m![1]!, body)));
      m = /^\/bridge\/v1\/operations\/([^/]+)\/reconcile$/.exec(path);
      if (req.method === "POST" && m) return send(await this.idempotent(principal, req, path, body, () => this.reconcile(principal, m![1]!)));
      m = /^\/bridge\/v1\/proposals\/([^/]+)$/.exec(path);
      if (req.method === "GET" && m) return send(this.readProposal(principal, m[1]!));
      m = /^\/bridge\/v1\/operations\/([^/]+)$/.exec(path);
      if (req.method === "GET" && m) {
        const op = this.cfg.store.getOperation(m[1]!);
        return send(op && op.principal === principal ? { status: 200, body: op } : err(404, "bridge.not_found", "No such operation."));
      }
      return send(err(404, "bridge.not_found", "No such route."));
    } catch (e) {
      return send(err(500, "bridge.internal", (e as Error).message));
    }
  }

  private capabilities(): Reply {
    const caps = this.cfg.context.seller_capabilities;
    return { status: 200, body: {
      api: "nfa-op-adcp bridge API v1 (project interface, not an IAB or AdCP endpoint)", profile_id: PROFILE_ID, mapping_version: manifest.manifest_version,
      operations: ["artifacts", "projections", "proposals", "commands:revise", "commands:finalize", "commands:accept", "commands:decline"],
      store: { durable: this.cfg.store.durable }, evidence: "fixture",
      sellers: [{ seller_id: this.cfg.seller.seller_id, adcp_version: caps?.adcp_version, lifecycle_tools: caps?.lifecycle_tools, supported_dimensions: caps?.supported_dimensions }],
    } };
  }

  private ingest(principal: string, body: Record<string, any>): Reply {
    if (typeof body.content !== "string") return err(400, "bridge.artifact_rejected", "Send the artifact as a UTF-8 string in `content`.");
    const r = ingestArtifact({
      bytes: new TextEncoder().encode(body.content), content_type: String(body.content_type ?? ""), source: body.source ?? { protocol: "openproposal", version: "3.0-draft-1" },
      retrieved_at: this.cfg.now(), retrieved_from: "bridge-api:/bridge/v1/artifacts", authenticated_source: principal,
    });
    if (!r.ok) return err(422, "bridge.artifact_rejected", "The artifact was refused.", { reasons: r.reasons, artifact_id: r.artifact_id });
    this.cfg.store.putArtifact(r.artifact, r.parsed);
    return { status: 201, body: { artifact_id: r.artifact.artifact_id, byte_length: r.artifact.byte_length } };
  }

  private wrapperOf(artifactId: unknown): Wrapper | undefined {
    return this.cfg.store.getArtifact(String(artifactId))?.parsed as Wrapper | undefined;
  }

  /** Pure projection for inspection: no seller call (operation `project`, dispatched false). */
  private project(principal: string, body: Record<string, any>): Reply {
    const w = this.wrapperOf(body.artifact_id);
    const stored = this.cfg.store.getArtifact(String(body.artifact_id));
    if (!w || !stored) return err(404, "bridge.not_found", "Unknown artifact_id.");
    const ctx = this.ctx(principal, body.brief ? { [String((w.proposal ?? {}).brief_ref)]: String(body.brief) } : {});
    const ev = evaluateOp("projection", w, ctx, this.policy, "fixture");
    const report = compatibilityReport(ev, { ctx, artifact: stored.artifact, source: { proposal: w.proposal ?? {}, line_item: (w.line_items?.[0] ?? {}) as Record<string, unknown> } });
    return { status: 200, body: report };
  }

  private async create(principal: string, body: Record<string, any>, clientKey: string): Promise<Reply> {
    const stored = this.cfg.store.getArtifact(String(body.artifact_id));
    const w = stored?.parsed as Wrapper | undefined;
    if (!w || !stored) return err(404, "bridge.not_found", "Unknown artifact_id.");
    const proposal = (w.proposal ?? {}) as Record<string, unknown>;
    if (proposal.seller_id !== this.cfg.seller.seller_id) return err(422, "bridge.authority_missing", "No connector is configured for this seller_id.");
    const ctx = this.ctx(principal, body.brief && proposal.brief_ref ? { [String(proposal.brief_ref)]: String(body.brief) } : {});
    const build = buildRequestProposals(w, ctx, this.command(principal, clientKey));
    const { status, response } = await this.dispatch("request_proposals", build);
    const draft = (response?.proposals as Record<string, unknown>[] | undefined)?.[0];
    if (status !== "CONFIRMED" || !draft) {
      const op = this.record({ bridge_proposal_id: null, principal, command: "request", status: status === "CONFIRMED" ? "REJECTED_BY_UPSTREAM" : status, dispatched: status !== "REJECTED_PRE_DISPATCH", request: build.request, response, report: build.report, post_condition_failures: [] });
      return { status: status === "OUTCOME_UNKNOWN" ? 502 : 422, body: { operation: op } };
    }
    const rec: BridgeProposalRecord = {
      bridge_proposal_id: this.id("bp"), principal, artifact_id: stored.artifact.artifact_id, seller_id: this.cfg.seller.seller_id, wrapper: w,
      revision: 1, snapshots: [draft], current_proposal_id: String(draft.proposal_id), state: "draft", operations: [],
    };
    const op = this.record({ bridge_proposal_id: rec.bridge_proposal_id, principal, command: "request", status, dispatched: true, request: build.request, response, report: build.report, post_condition_failures: [] });
    rec.operations.push(op.operation_id);
    this.cfg.store.putProposal(rec);
    return { status: 201, body: { bridge_proposal_id: rec.bridge_proposal_id, revision: rec.revision, operation_id: op.operation_id, adcp_proposal_id: draft.proposal_id, view: this.view(rec, draft, principal) } };
  }

  /** Interpret a seller response for a command: the same checks for a direct call and for a reconciliation. */
  private settle(command: string, status: OperationStatus, response: Record<string, unknown> | null, post: PostConditionRecord[], sourceDigest: string | null, state: BridgeProposalRecord["state"]) {
    let final: OperationStatus = status;
    let failures: string[] = [];
    let next: Record<string, unknown> | undefined;
    let nextState = state;
    if (status === "CONFIRMED" && response) {
      const result = (response.results as Record<string, any>[] | undefined)?.[0];
      if (command === "revise") {
        if (result?.outcome === "revised") next = result.proposals?.[0]; else final = "REJECTED_BY_UPSTREAM";
      } else if (command === "finalize") {
        if (result?.outcome === "finalized") { next = result.proposal; nextState = "committed"; } else final = "REJECTED_BY_UPSTREAM";
      } else if (command === "accept") {
        next = response.accepted_proposal as Record<string, unknown> | undefined; nextState = "accepted";
      } else if (command === "decline") {
        if (result?.outcome === "declined") nextState = "declined"; else final = "REJECTED_BY_UPSTREAM";
      }
      if (final === "CONFIRMED" && command !== "decline") {
        failures = checkSuccessor(command === "accept" ? response : (next ?? {}), post, sourceDigest ?? undefined);
        if (failures.length) final = "SUCCESSOR_REJECTED";
      }
    }
    return { final, failures, next, nextState };
  }

  private apply(rec: BridgeProposalRecord, final: OperationStatus, next: Record<string, unknown> | undefined, nextState: BridgeProposalRecord["state"]) {
    if (final !== "CONFIRMED") return;
    if (next) { rec.snapshots.push(next); rec.current_proposal_id = String(next.proposal_id); }
    rec.state = nextState;
    rec.revision += 1;
  }

  private async commandOn(principal: string, id: string, body: Record<string, any>): Promise<Reply> {
    const rec = this.cfg.store.getProposal(id);
    if (!rec || rec.principal !== principal) return err(404, "bridge.not_found", "No such proposal.");
    if (rec.pending_unknown) return err(409, "bridge.outcome_unknown", `Operation ${rec.pending_unknown} has an unknown outcome; reconcile it before sending another command.`, { operation_id: rec.pending_unknown });
    if (body.expected_revision !== rec.revision) return err(409, "bridge.revision_conflict", `expected_revision ${String(body.expected_revision)} does not match the current revision ${rec.revision}.`, { revision: rec.revision });
    if (rec.state === "declined" || rec.state === "accepted") return err(409, "bridge.not_live", `The proposal is ${rec.state}.`);
    const current = rec.snapshots[rec.snapshots.length - 1]!;
    const ctx = this.ctx(principal);
    const cmd = this.command(principal, `${id}:${String(body.command)}:${rec.revision}`);
    let build: RequestBuild;
    let tool: string;
    switch (body.command) {
      case "revise": tool = "refine_proposals"; build = buildRefineProposals(rec.wrapper, { source_proposal_id: rec.current_proposal_id, action: "revise" }, ctx, cmd); break;
      case "finalize": tool = "refine_proposals"; build = buildRefineProposals(rec.wrapper, { source_proposal_id: rec.current_proposal_id, action: "finalize" }, ctx, cmd); break;
      case "accept": tool = "accept_proposal"; build = buildAcceptProposal(current, ctx, cmd, rec.seller_id); break;
      case "decline": tool = "decline_proposals"; build = buildDeclineProposals(rec.current_proposal_id, String(body.reason ?? ""), body.detail, ctx, cmd, rec.seller_id); break;
      default: return err(400, "bridge.unknown_command", "command must be revise, finalize, accept or decline.");
    }
    const { status, response } = await this.dispatch(tool, build);
    const sourceDigest = String(current.terms_digest);
    const { final, failures, next, nextState } = this.settle(String(body.command), status, response, build.post_conditions, sourceDigest, rec.state);
    const op = this.record({
      bridge_proposal_id: id, principal, command: String(body.command), tool, status: final, dispatched: status !== "REJECTED_PRE_DISPATCH",
      request: build.request, response, report: build.report, post_conditions: build.post_conditions, source_digest: sourceDigest, post_condition_failures: failures,
    });
    rec.operations.push(op.operation_id);
    if (final === "OUTCOME_UNKNOWN") rec.pending_unknown = op.operation_id; // block conflicting commands until reconciled
    this.apply(rec, final, next, nextState);
    if (!this.cfg.store.replaceProposal(rec, body.expected_revision)) return err(409, "bridge.revision_conflict", "The proposal changed concurrently.");
    const httpStatus = final === "CONFIRMED" ? 200 : final === "OUTCOME_UNKNOWN" ? 502 : 422;
    const snapshot = rec.snapshots[rec.snapshots.length - 1]!;
    return { status: httpStatus, body: { bridge_proposal_id: id, revision: rec.revision, state: rec.state, operation: op, view: final === "CONFIRMED" ? this.view(rec, snapshot, principal) : undefined } };
  }

  /**
   * Reconcile an OUTCOME_UNKNOWN operation (D-15, first step): re-send the exact stored request with the same derived
   * key. Under the seller's idempotency contract this replays the original outcome instead of executing again; the
   * result passes the same post-conditions as a direct call. No new key and no different method are ever tried.
   */
  private async reconcile(principal: string, opId: string): Promise<Reply> {
    const op = this.cfg.store.getOperation(opId);
    if (!op || op.principal !== principal) return err(404, "bridge.not_found", "No such operation.");
    if (op.status !== "OUTCOME_UNKNOWN" || !op.request || !op.tool) return err(409, "bridge.not_unknown", `Operation ${opId} is ${op.status}; only an unknown outcome is reconciled.`);
    const rec = op.bridge_proposal_id ? this.cfg.store.getProposal(op.bridge_proposal_id) : undefined;
    if (!rec || rec.pending_unknown !== opId) return err(409, "bridge.not_unknown", "The operation is not the proposal's pending unknown outcome.");
    let status: OperationStatus;
    let response: Record<string, unknown> | null;
    try {
      response = await this.cfg.seller.client.call(op.tool, op.request);
      status = response.status === "failed" ? "REJECTED_BY_UPSTREAM" : "CONFIRMED";
    } catch (e) {
      return { status: 502, body: { operation: op, reconciliation: "still_unknown", detail: (e as Error).message } };
    }
    const { final, failures, next, nextState } = this.settle(op.command, status, response, op.post_conditions, op.source_digest, rec.state);
    const r = this.record({
      bridge_proposal_id: rec.bridge_proposal_id, principal, command: `reconcile:${op.command}`, tool: op.tool, status: final, dispatched: true,
      request: op.request, response, report: op.report, post_conditions: op.post_conditions, source_digest: op.source_digest, post_condition_failures: failures, reconciles: opId,
    });
    this.cfg.store.putOperation({ ...op, reconciled_by: r.operation_id });
    rec.operations.push(r.operation_id);
    delete rec.pending_unknown;
    const expected = rec.revision;
    this.apply(rec, final, next, nextState);
    if (!this.cfg.store.replaceProposal(rec, expected)) return err(409, "bridge.revision_conflict", "The proposal changed concurrently.");
    return { status: final === "CONFIRMED" ? 200 : 422, body: { bridge_proposal_id: rec.bridge_proposal_id, revision: rec.revision, state: rec.state, operation: r, replayed_by_seller: response?.replayed === true } };
  }

  private readProposal(principal: string, id: string): Reply {
    const rec = this.cfg.store.getProposal(id);
    if (!rec || rec.principal !== principal) return err(404, "bridge.not_found", "No such proposal.");
    const snapshot = rec.snapshots[rec.snapshots.length - 1]!;
    const { wrapper: _w, ...summary } = rec;
    return { status: 200, body: { ...summary, view: this.view(rec, snapshot, principal) as CompatibilityReport } };
  }
}

export async function startBridgeApi(cfg: BridgeApiConfig, port = 0): Promise<{ url: string; http: HttpServer; api: BridgeApi; close: () => Promise<void> }> {
  const api = new BridgeApi(cfg);
  const http = createServer((req, res) => { void api.handle(req, res); });
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const addr = http.address();
  return { url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}`, http, api, close: () => new Promise((r) => http.close(() => r())) };
}
