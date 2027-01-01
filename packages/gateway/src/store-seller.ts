// PROTOTYPE. An AdCP 3.2 seller whose offers, prices, holds and orders are a real AAMP store's (D-74). An AdCP buyer
// negotiates here; the store decides everything commercial. The bridge only reads 1.0 under profile v0.2, writes the
// buyer's amount and flight into it, and checks that both sides hash the same record. State is in memory.
import { createHash } from "node:crypto";
import { Policy, compatibilityReport, dec, decEq, evaluateOp, isDec, jcs, money, plain, readSource, recordDigest, wireNumber, type CompatibilityReport, type Dec } from "@nfa-op-adcp/core";
import { ADCP_WIRE_VERSION, adcpError, type AdcpBody, type CallContext, type ToolHandler } from "@nfa-op-adcp/adcp-binding";
import { PROFILE_ID_V02, manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { StoreRefusal, type AampClient } from "./aamp-client.ts";
import { KNOWN_FIELDS, unknownField } from "./direction-a.ts";

export interface StoreSellerConfig {
  now: () => string;
  /** AdCP principal -> the account, the brand it buys for, its company's domain, and its own signed store client. */
  accounts: Record<string, { account: { account_id: string }; brand: { domain: string }; domain: string; store: AampClient }>;
  /** Verified context: catalog, format map, and the identity entry carrying the store seller's domain. */
  context: Omit<BridgeContext, "evaluated_at" | "buyer" | "brief_text">;
}

type Doc = Record<string, any>;
interface Composition { amount: string; currency: string; start: string; end: string }
interface Rec {
  adcp: AdcpBody; owner: string; store_id: string; version: unknown; doc: Doc; composition: Composition; digest: string; report: CompatibilityReport;
  declined?: boolean; media_buy_id?: string; task?: string; successor?: string;
  /** An accept was sent and its outcome is not known. Only the same accept may follow, and no clock closes it. */
  sent?: boolean;
}
const DAY = 86_400_000;
const BRIEF_REF = "adcp:request_proposals/brief";

/** AAMP takes whole days, last day included; 1.0 takes instants, end excluded. Only a UTC-midnight flight is both. */
export function wholeDays(start: string, end: string): { flight_start: string; flight_end: string } | undefined {
  const s = Date.parse(start), e = Date.parse(end);
  if (!(e > s) || s % DAY || e % DAY) return undefined;
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { flight_start: day(s), flight_end: day(e - DAY) };
}

/** The store's own form of the same instants. The digest covers the text, so the buyer must write what the store writes. */
const storeInstant = (t: string) => `${new Date(Date.parse(t)).toISOString().slice(0, 19)}+00:00`;

/**
 * The proposal with the buyer's writes on its one line: picks, commitment, flight and the rate they give (1.0 section
 * 4.1.5). `picks` are the store's own, from its quote: it writes the seller's base set out as `selected[]` even when the
 * buyer picks nothing, and the digest covers that.
 */
export function compose(doc: Doc, c: Composition, units: unknown, picks: Record<string, string[]> = {}, instant = (t: string) => t): Doc {
  const out = structuredClone(doc), li = out.line_items[0], price = li.pricing[0];
  // a5f5985 adds this note about the reader's own passport when it renders a proposal, and leaves it out of its digest.
  if (out.ext) { delete out.ext.buyer_passport; if (!Object.keys(out.ext).length) delete out.ext; }
  for (const [field, ids] of Object.entries(picks)) if (li[field] && typeof li[field] === "object") li[field].selected = ids;
  price.agreed_rate = price.gross_rate;
  li.commitment = { ...(li.commitment ?? {}), pricing_id: price.pricing_id, basis: "spend", amount: dec(c.amount), currency: c.currency, derived: { spend: dec(c.amount), units } };
  li.flight = { ...li.flight, value: { start: instant(c.start), end: instant(c.end) } };
  return out;
}

export class StoreSeller {
  private readonly cfg: StoreSellerConfig;
  private readonly policy = new Policy(manifest);
  private readonly recs = new Map<string, Rec>();
  private readonly replay = new Map<string, { fingerprint: string; response: Promise<AdcpBody> }>();
  private seq = 0;
  /** Store proposals this principal could see but v0.2 cannot carry, with the reasons (inspection). */
  readonly refused: { store_id: string; report: CompatibilityReport }[] = [];
  constructor(cfg: StoreSellerConfig) { this.cfg = cfg; }

  private acct(call: CallContext) { return this.cfg.accounts[call.principal]; }

  /** One execution per key. A failed or unknown outcome is not remembered, so a retry asks the store again. */
  private idempotent(call: CallContext, args: AdcpBody, run: () => Promise<AdcpBody>): Promise<AdcpBody> {
    const scope = JSON.stringify([call.principal, args.idempotency_key]);
    const { idempotency_key: _k, context: _c, governance_context: _g, ...rest } = args;
    const fingerprint = createHash("sha256").update(jcs([call.tool, rest])).digest("hex");
    const prior = this.replay.get(scope);
    if (prior) return prior.fingerprint === fingerprint ? prior.response.then((r) => ({ ...r, replayed: true })) : Promise.resolve(adcpError("IDEMPOTENCY_CONFLICT", "This idempotency_key was used with a different request.", "correctable"));
    const response = run().catch((e: unknown) => {
      if (e instanceof StoreRefusal) return adcpError(e.status === 404 ? "PROPOSAL_NOT_FOUND" : e.status === 403 || e.status === 401 ? "PERMISSION_DENIED" : e.status === 429 ? "RATE_LIMITED" : "CONFLICT", `The store refused (${e.reason}).`, e.status === 429 ? "transient" : "correctable");
      return adcpError("SERVICE_UNAVAILABLE", "The store did not answer, so the outcome is unknown. Retry with the same idempotency_key.", "transient");
    });
    this.replay.set(scope, { fingerprint, response });
    void response.then((r) => { if (r.status === "failed" || r.adcp_error) this.replay.delete(scope); });
    return response;
  }

  /** Price a composition at the store, then read it under v0.2. Only an offer both accept becomes an AdCP proposal. */
  private async draft(owner: string, doc: Doc, c: Composition, brief: string, parent?: string): Promise<{ rec?: Rec; why?: string; report?: CompatibilityReport }> {
    const a = this.cfg.accounts[owner]!, id = String(doc.proposal_id), line = String(doc.line_items?.[0]?.line_item_id);
    const ctx = { ...this.cfg.context, evaluated_at: this.cfg.now(), buyer: { account: a.account, brand: a.brand, domain: a.domain, authenticated: true }, brief_text: { [BRIEF_REF]: brief } } as BridgeContext;
    const wrap = (d: Doc): Wrapper => ({ profile: PROFILE_ID_V02, brief_ref: BRIEF_REF, proposal: d });
    const read = (d: Doc) => {
      const ev = evaluateOp("store offer", wrap(d), ctx, this.policy, "upstream_local"), src = readSource(wrap(d), ctx).wrapper;
      return { ev, report: compatibilityReport(ev, { ctx, source: { proposal: src.proposal ?? {}, line_item: (src.line_items?.[0] ?? {}) as Record<string, unknown> } }) };
    };
    const first = read(doc.line_items?.length === 1 && doc.line_items[0].pricing?.[0] ? compose(doc, c, undefined) : doc);
    if (!first.ev.projection) return { report: first.report, why: [...new Set(first.report.blocking_reasons.map((b) => `${b.code} at ${b.pointer}`))].join("; ") };
    const quote = await a.store.quote(id, { amount: Number(c.amount), line_item_ids: [line] });
    const q = (quote.lines as Doc[] | undefined)?.[0] ?? {}, rate = money(q.agreed_rate), gross = money(doc.line_items[0].pricing[0].gross_rate), total = money(quote.total);
    if (!decEq2(quote.version, doc.version) || !rate || !gross || !decEq(rate, gross) || !total || !decEq(total, dec(c.amount)) || q.currency !== c.currency || !isDec(q.units)) return { why: "The store's quote is not the offered rate for this amount and version." };
    // The picks go through v0.2 too, so a store that chose anything but its base set is refused.
    const picks = (q.selections ?? {}) as Record<string, string[]>;
    const { ev, report } = read(compose(doc, c, q.units, picks));
    if (!ev.projection) return { report, why: "The composed offer is outside the profile." };
    this.seq += 1;
    const adcp: AdcpBody = { ...ev.projection, proposal_id: `${String(ev.projection.proposal_id)}#${this.seq}`, ...(parent ? { parent_proposal_id: parent } : {}) };
    const rec: Rec = { adcp, owner, store_id: id, version: doc.version, doc, composition: c, digest: recordDigest(compose(doc, c, q.units, picks, storeInstant), [line]), report };
    this.recs.set(String(adcp.proposal_id), rec);
    this.briefs.set(rec, brief);
    return { rec, report };
  }
  private readonly briefs = new WeakMap<Rec, string>();

  requestProposals: ToolHandler = (args, call) => {
    const a = this.acct(call), brand = (args.brand ?? (args.account as AdcpBody | undefined)?.brand) as { domain?: string } | undefined;
    if (!a || brand?.domain !== a.brand.domain) return adcpError("PERMISSION_DENIED", "This agent may not request proposals for that brand.", "terminal");
    const unknown = unknownField(args, KNOWN_FIELDS.request_proposals!, "");
    if (unknown) return unknown;
    return this.idempotent(call, args, async () => {
      const proposals: AdcpBody[] = [], why: string[] = [];
      for (const summary of await a.store.find()) {
        const doc = (await a.store.get(String(summary.proposal_id))) as Doc;
        const opening = this.opening(doc);
        const r = opening ? await this.draft(call.principal, doc, opening, String(args.brief)) : { why: "no stated minimum spend or open flight to start from" };
        if ("rec" in r && r.rec) proposals.push(r.rec.adcp);
        else { why.push(r.why!); if ("report" in r && r.report) this.refused.push({ store_id: String(doc.proposal_id), report: r.report }); }
      }
      if (!proposals.length) return { adcp_version: ADCP_WIRE_VERSION, status: "completed", outcome: "rejected", reason: why.length ? `The store has ${why.length} offer(s) for this brand, and this bridge cannot carry their terms.` : "The store has no offer for this brand." };
      return { adcp_version: ADCP_WIRE_VERSION, status: "completed", outcome: "proposed", proposals, products: this.products() };
    });
  };

  /** AdCP drafts state a budget and a flight. The opening draft uses only the seller's own: its minimum and its window. */
  private opening(doc: Doc): Composition | undefined {
    const li = doc.line_items?.[0], min = (li?.commitment?.bounds as Doc[] | undefined)?.find((b) => b.unit === "spend")?.min, allowed = li?.flight?.allowed;
    if (!isDec(min) || !allowed?.start || !allowed?.end) return undefined;
    const tomorrow = (Math.floor(Date.parse(this.cfg.now()) / DAY) + 1) * DAY, start = Math.max(Date.parse(allowed.start), tomorrow);
    const c = { amount: min.text, currency: String(li.pricing?.[0]?.currency), start: start === Date.parse(allowed.start) ? allowed.start : storeInstant(new Date(start).toISOString()), end: allowed.end };
    return wholeDays(c.start, c.end) ? c : undefined;
  }

  private products(): AdcpBody[] {
    return Object.keys(this.cfg.context.product_catalog).map((product_id) => ({ product_id, name: product_id }));
  }

  refineProposals: ToolHandler = (args, call) => {
    const a = this.acct(call), refinements = args.refinements as AdcpBody[];
    if (!a) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    if (refinements.length !== 1) return adcpError("UNSUPPORTED_FEATURE", "This bridge preview accepts exactly one refinement per refine_proposals call.", "correctable", { field: "refinements" });
    const r = refinements[0]!;
    const unknown = unknownField(args, KNOWN_FIELDS.refine_proposals!, "") ?? unknownField(r, KNOWN_FIELDS["refine_proposals/refinements/*"]!, "refinements[0].")
      ?? unknownField((r.constraints as AdcpBody | undefined)?.flight, KNOWN_FIELDS["refine_proposals/refinements/*/constraints/flight"]!, "refinements[0].constraints.flight.");
    if (unknown) return unknown;
    const extra = ["product_changes", "alternatives", "criteria", "remove_media_buy_frequency_cap", "ask", "change_kind"].find((f) => r[f] !== undefined && !(f === "change_kind" && r[f] === "new"));
    if (extra) return adcpError("UNSUPPORTED_FEATURE", `This bridge does not support ${extra} in refinements.`, "correctable", { field: `refinements[0].${extra}` });
    const src = this.recs.get(String(r.proposal_id));
    if (!src || src.owner !== call.principal) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(r.proposal_id)}.`, "correctable");
    return this.idempotent(call, args, async () => {
      if (src.sent) return adcpError("INVALID_STATE", "An accept is unresolved. Send it again first.", "correctable");
      if (src.declined || src.media_buy_id || src.task) return adcpError("INVALID_STATE", "The proposal is closed.", "terminal");
      const result = r.action === "finalize" ? await this.finalize(src, a.store) : await this.revise(src, (r.constraints ?? {}) as AdcpBody, a.store);
      return { adcp_version: ADCP_WIRE_VERSION, status: "completed", results: [result], products: [] };
    });
  };

  private unable = (src: Rec, reason_code: string, reason: string, unsatisfied?: string[]): AdcpBody => ({ source_proposal_id: src.adcp.proposal_id, outcome: "unable", reason_code, reason, ...(unsatisfied ? { unsatisfied_constraints: unsatisfied } : {}) });

  private async revise(src: Rec, constraints: AdcpBody, store: AampClient): Promise<AdcpBody> {
    const other = Object.keys(constraints).filter((k) => k !== "total_budget" && k !== "flight");
    if (other.length) return this.unable(src, "unsupported_dimension", `Unsupported constraint: ${other.join(", ")}.`, other);
    if (!Object.keys(constraints).length) return this.unable(src, "uninterpreted", "No typed constraint to apply.");
    const tb = constraints.total_budget as { min?: number; max?: number; currency: string } | undefined, fl = constraints.flight as { start_no_later_than?: string; end_no_earlier_than?: string } | undefined;
    const c = { ...src.composition };
    if (tb) { c.amount = String(tb.max ?? tb.min); c.currency = tb.currency; }
    if (fl?.start_no_later_than) c.start = fl.start_no_later_than;
    if (fl?.end_no_earlier_than) c.end = fl.end_no_earlier_than;
    if (!wholeDays(c.start, c.end)) return this.unable(src, "constraint_unsatisfiable", "The store books whole UTC days, so the flight must start and end at 00:00 UTC.", ["flight"]);
    const doc = (await store.get(src.store_id)) as Doc;
    const d = await this.draft(src.owner, doc, c, this.briefs.get(src)!, String(src.adcp.proposal_id));
    if (!d.rec) return this.unable(src, "constraint_unsatisfiable", d.why!, Object.keys(constraints));
    return { source_proposal_id: src.adcp.proposal_id, outcome: "revised", proposals: [d.rec.adcp] };
  }

  private terms(rec: Rec): AdcpBody {
    return { amount: Number(rec.composition.amount), line_item_ids: [String(rec.doc.line_items[0].line_item_id)], ...wholeDays(rec.composition.start, rec.composition.end)! };
  }

  private async finalize(src: Rec, store: AampClient): Promise<AdcpBody> {
    if (src.adcp.proposal_status !== "draft") return this.unable(src, "source_unavailable", "Only a draft can be finalized.");
    if (src.successor) return this.unable(src, "source_unavailable", `Already finalized as ${src.successor}.`);
    if (!store.calls.includes("hold") || src.doc.line_items[0].hold_terms?.available !== true) return this.unable(src, "source_unavailable", "The seller offers no hold on this line, and an AdCP 3.2 committed proposal is an inventory hold.");
    const now = (await store.get(src.store_id)) as Doc;
    if (!decEq2(now.version, src.version)) return this.unable(src, "source_unavailable", "The seller has issued a newer version; revise first.");
    // A line has one hold (5.1.3), and a new composition replaces it. Never take over one this proposal did not place.
    if (["held", "requested"].includes(String(now.line_items[0].hold?.status))) return this.unable(src, "source_unavailable", "The seller already holds this line for another composition; decline it or let it lapse first.");
    const receipt = await store.hold(src.store_id, this.terms(src));
    // The store's own record of the hold, read back: what it holds must be what the buyer saw.
    const held = ((await store.get(src.store_id)) as Doc).line_items[0].hold as Doc | undefined;
    if (receipt.state !== "held" || typeof held?.valid_until !== "string" || held.record_digest !== src.digest || !decEq2(held.version, src.version)) {
      await store.release(src.store_id);
      return this.unable(src, "source_unavailable", "The store's hold is not bound to the terms shown here, so it was released.");
    }
    this.seq += 1;
    const id = `${String(src.adcp.proposal_id).split("#")[0]}#${this.seq}`;
    const committed = { ...structuredClone(src.adcp), proposal_id: id, parent_proposal_id: src.adcp.proposal_id, proposal_status: "committed", expires_at: held.valid_until };
    this.recs.set(id, { ...src, adcp: committed });
    src.successor = id;
    return { source_proposal_id: src.adcp.proposal_id, outcome: "finalized", proposal: committed };
  }

  acceptProposal: ToolHandler = (args, call) => {
    const a = this.acct(call);
    if (!a || (args.account as AdcpBody | undefined)?.account_id !== a.account.account_id) return adcpError("PERMISSION_DENIED", "This agent may not accept for that account.", "terminal");
    const extra = Object.keys(args).find((k) => !["adcp_version", "adcp_major_version", "idempotency_key", "account", "proposal_id", "proposal_terms_digest", "context", "context_id", "governance_context"].includes(k));
    if (extra) return adcpError("UNSUPPORTED_FEATURE", `This bridge does not apply ${extra} at acceptance; it is refused, never dropped (D-66).`, "correctable", { field: extra });
    const rec = this.recs.get(String(args.proposal_id));
    if (!rec || rec.owner !== call.principal) return adcpError("PROPOSAL_NOT_FOUND", `Unknown proposal ${String(args.proposal_id)}.`, "correctable");
    return this.idempotent(call, args, async () => {
      if (rec.declined) return adcpError("INVALID_STATE", "The proposal was declined.", "terminal");
      if (rec.adcp.proposal_status === "accepted" || rec.task) return adcpError("INVALID_STATE", "The proposal was already accepted.", "terminal");
      if (rec.adcp.proposal_status !== "committed") return adcpError("PROPOSAL_NOT_COMMITTED", "Finalize the proposal before accepting it.", "correctable");
      if (!rec.sent && Date.parse(String(rec.adcp.expires_at)) <= Date.parse(this.cfg.now())) return adcpError("PROPOSAL_EXPIRED", "The hold has lapsed; request and finalize a fresh proposal.", "correctable");
      if (args.proposal_terms_digest !== rec.adcp.terms_digest) return adcpError("CONFLICT", "proposal_terms_digest does not match the committed terms.", "correctable");
      // One store key per committed proposal: whatever key the buyer retries with, the store books it once.
      const key = `nfa-op-adcp:${createHash("sha256").update(`${rec.owner}\u0000${String(rec.adcp.proposal_id)}`).digest("hex").slice(0, 48)}`;
      rec.sent = true;
      const order = await a.store.accept(rec.store_id, { ...this.terms(rec), currency: rec.composition.currency, version: Number((rec.version as Dec).text), record_digest: rec.digest, idempotency_key: key })
        .catch((e: unknown) => { if (e instanceof StoreRefusal) rec.sent = false; throw e; });
      rec.sent = false;
      return this.settle(rec, order);
    });
  };

  /** An order is a purchase only once the seller has accepted it. Until then AdCP sees a task, never a media buy. */
  private settle(rec: Rec, order: AdcpBody): AdcpBody {
    const state = String(order.state);
    if (state === "booked") {
      const at = this.cfg.now(), media_buy_id = String(order.booking_id), { expires_at: _e, ...rest } = rec.adcp;
      rec.adcp = { ...rec.adcp, proposal_status: "accepted", media_buy_id, accepted_at: at };
      rec.media_buy_id = media_buy_id;
      const product = ((rest.commercial_terms as AdcpBody).purchases as AdcpBody[])[0]!.product_id;
      return { status: "completed", media_buy_id, revision: 1, media_buy_status: "pending_creatives", confirmed_at: at, accepted_proposal: { ...structuredClone(rest), proposal_status: "accepted", media_buy_id, accepted_at: at }, purchase_bindings: [{ purchase_index: 0, product_id: product, package_id: `${media_buy_id}-pkg-0` }], available_actions: [] };
    }
    if (["pending_approval", "booking", "failed"].includes(state)) {
      rec.task = String(order.booking_id);
      return { status: "submitted", task_id: rec.task, message: "The seller has the order and has not booked it yet." };
    }
    return adcpError("CONFLICT", `The order is ${state}.`, "terminal");
  }

  getTaskStatus: ToolHandler = async (args, call) => {
    const a = this.acct(call), rec = [...this.recs.values()].find((r) => r.task === args.task_id && r.owner === call.principal);
    if (!a || !rec) return adcpError("REFERENCE_NOT_FOUND", "Unknown task.", "correctable");
    const at = this.cfg.now(), base = { task_id: rec.task!, task_type: "accept_proposal", protocol: "media-buy", created_at: at, updated_at: at };
    const order = ((await a.store.status(rec.store_id)).booking ?? {}) as AdcpBody, state = String(order.state);
    if (state === "booked") return { ...base, status: "completed", completed_at: at, ...(args.include_result ? { result: this.settle(rec, order) } : {}) };
    if (["rejected", "withdrawn", "cancelled"].includes(state)) {
      const failure = adcpError("CONFLICT", `The seller's order was ${state}.`, "terminal");
      const { code, message } = failure.adcp_error as { code: string; message: string };
      return { ...failure, ...base, completed_at: at, error: { code, message }, ...(args.include_result ? { result: failure } : {}) };
    }
    return { ...base, status: "working" };
  };

  declineProposals: ToolHandler = (args, call) => {
    const a = this.acct(call);
    if (!a) return adcpError("PERMISSION_DENIED", "Unknown agent.", "terminal");
    return this.idempotent(call, args, async () => {
      const results: AdcpBody[] = [];
      for (const d of args.declines as AdcpBody[]) {
        const rec = this.recs.get(String(d.proposal_id)), proposal_id = String(d.proposal_id);
        if (!rec || rec.owner !== call.principal) { results.push({ proposal_id, outcome: "unable", reason: "Unknown proposal." }); continue; }
        if (rec.sent) { results.push({ proposal_id, outcome: "unable", reason: "An accept is unresolved. Send it again first." }); continue; }
        if (rec.media_buy_id || rec.task) { results.push({ proposal_id, outcome: "unable", reason: "The proposal was already executed." }); continue; }
        if (!rec.declined) await a.store.decline(rec.store_id, String(d.reason));
        for (const r of this.recs.values()) if (r.store_id === rec.store_id && r.owner === rec.owner) r.declined = true; // the store declines the whole version
        results.push({ proposal_id, outcome: "declined" });
      }
      return { results };
    });
  };

  getAdcpCapabilities: ToolHandler = () => ({
    adcp_version: ADCP_WIRE_VERSION, status: "completed", adcp: { major_versions: [3], supported_versions: ["3.2"], idempotency: { supported: true, replay_ttl_seconds: 86400 } },
    supported_protocols: ["media_buy"], media_buy: { lifecycle_tools: ["request_proposals", "refine_proposals", "accept_proposal", "decline_proposals"], proposal_refinement: { supported_dimensions: ["total_budget", "flight"] } },
  });

  tools(): Record<string, { description: string; handler: ToolHandler }> {
    const tool = (description: string, handler: ToolHandler) => ({ description: `${description} Prototype over an AAMP store.`, handler });
    return {
      get_adcp_capabilities: tool("Capabilities.", this.getAdcpCapabilities), request_proposals: tool("The store's offers for this brand.", this.requestProposals),
      refine_proposals: tool("Revise budget and flight, or finalize into a hold.", this.refineProposals), accept_proposal: tool("Accept a committed proposal.", this.acceptProposal),
      decline_proposals: tool("Decline proposals.", this.declineProposals), get_task_status: tool("Whether the seller has booked an accepted order.", this.getTaskStatus),
    };
  }

  inspect(id: string) { const r = this.recs.get(id); return r && { store_id: r.store_id, record_digest: r.digest, report: r.report }; }
}
const decEq2 = (a: unknown, b: unknown) => { const x = money(a), y = money(b); return Boolean(x && y && decEq(x, y)); };
