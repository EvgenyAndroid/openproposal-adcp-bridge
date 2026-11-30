// SYNTHETIC native AdCP 3.2 seller for local tests (PROPOSAL §11). Written separately from the bridge's mapper: it
// shares only normative primitives (RFC 8785 JCS, the terms digest), never projection code. Every effect is simulated:
// no inventory, booking or spend exists. State is in memory and per process (the durable store is Phase 3).
import { createHash } from "node:crypto";
import { adcpError, ADCP_WIRE_VERSION, type AdcpBody, type CallContext, type ToolHandler } from "@nfa-op-adcp/adcp-binding";
import { jcs, termsDigest } from "@nfa-op-adcp/core";

export interface FixtureAccount {
  account_id: string;
  brand_domain: string;
}

export interface FixtureSellerConfig {
  /** Deterministic clock (ISO instant). */
  now: () => string;
  /** principal -> account it may act for. */
  accounts: Record<string, FixtureAccount>;
  /**
   * `exact` (default) resolves flight bounds to exactly the requested start and end; `widen` starts one day earlier,
   * which satisfies AdCP's start_no_later_than bound but not a buyer's exact flight (used to test post-conditions).
   */
  flight_policy?: "exact" | "widen";
  /** Answer accept_proposal asynchronously (`submitted` + task_id); the simulated effect happens at once and get_task_status reports it. */
  async_accept?: boolean;
  /** get_task_status polls that report `working` before `completed` (default 1). */
  polls_until_complete?: number;
  /**
   * Declare and honour the `impressions` refinement dimension: a revise with constraints.impressions.min contracts
   * exactly that volume in purchases[0].impressions, if the budget pays for it at the fixed CPM (3.2.12 "hard minimum
   * contracted impression volume"). Off by default.
   */
  impressions_dimension?: boolean;
  /**
   * Mirror the owner's sandbox seller (sandbox.sell.nofluffadvisory.com, proposals.js buildTerms): every purchase
   * carries `budget` equal to the total budget and `impressions` = floor(budget x 1000 / CPM), and no per-purchase
   * format_option_refs (formats are the product's). Off by default.
   */
  budget_and_impressions?: boolean;
  /**
   * D-61: whether purchases name format_option_refs. Default: omitted with `budget_and_impressions` (the sandbox shape),
   * named otherwise. Set it to vary the two seller shapes independently.
   */
  format_refs?: "named" | "omitted";
  /** Cap get_media_buys pages at this many buys, whatever the caller asks for (tests pagination). */
  page_size_cap?: number;
  /** D-68: answer with this `adcp_version` instead of 3.2, as a seller that does not downshift would (tests only). */
  served_version?: string;
}

/** floor(budget x 1000 / cpm) in exact cents, as the owner's sandbox seller rounds (proposals.js buildTerms). */
const floorImpressions = (budget: number, cpm: number) => Number((BigInt(Math.round(budget * 100)) * 1000n) / BigInt(Math.round(cpm * 100)));

const PRODUCT = {
  product_id: "native_news_display",
  pricing_option_id: "native_cpm_usd",
  currency: "USD",
  fixed_price: 22,
  min_spend: 5000,
  max_budget: 400000,
  format_option_refs: [{ scope: "product", format_option_id: "display_300x250" }],
  // The seller's deliverable window for this synthetic product.
  available_from: "2026-11-01T00:00:00Z",
  available_until: "2027-01-31T23:59:59Z",
};
const DEFAULT_FLIGHT = { start_time: "2026-11-02T00:00:00-05:00", end_time: "2026-11-30T23:59:59-05:00" };
const DEFAULT_BUDGET = 50000;
const DRAFT_TTL_MS = 7 * 24 * 3600 * 1000;
const HOLD_TTL_MS = 72 * 3600 * 1000;
const REPLAY_TTL_SECONDS = 86400;
/** security.mdx: the closed list of request fields excluded from the idempotency fingerprint. */
const FINGERPRINT_EXCLUDED = ["idempotency_key", "context", "governance_context"];

type Proposal = Record<string, any>;

const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace(".000Z", "Z");
const t = (iso: unknown) => (typeof iso === "string" ? Date.parse(iso) : NaN);

export class FixtureSeller {
  private readonly cfg: FixtureSellerConfig;
  private readonly proposals = new Map<string, Proposal>();
  private readonly declined = new Map<string, { reason?: string; detail?: string }>();
  /** F-01: proposal id -> the account it was issued to; acceptance and decline are owner-only. */
  private readonly owners = new Map<string, string>();
  /** R8-08: draft id -> its latest committed successor, whose unexpired hold blocks a fresh-key finalize. */
  private readonly successors = new Map<string, string>();
  private readonly mediaBuys = new Map<string, AdcpBody>();
  private readonly replay = new Map<string, { fingerprint: string; response: AdcpBody }>();
  /** Keys past the declared replay window: a resend is refused with IDEMPOTENCY_EXPIRED, never re-executed. */
  private readonly expired = new Set<string>();
  private readonly tasks = new Map<string, { owner: string; task_type: string; created_at: string; polls: number; result: AdcpBody }>();
  private seq = 0;
  /** Every simulated effect, for transcripts and the "one effect only" checks. */
  readonly effects: { kind: string; id: string; at: string }[] = [];

  constructor(cfg: FixtureSellerConfig) {
    this.cfg = cfg;
  }

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${String(this.seq).padStart(4, "0")}`;
  }

  /** N-10: replay scope is (authenticated agent, account, key); the tool name is part of the fingerprint, not the scope. */
  private idempotent(ctx: CallContext, account: string, args: AdcpBody, run: () => AdcpBody): AdcpBody {
    const key = String(args.idempotency_key ?? "");
    const scope = `${ctx.principal}\u0000${account}\u0000${key}`;
    const body: AdcpBody = { ...args };
    for (const f of FINGERPRINT_EXCLUDED) delete body[f];
    const pnc = body.push_notification_config as AdcpBody | undefined;
    if (pnc?.authentication && typeof pnc.authentication === "object") {
      const { credentials: _ignored, ...rest } = pnc.authentication as AdcpBody;
      body.push_notification_config = { ...pnc, authentication: rest };
    }
    const fingerprint = createHash("sha256").update(jcs({ tool: ctx.tool, body })).digest("hex");
    if (this.expired.has(scope)) return adcpError("IDEMPOTENCY_EXPIRED", "This idempotency_key is past the replay window; use get_media_buys or task status to learn the outcome.", "correctable");
    const prior = this.replay.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) return adcpError("IDEMPOTENCY_CONFLICT", "This idempotency_key was used with a different request.", "correctable");
      return { ...prior.response, replayed: true };
    }
    const response = run();
    if (response.status !== "failed") this.replay.set(scope, { fingerprint, response });
    return response;
  }

  private account(ctx: CallContext): FixtureAccount | undefined {
    return this.cfg.accounts[ctx.principal];
  }

  private draft(owner: string, brand: AdcpBody, budget: number, flight: { start_time: string; end_time: string }, parent?: string, impressions?: number): Proposal {
    const terms = {
      brand,
      purchases: [{
        product_id: PRODUCT.product_id,
        pricing_option_id: PRODUCT.pricing_option_id,
        pricing: { pricing_option_id: PRODUCT.pricing_option_id, pricing_model: "cpm", currency: PRODUCT.currency, fixed_price: PRODUCT.fixed_price, min_spend_per_package: PRODUCT.min_spend },
        ...((this.cfg.format_refs ?? (this.cfg.budget_and_impressions ? "omitted" : "named")) === "named" ? { format_option_refs: PRODUCT.format_option_refs } : {}),
        ...(this.cfg.budget_and_impressions ? { budget } : {}),
        start_time: flight.start_time,
        end_time: flight.end_time,
        ...(impressions !== undefined ? { impressions } : this.cfg.budget_and_impressions ? { impressions: floorImpressions(budget, PRODUCT.fixed_price) } : {}),
      }],
      start_time: flight.start_time,
      end_time: flight.end_time,
      total_budget: { amount: budget, currency: PRODUCT.currency },
    };
    const p: Proposal = {
      proposal_id: this.id("fx_prop"),
      ...(parent ? { parent_proposal_id: parent } : {}),
      proposal_kind: "new_media_buy",
      proposal_status: "draft",
      expires_at: plus(this.cfg.now(), DRAFT_TTL_MS),
      name: "Fixture native seller: news display (synthetic)",
      description: "Synthetic display inventory from the bridge's fixture seller. No real inventory exists.",
      commercial_terms: terms,
      terms_digest: termsDigest(terms),
    };
    this.proposals.set(p.proposal_id, p);
    this.owners.set(p.proposal_id, owner);
    this.effects.push({ kind: "proposal_created", id: p.proposal_id, at: this.cfg.now() });
    return p;
  }

  getAdcpCapabilities: ToolHandler = () => ({
    adcp_version: this.cfg.served_version ?? ADCP_WIRE_VERSION,
    status: "completed",
    adcp: { major_versions: [3], idempotency: { supported: true, replay_ttl_seconds: REPLAY_TTL_SECONDS } },
    supported_protocols: ["media_buy"],
    media_buy: {
      lifecycle_tools: ["request_proposals", "refine_proposals", "accept_proposal", "decline_proposals"],
      proposal_refinement: { supported_dimensions: this.cfg.impressions_dimension ? ["total_budget", "flight", "impressions"] : ["total_budget", "flight"] },
      portfolio: { publisher_domains: ["fixture-news.example"], primary_channels: ["display"] },
    },
  });

  requestProposals: ToolHandler = (args, ctx) => {
    const acct = this.account(ctx);
    const brand = (args.brand ?? (args.account as AdcpBody | undefined)?.brand) as AdcpBody | undefined;
    if (!acct || brand?.domain !== acct.brand_domain) return adcpError("PERMISSION_DENIED", "This agent may not request proposals for that brand.", "terminal");
    return this.idempotent(ctx, acct.account_id, args, () => ({
      adcp_version: this.cfg.served_version ?? ADCP_WIRE_VERSION,
      status: "completed",
      outcome: "proposed",
      proposals: [this.draft(acct.account_id, brand, DEFAULT_BUDGET, DEFAULT_FLIGHT)],
      products: [{ product_id: PRODUCT.product_id, name: "News display (synthetic)", description: "Synthetic display product of the bridge's fixture seller." }],
    }));
  };

  refineProposals: ToolHandler = (args, ctx) => {
    const acct = this.account(ctx);
    if (!acct) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    const refinements = args.refinements as AdcpBody[];
    for (const r of refinements) {
      const src = this.proposals.get(String(r.proposal_id));
      if (!src) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(r.proposal_id)}.`, "correctable");
      if (src.commercial_terms.brand.domain !== acct.brand_domain) return adcpError("PERMISSION_DENIED", "Proposal belongs to another account.", "terminal");
      // DF-01: the issuing account owns every refinement too, not only accept and decline (F-01).
      if (this.owners.get(src.proposal_id) !== acct.account_id) return adcpError("PERMISSION_DENIED", "Proposal belongs to another account.", "terminal");
    }
    return this.idempotent(ctx, acct.account_id, args, () => {
      // DF-02: one transaction time for the whole batch, so a clock tick between checks and holds cannot split it.
      const at = this.cfg.now();
      // F-02: state checks run only for a new execution, so an exact replay still returns its original result.
      for (const r of refinements) {
        const src = this.proposals.get(String(r.proposal_id))!;
        if (this.declined.has(src.proposal_id)) return adcpError("INVALID_STATE", `Proposal ${src.proposal_id} was declined.`, "terminal");
        // R8-08: a new key never mints a second hold while the committed successor's hold is unexpired (refine_proposals.mdx).
        const held = r.action === "finalize" ? this.proposals.get(this.successors.get(src.proposal_id) ?? "") : undefined;
        if (held && !this.declined.has(held.proposal_id) && t(held.expires_at) > t(at)) return adcpError("INVALID_STATE", `Proposal ${src.proposal_id} already has an unexpired committed successor ${held.proposal_id}.`, "correctable");
      }
      // DF-02: a finalize batch creates every hold or none (refine_proposals.mdx), so it is checked whole before any effect.
      const finals = refinements.filter((r) => r.action === "finalize");
      if (finals.length && refinements.length > 1) {
        if (finals.length !== refinements.length) return adcpError("INVALID_REQUEST", "Finalize is exclusive: a batch that finalizes must finalize every refinement.", "correctable");
        if (new Set(finals.map((r) => String(r.proposal_id))).size !== finals.length) return adcpError("INVALID_REQUEST", "A finalize batch names a proposal twice.", "correctable");
        const bad = finals.map((r) => this.proposals.get(String(r.proposal_id))!).find((s) => s.proposal_status !== "draft" || t(s.expires_at) <= t(at));
        if (bad) return adcpError("INVALID_STATE", `Proposal ${bad.proposal_id} cannot be finalized, so no hold in this batch is created.`, "correctable");
      }
      const results = refinements.map((r) => {
        const src = this.proposals.get(String(r.proposal_id))!;
        return r.action === "finalize" ? this.finalize(src, at) : this.revise(src, (r.constraints ?? {}) as AdcpBody);
      });
      return { adcp_version: this.cfg.served_version ?? ADCP_WIRE_VERSION, status: "completed", results, products: [] };
    });
  };

  private revise(src: Proposal, constraints: AdcpBody): AdcpBody {
    const unsatisfied: string[] = [];
    let budget = src.commercial_terms.total_budget.amount as number;
    let flight = { start_time: src.commercial_terms.start_time as string, end_time: src.commercial_terms.end_time as string };
    const tb = constraints.total_budget as { min?: number; max?: number; currency: string } | undefined;
    if (tb) {
      const want = tb.max ?? tb.min!;
      if (tb.currency !== PRODUCT.currency || want < PRODUCT.min_spend || want > PRODUCT.max_budget || (tb.min !== undefined && tb.min > PRODUCT.max_budget)) unsatisfied.push("total_budget");
      else budget = want;
    }
    const fl = constraints.flight as { start_no_later_than?: string; end_no_earlier_than?: string } | undefined;
    if (fl) {
      const start = fl.start_no_later_than ?? flight.start_time;
      const end = fl.end_no_earlier_than ?? flight.end_time;
      const startTime = this.cfg.flight_policy === "widen" ? plus(start, -24 * 3600 * 1000) : start;
      if (t(startTime) < t(PRODUCT.available_from) || t(end) > t(PRODUCT.available_until) || t(end) <= t(startTime)) unsatisfied.push("flight");
      else flight = { start_time: startTime, end_time: end };
    }
    const im = constraints.impressions as { min: number } | undefined;
    let impressions: number | undefined;
    if (im) {
      // Contracted volume must be paid for at the fixed CPM; the fixture contracts exactly the floor asked for.
      if (!this.cfg.impressions_dimension || (im.min * PRODUCT.fixed_price) / 1000 > budget) unsatisfied.push("impressions");
      else impressions = im.min;
    }
    if (unsatisfied.length) {
      return { source_proposal_id: src.proposal_id, outcome: "unable", reason_code: "constraint_unsatisfiable", reason: "The synthetic product cannot meet these constraints.", unsatisfied_constraints: unsatisfied };
    }
    return { source_proposal_id: src.proposal_id, outcome: "revised", proposals: [this.draft(this.owners.get(src.proposal_id)!, src.commercial_terms.brand, budget, flight, src.proposal_id, impressions)] };
  }

  private finalize(src: Proposal, at: string): AdcpBody {
    if (src.proposal_status !== "draft") {
      return { source_proposal_id: src.proposal_id, outcome: "unable", reason_code: "source_unavailable", reason: "Only a draft can be finalized." };
    }
    if (t(src.expires_at) <= t(at)) {
      return { source_proposal_id: src.proposal_id, outcome: "unable", reason_code: "source_unavailable", reason: "The draft has expired." };
    }
    // N-02: compact finalize copies commercial_terms unchanged; the simulated hold runs to expires_at.
    const committed: Proposal = {
      ...structuredClone(src),
      proposal_id: this.id("fx_prop"),
      parent_proposal_id: src.proposal_id,
      proposal_status: "committed",
      expires_at: plus(at, HOLD_TTL_MS),
    };
    this.proposals.set(committed.proposal_id, committed);
    this.owners.set(committed.proposal_id, this.owners.get(src.proposal_id)!);
    this.successors.set(src.proposal_id, committed.proposal_id);
    this.effects.push({ kind: "simulated_inventory_hold", id: committed.proposal_id, at });
    return { source_proposal_id: src.proposal_id, outcome: "finalized", proposal: committed };
  }

  acceptProposal: ToolHandler = (args, ctx) => {
    const acct = this.account(ctx);
    const accountId = (args.account as AdcpBody | undefined)?.account_id;
    if (!acct || accountId !== acct.account_id) return adcpError("PERMISSION_DENIED", "This agent may not accept for that account.", "terminal");
    return this.idempotent(ctx, acct.account_id, args, () => {
      const p = this.proposals.get(String(args.proposal_id));
      if (!p || this.owners.get(p.proposal_id) !== acct.account_id) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(args.proposal_id)}.`, "correctable"); // F-01
      if (this.declined.has(p.proposal_id)) return adcpError("INVALID_STATE", `Proposal ${p.proposal_id} was declined.`, "terminal");
      if (p.proposal_status !== "committed") return adcpError("PROPOSAL_NOT_COMMITTED", "Finalize the proposal before accepting it.", "correctable");
      if (t(p.expires_at) <= t(this.cfg.now())) return adcpError("PROPOSAL_EXPIRED", "The hold has lapsed; request and finalize a fresh proposal.", "correctable");
      if (args.proposal_terms_digest !== p.terms_digest) return adcpError("CONFLICT", "proposal_terms_digest does not match the committed terms.", "correctable");
      const mediaBuyId = this.id("fx_mb");
      const acceptedAt = this.cfg.now();
      const accepted = { ...structuredClone(p), proposal_status: "accepted", media_buy_id: mediaBuyId, accepted_at: acceptedAt };
      delete (accepted as Proposal).expires_at;
      this.proposals.set(p.proposal_id, { ...p, proposal_status: "accepted", media_buy_id: mediaBuyId, accepted_at: acceptedAt });
      // media-buy-commitment-response admits no adcp_version field.
      const response: AdcpBody = {
        status: "completed",
        media_buy_id: mediaBuyId,
        revision: 1,
        media_buy_status: "pending_creatives",
        confirmed_at: acceptedAt,
        accepted_proposal: accepted,
        purchase_bindings: [{ purchase_index: 0, product_id: PRODUCT.product_id, package_id: `${mediaBuyId}_pkg_0` }],
        available_actions: [],
      };
      this.mediaBuys.set(mediaBuyId, response);
      this.effects.push({ kind: "simulated_media_buy", id: mediaBuyId, at: acceptedAt });
      if (this.cfg.async_accept) {
        const taskId = this.id("fx_task");
        this.tasks.set(taskId, { owner: ctx.principal, task_type: "accept_proposal", created_at: acceptedAt, polls: 0, result: response });
        return { status: "submitted", task_id: taskId, message: "Acceptance queued (simulated)." };
      }
      return response;
    });
  };

  declineProposals: ToolHandler = (args, ctx) => {
    const acct = this.account(ctx);
    if (!acct) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    // decline-proposals-response admits no adcp_version field.
    return this.idempotent(ctx, acct.account_id, args, () => ({
      results: (args.declines as AdcpBody[]).map((d) => {
        const p = this.proposals.get(String(d.proposal_id));
        if (!p || this.owners.get(p.proposal_id) !== acct.account_id) return { proposal_id: String(d.proposal_id), outcome: "unable", reason: "Unknown proposal." }; // F-01
        if (p.proposal_status === "accepted") return { proposal_id: p.proposal_id, outcome: "unable", reason: "The proposal was already executed." };
        // N-09: terminal; a repeat decline keeps the first reason and detail.
        if (!this.declined.has(p.proposal_id)) this.declined.set(p.proposal_id, { reason: d.reason as string | undefined, detail: d.detail as string | undefined });
        return { proposal_id: p.proposal_id, outcome: "declined" };
      }),
    }));
  };

  getTaskStatus: ToolHandler = (args, ctx) => {
    const task = this.tasks.get(String(args.task_id));
    if (!task || task.owner !== ctx.principal) return adcpError("REFERENCE_NOT_FOUND", "Unknown task.", "correctable");
    task.polls += 1;
    const done = task.polls >= (this.cfg.polls_until_complete ?? 1);
    return {
      task_id: String(args.task_id), task_type: task.task_type, protocol: "media-buy", status: done ? "completed" : "working",
      created_at: task.created_at, updated_at: this.cfg.now(), ...(done ? { completed_at: this.cfg.now(), ...(args.include_result === true ? { result: task.result } : {}) } : {}),
    };
  };

  getMediaBuys: ToolHandler = (args, ctx) => {
    const acct = this.account(ctx);
    if (!acct) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    const wanted = args.media_buy_ids as string[] | undefined;
    // 3.2.12: without media_buy_ids, list the buys matching status_filter, which defaults to ["active"], paginated.
    const statuses = wanted ? undefined : ([] as string[]).concat((args.status_filter as string | string[] | undefined) ?? ["active"]);
    const page = (args.pagination ?? {}) as { max_results?: number; cursor?: string };
    const all = [...this.mediaBuys.values()]
      .filter((r) => (r.accepted_proposal as Proposal).commercial_terms.brand.domain === acct.brand_domain)
      .filter((r) => !wanted || wanted.includes(String(r.media_buy_id)))
      .filter((r) => !statuses || statuses.includes(String(r.media_buy_status)));
    const start = Number(page.cursor ?? 0), size = Math.min(page.max_results ?? 50, this.cfg.page_size_cap ?? Infinity);
    const media_buys = all.slice(start, start + size)
      .map((r) => {
        const p = r.accepted_proposal as Proposal;
        return {
          media_buy_id: r.media_buy_id, accepted_proposal_id: p.proposal_id, accepted_proposal_terms_digest: p.terms_digest, accepted_proposal: p,
          status: r.media_buy_status, currency: p.commercial_terms.total_budget.currency, total_budget: p.commercial_terms.total_budget.amount,
          confirmed_at: r.confirmed_at, revision: r.revision,
          available_actions: [],
          packages: (r.purchase_bindings as AdcpBody[]).map((b) => ({ package_id: b.package_id, product_id: b.product_id })),
        };
      });
    const more = start + size < all.length;
    return { status: "completed", media_buys, pagination: { has_more: more, total_count: all.length, ...(more ? { cursor: String(start + size) } : {}) } };
  };

  /** Simulate the declared replay window passing: later resends of these keys are refused, never re-executed. */
  expireReplays(): void {
    for (const k of this.replay.keys()) this.expired.add(k);
    this.replay.clear();
  }

  tools(): Record<string, { description: string; handler: ToolHandler }> {
    return {
      get_task_status: { description: "Status of a synthetic asynchronous task.", handler: this.getTaskStatus },
      get_media_buys: { description: "Synthetic media buys with their accepted proposals.", handler: this.getMediaBuys },
      get_adcp_capabilities: { description: "Capabilities of the synthetic fixture seller.", handler: this.getAdcpCapabilities },
      request_proposals: { description: "Create a synthetic draft proposal from a brief.", handler: this.requestProposals },
      refine_proposals: { description: "Revise or finalize synthetic proposals.", handler: this.refineProposals },
      accept_proposal: { description: "Accept a committed synthetic proposal (simulated media buy).", handler: this.acceptProposal },
      decline_proposals: { description: "Terminally decline synthetic proposals.", handler: this.declineProposals },
    };
  }

  /** Read-only view for tests and reconciliation fixtures. */
  proposal(id: string): Proposal | undefined {
    return this.proposals.get(id);
  }
}
