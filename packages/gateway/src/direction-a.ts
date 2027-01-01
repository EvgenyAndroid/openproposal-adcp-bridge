// Direction A: the bridge as an AdCP 3.2 seller agent over an OpenProposal-backed seller (PROPOSAL §6). The OP
// backend is a FIXTURE: a seller-authorized OpenProposal offer plus a simulated hold and booking connector. The bridge
// acts only under that configured seller authority; every effect is simulated.
import { createHash } from "node:crypto";
import { adcpError, ADCP_WIRE_VERSION, type AdcpBody, type CallContext, type ToolHandler } from "@nfa-op-adcp/adcp-binding";
import { compatibilityReport, dec, evaluateOp, jcs, Policy, type CompatibilityReport } from "@nfa-op-adcp/core";
import { manifest, PROFILE_ID, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";

export interface OpBackedSellerConfig {
  now: () => string;
  /** The seller's OpenProposal offer, including its explicit default composition (fixture convention, D-26). */
  offer: Wrapper;
  /** Verified seller context: identity map, catalog, format map, capabilities. Buyer fields are filled per principal. */
  context: Omit<BridgeContext, "evaluated_at" | "buyer" | "brief_text">;
  /** Authenticated principal -> the account and brand it may act for. */
  accounts: Record<string, { account: { account_id: string }; brand: { domain: string } }>;
}

/** Simulated backend evidence (D-08): a hold needs owner, scope, expiry and acknowledgement. */
export interface HoldReceipt { hold_id: string; owner: string; scope: "proposal"; expires_at: string; acknowledged_at: string; simulated: true }

interface Rec {
  adcp: AdcpBody;
  wrapper: Wrapper;
  report: CompatibilityReport;
  owner: string;
  /** The buyer's brief as received; revisions re-check it, never a placeholder. */
  brief: string;
  declined?: { reason: string };
  hold?: HoldReceipt;
  media_buy_id?: string;
}

const HOLD_TTL_MS = 72 * 3600 * 1000;
const REPLAY_TTL_SECONDS = 86400;
const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace(".000Z", "Z");
const SUPPORTED_DIMENSIONS = ["total_budget", "flight"];

/**
 * D-66: the request fields each handler recognizes, which are the pinned schemas' property sets (identical in v3.2.7 and v3.2.12). The refusal lives here, not in the
 * schema: v3.2.10 and later reopen these objects, and a field the handler does not know must be refused before any state
 * changes, never dropped. `tests/wire/r8-direction-a.test.ts` checks these lists against the pinned schemas.
 */
const ENVELOPE_FIELDS = ["adcp_version", "adcp_major_version", "context_id", "context", "governance_context", "push_notification_config", "idempotency_key"];
export const KNOWN_FIELDS: Record<string, readonly string[]> = {
  request_proposals: [...ENVELOPE_FIELDS, "account", "brand", "brief", "criteria", "opportunity"],
  refine_proposals: [...ENVELOPE_FIELDS, "refinements"],
  "refine_proposals/refinements/*": ["proposal_id", "action", "change_kind", "constraints", "product_changes", "alternatives", "ask", "criteria", "remove_media_buy_frequency_cap"],
  "refine_proposals/refinements/*/constraints/flight": ["start_no_later_than", "end_no_earlier_than"],
  accept_proposal: ["adcp_version", "adcp_major_version", "idempotency_key", "name", "account", "proposal_id", "proposal_terms_digest", "total_budget", "daily_budget_cap", "budget_cap_timezone", "io_acceptance", "purchase_order_ref", "governance_context", "push_notification_config", "reporting_webhook", "opportunity", "context", "ext"],
  decline_proposals: [...ENVELOPE_FIELDS, "declines", "opportunity"],
  "decline_proposals/declines/*": ["proposal_id", "reason", "detail"],
};
/** D-66: known accept_proposal fields that would change execution, which the simulated booking cannot apply. */
const ACCEPT_UNSUPPORTED = ["name", "total_budget", "daily_budget_cap", "budget_cap_timezone", "io_acceptance", "purchase_order_ref", "reporting_webhook", "opportunity"];

/** The first field of `obj` outside `known`, refused as UNSUPPORTED_FEATURE at `at` (D-66). */
export function unknownField(obj: unknown, known: readonly string[], at: string): AdcpBody | undefined {
  const field = obj && typeof obj === "object" && !Array.isArray(obj) ? Object.keys(obj).find((k) => !known.includes(k)) : undefined;
  if (field === undefined) return undefined;
  const path = `${at}${field}`;
  return adcpError("UNSUPPORTED_FEATURE", `This bridge does not recognize ${path}; unknown fields are refused, never dropped (D-66).`, "correctable", { field: path });
}

/** Which constraint a blocking rule belongs to, for unsatisfied_constraints. */
const CONSTRAINT_OF: Record<string, string> = { "47.a": "total_budget", "50": "total_budget", "48.b": "total_budget", "48.d": "flight", "48.e": "flight", "43": "flight", "8.b": "flight" };

export class OpBackedSeller {
  private readonly cfg: OpBackedSellerConfig;
  private readonly policy = new Policy(manifest);
  private readonly recs = new Map<string, Rec>();
  private readonly replay = new Map<string, { fingerprint: string; response: AdcpBody }>();
  /** R8-08: draft id -> its latest committed successor, whose unexpired hold blocks a fresh-key finalize. */
  private readonly successors = new Map<string, string>();
  private seq = 0;
  readonly effects: { kind: string; id: string; at: string }[] = [];

  constructor(cfg: OpBackedSellerConfig) {
    // Revisions write draft-1 commitment fields. On a 1.0 offer those keys mean nothing and would be ignored (D-72).
    if (cfg.offer.profile !== PROFILE_ID) throw new Error(`Direction A serves offers under ${PROFILE_ID} only.`);
    this.cfg = cfg;
  }

  private ctxFor(principal: string, briefRef?: string, brief?: string): BridgeContext | undefined {
    const a = this.cfg.accounts[principal];
    if (!a) return undefined;
    return { ...this.cfg.context, evaluated_at: this.cfg.now(), buyer: { account: a.account, brand: a.brand, authenticated: true }, brief_text: briefRef && brief ? { [briefRef]: brief } : {} } as BridgeContext;
  }

  /** N-10 at AdCP ingress: scope (agent, account, key); tool in the fingerprint; closed exclusion list. */
  private idempotent(ctx: CallContext, account: string, args: AdcpBody, run: () => AdcpBody): AdcpBody {
    const scope = JSON.stringify([ctx.principal, account, args.idempotency_key]);
    const { idempotency_key: _k, context: _c, governance_context: _g, ...rest } = args;
    const pnc = rest.push_notification_config as AdcpBody | undefined;
    if (pnc?.authentication && typeof pnc.authentication === "object") {
      const { credentials: _cr, ...auth } = pnc.authentication as AdcpBody;
      rest.push_notification_config = { ...pnc, authentication: auth };
    }
    const fingerprint = createHash("sha256").update(jcs([ctx.tool, rest])).digest("hex");
    const prior = this.replay.get(scope);
    if (prior) return prior.fingerprint === fingerprint ? { ...prior.response, replayed: true } : adcpError("IDEMPOTENCY_CONFLICT", "This idempotency_key was used with a different request.", "correctable");
    const response = run();
    if (response.status !== "failed") this.replay.set(scope, { fingerprint, response });
    return response;
  }

  private mint(wrapper: Wrapper, ctx: BridgeContext, owner: string, brief: string, parent?: string): { rec?: Rec; report: CompatibilityReport } {
    const ev = evaluateOp("direction-a", wrapper, ctx, this.policy, "fixture");
    const li = (wrapper.line_items?.[0] ?? {}) as Record<string, unknown>;
    const report = compatibilityReport(ev, { ctx, source: { proposal: wrapper.proposal ?? {}, line_item: li } });
    if (!ev.projection) return { report };
    this.seq += 1;
    const adcp: AdcpBody = { ...ev.projection, proposal_id: `${String(ev.projection.proposal_id)}#${this.seq}` };
    if (parent) adcp.parent_proposal_id = parent;
    const rec: Rec = { adcp, wrapper, report, owner, brief };
    this.recs.set(String(adcp.proposal_id), rec);
    this.effects.push({ kind: "proposal_issued_as_seller_agent", id: String(adcp.proposal_id), at: this.cfg.now() });
    return { rec, report };
  }

  private products(): AdcpBody[] {
    return Object.entries(this.cfg.context.product_catalog ?? {}).map(([product_id]) => ({ product_id, name: `${product_id} (OpenProposal-backed fixture)` }));
  }

  getAdcpCapabilities: ToolHandler = () => ({
    adcp_version: ADCP_WIRE_VERSION,
    status: "completed",
    adcp: { major_versions: [3], idempotency: { supported: true, replay_ttl_seconds: REPLAY_TTL_SECONDS } },
    supported_protocols: ["media_buy"],
    media_buy: {
      lifecycle_tools: ["request_proposals", "refine_proposals", "accept_proposal", "decline_proposals"],
      proposal_refinement: { supported_dimensions: SUPPORTED_DIMENSIONS },
      portfolio: { publisher_domains: ["fixture-news.example"], primary_channels: ["display"] },
    },
  });

  requestProposals: ToolHandler = (args, call) => {
    const acct = this.cfg.accounts[call.principal];
    const brand = (args.brand ?? (args.account as AdcpBody | undefined)?.brand) as { domain?: string } | undefined;
    if (!acct || brand?.domain !== acct.brand.domain) return adcpError("PERMISSION_DENIED", "This agent may not request proposals for that brand.", "terminal");
    const unknown = unknownField(args, KNOWN_FIELDS.request_proposals!, "");
    if (unknown) return unknown;
    return this.idempotent(call, acct.account.account_id, args, () => {
      const brief = String(args.brief);
      const briefRef = `bridge:brief/${createHash("sha256").update(brief).digest("hex").slice(0, 16)}`;
      const wrapper = structuredClone(this.cfg.offer);
      (wrapper.proposal as Record<string, unknown>).brief_ref = briefRef;
      const { rec, report } = this.mint(wrapper, this.ctxFor(call.principal, briefRef, brief)!, call.principal, brief);
      if (!rec) {
        return { adcp_version: ADCP_WIRE_VERSION, status: "completed", outcome: "rejected", reason: `The OpenProposal-backed seller cannot offer under profile ${report.profile_id}: ${[...new Set(report.blocking_reasons.map((b) => b.code))].join(", ")}.` };
      }
      return { adcp_version: ADCP_WIRE_VERSION, status: "completed", outcome: "proposed", proposals: [rec.adcp], products: this.products() };
    });
  };

  refineProposals: ToolHandler = (args, call) => {
    const acct = this.cfg.accounts[call.principal];
    if (!acct) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    const refinements = args.refinements as AdcpBody[];
    // Declared preview limit (D-13): one refinement per call. Refused, not partially applied.
    if (refinements.length !== 1) return adcpError("UNSUPPORTED_FEATURE", "This bridge preview accepts exactly one refinement per refine_proposals call.", "correctable", { field: "refinements" });
    const r = refinements[0]!;
    const unknown = unknownField(args, KNOWN_FIELDS.refine_proposals!, "")
      ?? unknownField(r, KNOWN_FIELDS["refine_proposals/refinements/*"]!, "refinements[0].")
      ?? unknownField((r.constraints as AdcpBody | undefined)?.flight, KNOWN_FIELDS["refine_proposals/refinements/*/constraints/flight"]!, "refinements[0].constraints.flight.");
    if (unknown) return unknown;
    const src = this.recs.get(String(r.proposal_id));
    if (!src) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(r.proposal_id)}.`, "correctable");
    if (src.owner !== call.principal) return adcpError("PERMISSION_DENIED", "Proposal belongs to another account.", "terminal");
    // Proposal and account are resolved and authorized first; the declined check runs only for a new execution, so an
    // exact replay still returns its original result (R2-11).
    return this.idempotent(call, acct.account.account_id, args, () => {
      if (src.declined) return adcpError("INVALID_STATE", `Proposal ${String(r.proposal_id)} was declined.`, "terminal");
      if (r.action === "finalize") {
        // R8-08: a new key never mints a second hold while the committed successor's hold is unexpired (refine_proposals.mdx).
        const held = this.successors.get(String(src.adcp.proposal_id));
        const prior = held === undefined ? undefined : this.recs.get(held);
        if (prior?.hold && !prior.declined && Date.parse(prior.hold.expires_at) > Date.parse(this.cfg.now())) return adcpError("INVALID_STATE", `Proposal ${String(r.proposal_id)} already has an unexpired committed successor ${held}.`, "correctable");
      } else {
        // R8-07: amendments and cancellations of an accepted proposal are out of scope (U-16); refused before any draft.
        if (r.change_kind === "cancellation" || src.media_buy_id || src.adcp.proposal_status === "accepted") return adcpError("UNSUPPORTED_FEATURE", "This bridge does not amend or cancel accepted proposals (U-16).", "correctable", { field: r.change_kind === undefined ? "refinements[0].proposal_id" : "refinements[0].change_kind" });
        // R8-09: every typed field outside the declared dimensions is refused before mutation, never silently dropped.
        const unsupported = ["product_changes", "alternatives", "criteria", "remove_media_buy_frequency_cap"].find((f) => r[f] !== undefined);
        if (unsupported) return adcpError("UNSUPPORTED_FEATURE", `This bridge does not support ${unsupported} in refinements.`, "correctable", { field: `refinements[0].${unsupported}` });
      }
      const result = r.action === "finalize" ? this.finalize(src) : this.revise(src, (r.constraints ?? {}) as AdcpBody, call.principal, r.ask !== undefined);
      return { adcp_version: ADCP_WIRE_VERSION, status: "completed", results: [result], products: [] };
    });
  };

  private revise(src: Rec, constraints: AdcpBody, principal: string, ask: boolean): AdcpBody {
    const sourceId = String(src.adcp.proposal_id);
    const unknown = Object.keys(constraints).filter((k) => !SUPPORTED_DIMENSIONS.includes(k));
    if (unknown.length) return { source_proposal_id: sourceId, outcome: "unable", reason_code: "unsupported_dimension", reason: `Unsupported constraint: ${unknown.join(", ")}.`, unsatisfied_constraints: unknown };
    if (!Object.keys(constraints).length) return { source_proposal_id: sourceId, outcome: "unable", reason_code: "uninterpreted", reason: "No typed constraint to apply." };
    // Compose the buyer's typed constraints into the OpenProposal commitment, then let the field policy decide.
    const wrapper = structuredClone(src.wrapper);
    const c = (wrapper.line_items![0] as Record<string, any>).commitment;
    const tb = constraints.total_budget as { min?: number; max?: number; currency: string } | undefined;
    if (tb) {
      c.amount = dec(String(tb.max ?? tb.min));
      c.currency = tb.currency;
    }
    const fl = constraints.flight as { start_no_later_than?: string; end_no_earlier_than?: string } | undefined;
    if (fl?.start_no_later_than) c.flight_start = fl.start_no_later_than;
    if (fl?.end_no_earlier_than) c.flight_end = fl.end_no_earlier_than;
    const ctx = this.ctxFor(principal, String(wrapper.proposal?.brief_ref), src.brief)!;
    const { rec, report } = this.mint(wrapper, ctx, principal, src.brief, sourceId);
    if (!rec) {
      const keys = [...new Set(report.blocking_reasons.map((b) => CONSTRAINT_OF[b.rule]).filter((k): k is string => Boolean(k)))];
      return { source_proposal_id: sourceId, outcome: "unable", reason_code: "constraint_unsatisfiable", reason: [...new Set(report.blocking_reasons.map((b) => b.code))].join(", "), unsatisfied_constraints: keys.length ? keys : Object.keys(constraints) };
    }
    // R8-09: the free-text ask is not interpreted; the typed constraints hold, so the honest outcome is partial.
    if (ask) return { source_proposal_id: sourceId, outcome: "partial", reason_code: "uninterpreted", reason: "The free-text ask was not interpreted; only the typed constraints were applied.", proposals: [rec.adcp] };
    return { source_proposal_id: sourceId, outcome: "revised", proposals: [rec.adcp] };
  }

  private finalize(src: Rec): AdcpBody {
    const sourceId = String(src.adcp.proposal_id);
    if (src.adcp.proposal_status !== "draft") return { source_proposal_id: sourceId, outcome: "unable", reason_code: "source_unavailable", reason: "Only a draft can be finalized." };
    if (Date.parse(String(src.adcp.expires_at)) <= Date.parse(this.cfg.now())) return { source_proposal_id: sourceId, outcome: "unable", reason_code: "source_unavailable", reason: "The draft has expired." };
    // The simulated backend issues a hold receipt (D-08); terms are copied unchanged (N-02).
    this.seq += 1;
    const id = `${sourceId.split("#")[0]}#${this.seq}`;
    const hold: HoldReceipt = { hold_id: `fixture-hold-${this.seq}`, owner: src.owner, scope: "proposal", expires_at: plus(this.cfg.now(), HOLD_TTL_MS), acknowledged_at: this.cfg.now(), simulated: true };
    const committed: AdcpBody = { ...structuredClone(src.adcp), proposal_id: id, parent_proposal_id: sourceId, proposal_status: "committed", expires_at: hold.expires_at };
    this.recs.set(id, { ...src, adcp: committed, hold });
    this.successors.set(sourceId, id);
    this.effects.push({ kind: "simulated_inventory_hold", id, at: this.cfg.now() });
    return { source_proposal_id: sourceId, outcome: "finalized", proposal: committed };
  }

  acceptProposal: ToolHandler = (args, call) => {
    const acct = this.cfg.accounts[call.principal];
    if (!acct || (args.account as AdcpBody | undefined)?.account_id !== acct.account.account_id) return adcpError("PERMISSION_DENIED", "This agent may not accept for that account.", "terminal");
    const unknown = unknownField(args, KNOWN_FIELDS.accept_proposal!, "");
    if (unknown) return unknown;
    const unapplied = ACCEPT_UNSUPPORTED.find((f) => args[f] !== undefined);
    if (unapplied) return adcpError("UNSUPPORTED_FEATURE", `This bridge does not apply ${unapplied} at acceptance; it is refused, never dropped (D-66).`, "correctable", { field: unapplied });
    return this.idempotent(call, acct.account.account_id, args, () => {
      const rec = this.recs.get(String(args.proposal_id));
      if (!rec || rec.owner !== call.principal) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(args.proposal_id)}.`, "correctable");
      if (rec.declined) return adcpError("INVALID_STATE", "The proposal was declined.", "terminal");
      if (rec.adcp.proposal_status !== "committed" || !rec.hold) return adcpError("PROPOSAL_NOT_COMMITTED", "Finalize the proposal before accepting it.", "correctable");
      if (Date.parse(rec.hold.expires_at) <= Date.parse(this.cfg.now())) return adcpError("PROPOSAL_EXPIRED", "The hold has lapsed; request and finalize a fresh proposal.", "correctable");
      if (args.proposal_terms_digest !== rec.adcp.terms_digest) return adcpError("CONFLICT", "proposal_terms_digest does not match the committed terms.", "correctable");
      this.seq += 1;
      const mediaBuyId = `fixture-op-order-${this.seq}`;
      const at = this.cfg.now();
      const { expires_at: _e, ...rest } = rec.adcp;
      const accepted = { ...structuredClone(rest), proposal_status: "accepted", media_buy_id: mediaBuyId, accepted_at: at };
      rec.adcp = { ...rec.adcp, proposal_status: "accepted", media_buy_id: mediaBuyId, accepted_at: at };
      rec.media_buy_id = mediaBuyId;
      this.effects.push({ kind: "simulated_order_booked", id: mediaBuyId, at });
      const product = ((rest.commercial_terms as AdcpBody).purchases as AdcpBody[])[0]!.product_id;
      return {
        status: "completed", media_buy_id: mediaBuyId, revision: 1, media_buy_status: "pending_creatives", confirmed_at: at,
        accepted_proposal: accepted, purchase_bindings: [{ purchase_index: 0, product_id: product, package_id: `${mediaBuyId}-pkg-0` }], available_actions: [],
      };
    });
  };

  declineProposals: ToolHandler = (args, call) => {
    const acct = this.cfg.accounts[call.principal];
    if (!acct) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    const unknown = unknownField(args, KNOWN_FIELDS.decline_proposals!, "")
      ?? (args.declines as AdcpBody[]).map((d, i) => unknownField(d, KNOWN_FIELDS["decline_proposals/declines/*"]!, `declines[${i}].`)).find(Boolean);
    if (unknown) return unknown;
    return this.idempotent(call, acct.account.account_id, args, () => ({
      results: (args.declines as AdcpBody[]).map((d) => {
        const rec = this.recs.get(String(d.proposal_id));
        if (!rec || rec.owner !== call.principal) return { proposal_id: String(d.proposal_id), outcome: "unable", reason: "Unknown proposal." };
        if (rec.media_buy_id) return { proposal_id: String(d.proposal_id), outcome: "unable", reason: "The proposal was already executed." };
        rec.declined ??= { reason: String(d.reason) }; // N-09: the first reason is kept
        return { proposal_id: String(d.proposal_id), outcome: "declined" };
      }),
    }));
  };

  tools(): Record<string, { description: string; handler: ToolHandler }> {
    return {
      get_adcp_capabilities: { description: "Capabilities of the OpenProposal-backed bridge seller (fixture).", handler: this.getAdcpCapabilities },
      request_proposals: { description: "Proposals from an OpenProposal-backed seller, projected under profile nfa-op-adcp/fixed-cpm-v0.1.", handler: this.requestProposals },
      refine_proposals: { description: "Revise (total_budget, flight) or finalize; one refinement per call (preview limit).", handler: this.refineProposals },
      accept_proposal: { description: "Accept a committed proposal (simulated booking).", handler: this.acceptProposal },
      decline_proposals: { description: "Terminally decline proposals.", handler: this.declineProposals },
    };
  }

  /** The compatibility report and hold evidence behind an issued proposal (inspection). */
  inspect(proposalId: string): { report: CompatibilityReport; hold: HoldReceipt | null } | undefined {
    const r = this.recs.get(proposalId);
    return r ? { report: r.report, hold: r.hold ?? null } : undefined;
  }
}
