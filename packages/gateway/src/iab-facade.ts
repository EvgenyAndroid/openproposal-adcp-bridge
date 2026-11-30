// Direction C (optional, Phase 4): an IAB REST facade so an unchanged IAB buyer-agent client (iab-agentic-primitives
// v0.5.1 wire contract) can buy from a native AdCP 3.2 seller through the bridge. Scope is deliberately narrow and every
// gap is refused, not papered over (D-37):
//   GET /products                 the connector's verified product catalog (no prices: AdCP prices come per proposal)
//   POST /api/v1/quotes           PG only: request_proposals, then refine to the exact impressions x CPM budget and flight
//   POST /api/v1/deals            finalize (inventory hold) then accept_proposal with the quoted terms_digest
//   GET /api/v1/deals/{id}        the stored deal
// Negotiation, makegoods, cancels and change requests answer 501. Requests and responses are validated against the
// primitives' JSON Schemas. Every AdCP call goes through BridgeApi's durable outbox, post-conditions and reconciliation.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { createHttpServer } from "@nfa-op-adcp/adcp-binding";
import { join } from "node:path";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { capabilityChecks, downstreamKey, jcs, type PostCondition, type RequestBuild } from "@nfa-op-adcp/core";
import type { BridgeContext } from "@nfa-op-adcp/profile";
import { ConcurrentChange, SimulatedCrash, type BridgeApi } from "./bridge-api.ts";
import type { BridgeProposalRecord, OperationRecord, Store } from "./store.ts";

/**
 * #8 / D-37: a facade PG deal is a seller-delivered AdCP media buy with no OpenRTB deal id. The buyer learns that from the
 * product list and the quote, before it books, not only from the booked deal's activation instructions.
 */
const NO_DEAL_ID = "Seller-delivered AdCP media buy: no OpenRTB deal id is issued, so there is nothing to activate in a DSP (D-37).";
const ACTIVATION_EXT = { openrtb_deal_id: "not_issued", activation: "seller_delivered", note: NO_DEAL_ID } as const;

export interface IabFacadeConfig {
  now: () => string;
  store: Store;
  api: BridgeApi;
  /** iab-agentic-primitives spec/jsonschema directory (pinned v0.5.1 checkout). */
  primitives_schema_dir: string;
  /** Facade API key -> AdCP principal. Keys are generated at startup; never stored in the repository. */
  keys: Map<string, { principal: string; account: { account_id: string }; brand: { domain: string } }>;
  seller: { seller_id: string; endpoint: string; organization_id: string };
  /** The connector's verified catalog: IAB product id = AdCP product id, with the seller's declared delivery type. */
  products: { product_id: string; name: string; description?: string; delivery_type: "guaranteed" | "non_guaranteed" }[];
  /** Connector configuration: the UTC offset IAB date-only flights are read in (D-10 forbids guessing). */
  flight_utc_offset: string;
  context: Pick<BridgeContext, "seller_capabilities">;
}

/** booked: the quote a deal reply belongs to, from the request or record, never read from the body itself (D62-02). */
type Reply = { status: number; body: unknown; booked?: string };
type Who = { principal: string; account: { account_id: string }; brand: { domain: string } };
/** The one binding term outside the spend-only profile that the facade verifies itself (R2-05). */
const IMPRESSIONS = ["/commercial_terms/purchases/0/impressions"];
const err = (status: number, error: string, message: string, unsupported: { capability: string; path: string; reason: string }[] = []): Reply =>
  ({ status, body: { detail: { error, message, unsupported } } });
const unsupported = (capability: string, path: string, reason: string) => err(400, "unsupported_capability", reason, [{ capability, path, reason }]);
const WIRE = { adcp_version: "3.2", adcp_major_version: 3 };
type SuccessSchema = "QuoteResponse" | "DealBookingResponse" | "ProductListResponse";
const UNSETTLED = ["DISPATCH_PENDING", "DISPATCHED", "OUTCOME_UNKNOWN", "RECONCILING", "MANUAL_REVIEW_REQUIRED"];
/**
 * R8-10: a buyer_identity that reveals anything. The facade cannot verify one against the key's configured account and
 * brand (the only identity the seller sees), so it is refused, never ignored; an empty or all-null object reveals nothing.
 */
const revealsIdentity = (v: unknown): boolean => typeof v === "object" && v !== null && Object.values(v).some((x) => x !== null && x !== undefined);

function readJson(req: IncomingMessage, limit = 256 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

/** A CPM number as integer micros, or undefined when it is not exactly representable (never rounded). */
export function toMicros(n: unknown): bigint | undefined {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
  const s = String(n);
  if (/e/i.test(s)) return undefined;
  const [int, frac = ""] = s.split(".");
  return frac.length > 6 ? undefined : BigInt(int!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

/** impressions x CPM / 1000 as a wire number, if exact and representable as a JSON number (D-05). */
export function budgetFor(impressions: number, cpmMicros: bigint): number | undefined {
  const micros = BigInt(impressions) * cpmMicros; // budget in micros x 1000
  if (micros % 1000n !== 0n) return undefined;
  const m = micros / 1000n;
  const text = `${m / 1_000_000n}.${String(m % 1_000_000n).padStart(6, "0")}`.replace(/\.?0+$/, "");
  const n = Number(text);
  return String(n) === text && Number.isSafeInteger(Number(m)) ? n : undefined;
}

export class IabFacade {
  private readonly cfg: IabFacadeConfig;
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(cfg: IabFacadeConfig) {
    this.cfg = cfg;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    (addFormatsModule as unknown as (a: Ajv2020) => Ajv2020)(ajv);
    for (const name of ["QuoteRequest", "QuoteResponse", "DealBookingRequest", "DealBookingResponse", "ErrorEnvelope", "ProductListResponse"]) {
      this.validators.set(name, ajv.compile(JSON.parse(readFileSync(join(cfg.primitives_schema_dir, "protocol", `${name}.json`), "utf8"))));
    }
  }

  /** Validate against the primitives schema. The schema accepts 1.0 as an integer; the Python model does not, so money is checked again. */
  valid(name: string, value: unknown): boolean {
    return this.validators.get(name)!(value) === true;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // D-62: nothing leaves the facade without passing its schema (see outgoing).
    const send = async (r: Reply, success?: SuccessSchema): Promise<void> => {
      const out = await this.outgoing(r, success).catch(() => err(500, "internal", "The reply could not be checked against its schema, so it was not sent."));
      res.writeHead(out.status, { "content-type": "application/json" }).end(JSON.stringify(out.body));
    };
    const path = (req.url ?? "").split("?")[0] ?? "";
    try {
      if (req.method === "GET" && path === "/products") return send(this.productList(req.url ?? ""), "ProductListResponse");
      const key = req.headers["x-api-key"] ?? /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      const who = typeof key === "string" ? this.cfg.keys.get(key) : undefined;
      if (!who) return send(err(401, "unauthorized", "Send a facade API key in X-Api-Key or Authorization: Bearer."));
      let m: RegExpExecArray | null;
      if (req.method === "GET" && (m = /^\/api\/v1\/deals\/([^/]+)$/.exec(path))) return send(await this.readDeal(who.principal, m[1]!), "DealBookingResponse");
      if (req.method !== "POST") return send(err(404, "not_found", "No such route."));
      let body: Record<string, any>;
      try { body = (await readJson(req)) as Record<string, any>; } catch { return send(err(400, "validation", "The body is not valid JSON.")); }
      if (path === "/api/v1/quotes") return send(await this.quote(who, body), "QuoteResponse");
      if (path === "/api/v1/deals") return send(await this.book(who, body), "DealBookingResponse");
      if (path === "/proposals" || path.startsWith("/api/v1/negotiations") || path.startsWith("/api/v1/change-requests") || /^\/api\/v1\/deals\/[^/]+\/(makegoods|cancel)$/.test(path)) {
        return send(err(501, "unsupported_capability", "Negotiation, makegoods, cancellation and change requests are not offered: AdCP 3.2 fixed-price proposals have no counterpart the facade can enforce.", [{ capability: path, path: "$", reason: "not implemented by this facade (D-37)" }]));
      }
      return send(err(404, "not_found", "No such route."));
    } catch (e) {
      if (e instanceof SimulatedCrash) { res.destroy(); return; } // fault injection: the process "died", no reply
      return send(err(500, "internal", (e as Error).message));
    }
  }

  /**
   * D-62: every reply is checked against its iab-agentic-primitives schema (errors against ErrorEnvelope) before it is
   * sent; an invalid body never leaves the facade. A deal that fails its schema is still a booking: the seller accepted
   * it and the quote's owner and deal stay recorded, so no other key can book it again. The reply says so and names the
   * media buy and deal, read from the quote's record (never from the rejected body, D62-02), and the quote is flagged
   * for an operator. The reply does not depend on that flag write (D62-01): a failed write is retried by the next
   * replay or GET, which return the same answer.
   */
  private async outgoing(r: Reply, success?: SuccessSchema): Promise<Reply> {
    const schema = r.status < 400 && success ? success : "ErrorEnvelope";
    if (this.valid(schema, r.body)) return r;
    if (schema === "DealBookingResponse") {
      const rec = r.booked ? await this.cfg.store.getProposal(r.booked) : undefined;
      if (rec?.state !== "accepted" || !(rec.ext?.iab as Record<string, any> | undefined)?.deal) {
        return err(500, "internal", "The facade's deal reply failed the iab-agentic-primitives DealBookingResponse schema, so it was not sent. Read the deal with GET /api/v1/deals/{deal_id} before booking again.");
      }
      const dealId = `dl_${rec.bridge_proposal_id.slice(3)}`, mediaBuy = await this.mediaBuy(rec);
      await this.cfg.store.mergeExtIfAbsent(rec.bridge_proposal_id, "iab", "response_invalid", { response_invalid: { schema, at: this.cfg.now() } }).catch(() => undefined);
      return err(500, "internal", `The seller accepted media buy ${mediaBuy} and it is recorded as deal ${dealId}, but the deal fails the iab-agentic-primitives DealBookingResponse schema, so it was not sent. Do not book this quote again: it needs operator review. A retry with the same idempotency_key returns this answer.`);
    }
    return err(500, "internal", `The facade's reply failed the iab-agentic-primitives ${schema} schema, so it was not sent.${schema === "ErrorEnvelope" ? "" : " Nothing was booked."}`);
  }

  /** The media buy the seller returned to the confirmed accept_proposal of this quote. */
  private async mediaBuy(rec: BridgeProposalRecord): Promise<string> {
    for (const id of [...rec.operations].reverse()) {
      const op = await this.cfg.store.getOperation(id);
      if (op?.command === "accept" && op.status === "CONFIRMED") return String((op.response as Record<string, any> | null)?.media_buy_id ?? "");
    }
    return "";
  }

  private productList(url: string): Reply {
    const q = new URL(url, "http://local").searchParams;
    // R8-14: decimal integers within the pinned ProductListRequest bounds, else a typed 400 (never echoed fractions or null).
    const page = (name: string, dflt: number, max: number): number | undefined => {
      const raw = q.get(name);
      return raw === null ? dflt : /^\d+$/.test(raw) && Number(raw) <= max ? Number(raw) : undefined;
    };
    const limit = page("limit", 100, 500), offset = page("offset", 0, Number.MAX_SAFE_INTEGER);
    if (limit === undefined || limit < 1 || offset === undefined) return err(400, "validation", "limit must be an integer from 1 to 500 and offset a non-negative integer.");
    const all = this.cfg.products.map((p) => ({
      product_id: p.product_id, seller_organization_id: this.cfg.seller.organization_id, name: p.name, description: [p.description, NO_DEAL_ID].filter(Boolean).join(" "),
      delivery_type: p.delivery_type === "guaranteed" ? "Guaranteed" : "PMP", pricing_model: "cpm", pricing_type: "fixed",
      ext: { nfa_op_adcp: ACTIVATION_EXT },
    }));
    return { status: 200, body: { products: all.slice(offset, offset + limit), total_count: all.length, limit, offset } };
  }

  /** Idempotency in the body (the IAB contract): scope is (principal, key); the fingerprint is the body without the key. */
  private async claim(kind: string, principal: string, body: Record<string, any>) {
    const scope = JSON.stringify([`iab-${kind}`, principal, String(body.idempotency_key)]);
    const { idempotency_key: _k, ...rest } = body;
    const fingerprint = createHash("sha256").update(jcs(rest)).digest("hex");
    return { scope, fingerprint, claim: await this.cfg.store.claimIdempotency(scope, fingerprint, this.cfg.now()) };
  }

  private key(principal: string, scope: string, step: string): string {
    return downstreamKey({ command_id: createHash("sha256").update(`${scope}\u0000${step}`).digest("hex"), principal, provider: this.cfg.seller.endpoint });
  }

  private capability(tools: string[]): Reply | undefined {
    const reasons: string[] = [];
    for (const t of tools) capabilityChecks(t, { seller_capabilities: this.cfg.context.seller_capabilities } as BridgeContext, (_r, _p, reason) => reasons.push(reason));
    const dims = this.cfg.context.seller_capabilities?.supported_dimensions ?? [];
    if (!dims.includes("total_budget") || !dims.includes("flight")) reasons.push("The seller does not declare the total_budget and flight refinement dimensions.");
    return reasons.length ? err(400, "unsupported_capability", [...new Set(reasons)].join(" "), [{ capability: "adcp_seller", path: "$", reason: "seller capability" }]) : undefined;
  }

  private pending(op: OperationRecord): Reply {
    if (op.status === "MANUAL_REVIEW_REQUIRED") {
      return err(503, "contention", `The seller's answer to ${op.command} did not match the quote (${op.post_condition_failures.join(", ")}); an operator is reviewing what the seller holds. Nothing is booked by the facade until that is resolved.`);
    }
    return err(503, "contention", `The seller's answer to ${op.command} is not settled yet (${op.status}); retry with the same idempotency_key.`);
  }

  private async quote(who: Who, body: Record<string, any>): Promise<Reply> {
    if (!this.valid("QuoteRequest", body)) return err(400, "validation", "The body does not match the iab-agentic-primitives v0.5.1 QuoteRequest schema.");
    const { scope, fingerprint, claim } = await this.claim("quote", who.principal, body);
    if (claim.kind === "conflict") return err(409, "idempotency_conflict", "idempotency_key was already used with a different request body");
    if (claim.kind === "replay") return { status: claim.status, body: claim.body };
    // New or still in flight: the workflow resumes from its durable record (R2-06). Every step has a downstream key
    // derived from (scope, step), so a resumed step replays at the seller instead of executing again.
    let reply: Reply;
    try {
      reply = await this.quoteResume(who, body, scope);
    } catch (e) {
      if (!(e instanceof ConcurrentChange)) throw e;
      reply = err(503, "contention", "Another request with this idempotency_key is working on the same quote; retry with the same key.");
    }
    // A completed reply is immutable (R3-02): if another attempt completed this key first, its reply stands.
    if (reply.status !== 503 && !(await this.cfg.store.completeIdempotency(scope, reply.status, reply.body))) {
      const now = await this.cfg.store.claimIdempotency(scope, fingerprint, this.cfg.now());
      if (now.kind === "replay") return { status: now.status, body: now.body };
    }
    return reply;
  }

  private async quoteResume(who: Who, body: Record<string, any>, scope: string): Promise<Reply> {
    // Refuse what cannot be carried, field by field; nothing is silently dropped (D-37).
    if (body.deal_type !== "PG") return unsupported("deal_type", "$.deal_type", `deal_type ${String(body.deal_type)} is not offered: an AdCP 3.2 accepted proposal is a guaranteed media buy, so only PG maps.`);
    if ((body.media_type ?? "digital") !== "digital") return unsupported("media_type", "$.media_type", `${String(body.media_type)} is not a supported media_type`);
    for (const f of ["linear_tv", "audience_plan", "rate_card_id", "consent_context"]) {
      if (body[f] !== undefined && body[f] !== null) return unsupported(f, `$.${f}`, `${f} has no AdCP 3.2 counterpart the facade can enforce`);
    }
    if (revealsIdentity(body.buyer_identity)) return unsupported("buyer_identity", "$.buyer_identity", "buyer_identity cannot be verified against this API key's configured account and brand, and prices are not tiered by identity; send it null or empty.");
    // D-62: agent_url is offered for registry trust verification, which the facade does not perform. Refused, never
    // ignored: a buyer that sends one expects it to be checked. Null, empty or absent keeps the flow.
    if (typeof body.agent_url === "string" && body.agent_url !== "") return unsupported("agent_url", "$.agent_url", "agent_url asks for registry trust verification of the buyer agent, which this facade does not perform; send it null or omit it.");
    if (body.target_cpm && body.target_cpm.currency !== undefined && body.target_cpm.currency !== "USD") return unsupported("currency", "$.target_cpm.currency", "Only USD is offered.");
    if (!Number.isSafeInteger(body.impressions) || body.impressions <= 0) return err(400, "validation", "impressions is required for PG deals");
    const dates = /^\d{4}-\d{2}-\d{2}$/;
    if (!dates.test(String(body.flight_start)) || !dates.test(String(body.flight_end)) || body.flight_start > body.flight_end) {
      return err(400, "validation", "flight_start and flight_end (YYYY-MM-DD, ordered) are required; the facade never defaults a flight");
    }
    const product = this.cfg.products.find((p) => p.product_id === body.product_id);
    if (!product) return err(404, "not_found", "Unknown product_id.");
    const cap = this.capability(["request_proposals", "refine_proposals", "accept_proposal"]);
    if (cap) return cap;
    // R2-05: PG promises guaranteed impressions. Only a guaranteed-delivery product of a seller that contracts an
    // impression volume (the 3.2.12 `impressions` refinement dimension) can back that; budget / CPM arithmetic cannot.
    if (product.delivery_type !== "guaranteed" || !(this.cfg.context.seller_capabilities?.supported_dimensions ?? []).includes("impressions")) {
      return unsupported("deal_type", "$.deal_type", "PG needs a seller-contracted impression volume on a guaranteed-delivery product; this seller or product does not offer one, so no guaranteed quote is issued.");
    }
    const start = `${body.flight_start}T00:00:00${this.cfg.flight_utc_offset}`, end = `${body.flight_end}T23:59:59${this.cfg.flight_utc_offset}`;
    const id = `qt_${createHash("sha256").update(scope).digest("hex").slice(0, 20)}`;

    // Step 0: the durable record (deterministic id), created once.
    let rec = await this.cfg.store.getProposal(id);
    if (!rec) {
      rec = { bridge_proposal_id: id, principal: who.principal, artifact_id: "iab-quote-request", seller_id: this.cfg.seller.seller_id, revision: 0, snapshots: [], current_proposal_id: "", state: "draft", operations: [], connector: this.cfg.api.currentConnector(), ext: { iab: { request: body } } };
      try { await this.cfg.store.insertProposal(rec); } catch { throw new ConcurrentChange(`quote ${id} was created concurrently`); }
    }
    const iab = rec.ext?.iab as Record<string, any> | undefined;
    if (iab?.quote) return { status: 200, body: iab.quote };
    // An unsettled step from an earlier attempt is settled first (sent if never sent, otherwise reconciled).
    if (rec.pending_operation) {
      const op = await this.cfg.api.settleOperation(rec.pending_operation);
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      rec = (await this.cfg.store.getProposal(id))!;
    }
    const last = rec.operations.length ? await this.cfg.store.getOperation(rec.operations.at(-1)!) : undefined;
    // A step another attempt is still running is pending, never a refusal: a final 422 would be stored immutably.
    if (last && UNSETTLED.includes(last.status)) return this.pending(last);
    if (last && last.status !== "CONFIRMED") return err(422, "validation", `The seller could not quote these terms (${last.command}: ${last.status}${last.post_condition_failures.length ? `: ${last.post_condition_failures.join(", ")}` : ""}).`);

    // Step 1: the seller's draft.
    if (rec.snapshots.length === 0) {
      const brief = `IAB PG quote request: product ${product.product_id} (${product.name}); ${body.impressions} guaranteed impressions; flight ${start} to ${end}; fixed CPM.`;
      const build: RequestBuild = { request: { ...WIRE, idempotency_key: this.key(who.principal, scope, "request"), brief, brand: who.brand }, post_conditions: [], report: null as never };
      const op = await this.cfg.api.dispatchOn(id, "request", "request_proposals", build, null, { profile_allow: IMPRESSIONS });
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      if (op.status !== "CONFIRMED") return err(422, "validation", `The seller refused the request (${op.status}).`);
      rec = (await this.cfg.store.getProposal(id))!;
    }
    const draft = rec.snapshots[0] as Record<string, any>;
    const purchases = (draft.commercial_terms?.purchases ?? []) as Record<string, any>[];
    const pricing = purchases[0]?.pricing ?? {};
    if (purchases.length !== 1 || purchases[0]!.product_id !== product.product_id || pricing.pricing_model !== "cpm" || typeof pricing.fixed_price !== "number") {
      return unsupported("product_id", "$.product_id", "The seller's draft is not a single fixed-price CPM purchase of this product.");
    }
    if (pricing.currency !== "USD") return unsupported("currency", "$.target_cpm.currency", `The seller prices in ${String(pricing.currency)}; the unchanged IAB buyer can only buy in USD.`);
    const cpm = toMicros(pricing.fixed_price);
    if (cpm === undefined) return unsupported("pricing", "$.pricing.final_cpm", "The seller's CPM is finer than one micro and cannot be quoted without rounding.");
    const amount = budgetFor(body.impressions, cpm);
    if (amount === undefined) return unsupported("impressions", "$.impressions", "impressions x CPM / 1000 is not an exact amount; choose a multiple that is.");

    // Step 2: revise to the exact budget, flight and contracted volume.
    if (rec.snapshots.length === 1) {
      const build: RequestBuild = {
        request: { ...WIRE, idempotency_key: this.key(who.principal, scope, "revise"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: amount, max: amount, currency: "USD" }, flight: { start_no_later_than: start, end_no_earlier_than: end }, impressions: { min: body.impressions } } }] },
        post_conditions: this.quotePost(amount, start, end, product.product_id, pricing.fixed_price, body.impressions), report: null as never,
      };
      const op = await this.cfg.api.dispatchOn(id, "revise", "refine_proposals", build, String(draft.terms_digest), { profile_allow: IMPRESSIONS });
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      if (op.status !== "CONFIRMED") return err(422, "validation", `The seller could not meet the quote terms (${op.status}${op.post_condition_failures.length ? `: ${op.post_condition_failures.join(", ")}` : ""}).`);
      rec = (await this.cfg.store.getProposal(id))!;
    }

    // Step 3: the quote, persisted once; a retry returns exactly this.
    const revised = rec.snapshots.at(-1) as Record<string, any>;
    const money = { amount_micros: Number(cpm), currency: "USD" };
    const quote = {
      quote_id: id, status: "available", deal_type: "PG", media_type: "digital",
      product: { product_id: product.product_id, name: product.name },
      pricing: { base_cpm: money, final_cpm: money, pricing_model: "cpm", pricing_type: "fixed", rationale: `Fixed CPM from the AdCP seller's proposal. target_cpm is advisory and was not sent. ${NO_DEAL_ID}` },
      terms: { impressions: revised.commercial_terms.purchases[0].impressions, flight_start: body.flight_start, flight_end: body.flight_end, guaranteed: true },
      seller_id: this.cfg.seller.seller_id, created_at: this.cfg.now(), expires_at: revised.expires_at,
    };
    const reply = { quote, x_nfa_op_adcp: { adcp_proposal_id: revised.proposal_id, terms_digest: revised.terms_digest, total_budget: amount, contracted_impressions: body.impressions, flight: { start, end }, ...ACTIVATION_EXT, evidence: "fixture" } };
    // C-03: merged only while absent, never as a whole-record write, so a delayed retry cannot erase a booking claim
    // made after another attempt's quote; every attempt returns the persisted winner.
    const persisted = await this.cfg.store.mergeExtIfAbsent(id, "iab", "quote", { quote: reply, quote_post: this.quotePost(amount, start, end, product.product_id, pricing.fixed_price, body.impressions) });
    return { status: 200, body: persisted };
  }

  /** What every snapshot of a PG quote must keep, from the revise through finalize and acceptance (R2-05). */
  private quotePost(amount: number, start: string, end: string, productId: string, cpm: number, impressions: number): PostCondition[] {
    return [
      { id: "revise.total_budget", pointer: "/commercial_terms/total_budget", expected: { amount, currency: "USD" }, why: "impressions x CPM / 1000" },
      { id: "revise.flight_exact", pointer: "/commercial_terms/purchases/0", expected: { start_time: start, end_time: end }, why: "the quoted flight" },
      { id: "revise.single_fixed_cpm", pointer: "/commercial_terms/purchases", expected: "one fixed CPM purchase", why: "v0.1 subset" },
      { id: "iab.same_product", pointer: "/commercial_terms/purchases/0/product_id", expected: productId, why: "the quoted product" },
      { id: "iab.cpm_unchanged", pointer: "/commercial_terms/purchases/0/pricing/fixed_price", expected: cpm, why: "the quoted CPM" },
      { id: "iab.impressions_exact", pointer: "/commercial_terms/purchases/0/impressions", expected: impressions, why: "the guaranteed volume is the seller's contracted quantity" },
    ];
  }

  private async book(who: { principal: string; account: { account_id: string }; brand: { domain: string } }, body: Record<string, any>): Promise<Reply> {
    if (!this.valid("DealBookingRequest", body)) return err(400, "validation", "The body does not match the iab-agentic-primitives v0.5.1 DealBookingRequest schema.");
    for (const f of ["audience_plan", "consent_context"]) {
      if (body[f] !== undefined && body[f] !== null) return unsupported(f, `$.${f}`, `${f} has no AdCP 3.2 counterpart the facade can enforce`);
    }
    // R8-10: every quote was priced for no buyer identity (quotes revealing one are refused), so a booking that reveals
    // one is inconsistent with it (deals.py: consistent with the quoted identity). Refused before any effect.
    if (revealsIdentity(body.buyer_identity)) return unsupported("buyer_identity", "$.buyer_identity", "buyer_identity must be consistent with the identity the quote was priced for; quotes carry none and the facade cannot verify one, so send it null or empty.");
    const { scope, fingerprint, claim } = await this.claim("deal", who.principal, body);
    if (claim.kind === "conflict") return err(409, "idempotency_conflict", "idempotency_key was already used with a different request body");
    // D62-02: a deal is only ever this key's booking of the quote it names, so that quote is the trusted owner of the reply.
    const booked = String(body.quote_id);
    if (claim.kind === "replay") return { status: claim.status, body: claim.body, booked };
    // A claim still in flight is resumed: every step is keyed per (scope, step) and the record says how far it got.
    let reply: Reply;
    try {
      reply = await this.bookResume(who, body, scope);
    } catch (e) {
      if (!(e instanceof ConcurrentChange)) throw e;
      reply = err(503, "contention", "The quote is being changed by another request; retry with the same idempotency_key.");
    }
    // A completed reply is immutable (R3-02): if another attempt completed this key first, its reply stands.
    if (reply.status !== 503 && !(await this.cfg.store.completeIdempotency(scope, reply.status, reply.body))) {
      const now = await this.cfg.store.claimIdempotency(scope, fingerprint, this.cfg.now());
      if (now.kind === "replay") return { status: now.status, body: now.body, booked };
    }
    return { ...reply, booked };
  }

  private async bookResume(who: { principal: string; account: { account_id: string } }, body: Record<string, any>, scope: string): Promise<Reply> {
    let rec = await this.cfg.store.getProposal(String(body.quote_id));
    const iab = rec?.ext?.iab as Record<string, any> | undefined;
    if (!rec || rec.principal !== who.principal || !iab?.quote) return err(404, "not_found", "Unknown quote_id.");
    if (iab.deal) return iab.booking_scope === scope ? { status: 200, body: iab.deal } : err(409, "contention", `The quote is already booked as ${String(iab.deal.deal.deal_id)}.`);
    if (iab.booking_scope && iab.booking_scope !== scope) return err(409, "contention", "Another booking of this quote is in progress.");
    if (!iab.booking_scope) {
      if (rec.state === "draft" && Date.parse(this.cfg.now()) >= Date.parse(String(iab.quote.quote.expires_at))) return err(410, "quote_expired", "The quote has expired; request a new quote.");
      // R8-11: only an absent booking scope can be claimed, atomically; a key that loses gets the typed 409 (D-38).
      const owner = await this.cfg.store.mergeExtIfAbsent(rec.bridge_proposal_id, "iab", "booking_scope", { booking_scope: scope, notes: body.notes ?? null });
      if (owner !== scope) return err(409, "contention", "Another booking of this quote is in progress.");
      rec = (await this.cfg.store.getProposal(rec.bridge_proposal_id))!;
    }
    if (rec.pending_operation) {
      const op = await this.cfg.api.settleOperation(rec.pending_operation);
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      rec = (await this.cfg.store.getProposal(rec.bridge_proposal_id))!;
    }
    const q = iab.quote.x_nfa_op_adcp;
    if (rec.state === "draft") {
      const current = rec.snapshots.at(-1) as Record<string, any>;
      if (current.terms_digest !== q.terms_digest) return err(409, "contention", "The proposal no longer matches the quote.");
      const fin: RequestBuild = {
        request: { ...WIRE, idempotency_key: this.key(who.principal, scope, "finalize"), refinements: [{ proposal_id: current.proposal_id, action: "finalize" }] },
        post_conditions: [
          { id: "finalize.terms_unchanged", pointer: "/terms_digest", expected: q.terms_digest, why: "the quoted terms" },
          { id: "finalize.inventory_hold", pointer: "/proposal_status", expected: "committed", why: "3.2 finalize is an inventory hold" },
          ...(iab.quote_post as PostCondition[]),
        ], report: null as never,
      };
      const op = await this.cfg.api.dispatchOn(rec.bridge_proposal_id, "finalize", "refine_proposals", fin, String(current.terms_digest), { profile_allow: IMPRESSIONS });
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      if (op.status !== "CONFIRMED") return err(409, "contention", `The seller could not hold the quoted terms (${op.status}${op.post_condition_failures.length ? `: ${op.post_condition_failures.join(", ")}` : ""}); request a new quote.`);
      rec = (await this.cfg.store.getProposal(rec.bridge_proposal_id))!;
    }
    if (rec.state === "committed") {
      const committed = rec.snapshots.at(-1) as Record<string, any>;
      const acc: RequestBuild = {
        request: { ...WIRE, idempotency_key: this.key(who.principal, scope, "accept"), account: who.account, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest },
        post_conditions: [{ id: "accept.same_terms", pointer: "/accepted_proposal/terms_digest", expected: q.terms_digest, why: "the buyer booked the quoted terms" }, ...(iab.quote_post as PostCondition[])], report: null as never,
      };
      const op = await this.cfg.api.dispatchOn(rec.bridge_proposal_id, "accept", "accept_proposal", acc, String(committed.terms_digest), { profile_allow: IMPRESSIONS });
      if (UNSETTLED.includes(op.status)) return this.pending(op);
      if (op.status !== "CONFIRMED") return err(409, "contention", `The seller did not accept (${op.status}).`);
      rec = (await this.cfg.store.getProposal(rec.bridge_proposal_id))!;
    }
    if (rec.state !== "accepted") return err(409, "contention", `The quote is ${rec.state}.`);
    // C-03: success is attributed only to the key that still owns the booking.
    if ((rec.ext?.iab as Record<string, any> | undefined)?.booking_scope !== scope) return err(409, "contention", "Another booking of this quote is in progress.");
    const accepted = await this.cfg.store.getOperation(rec.operations.at(-1)!);
    const mediaBuy = String((accepted?.response as Record<string, any> | null)?.media_buy_id ?? "");
    const quote = iab.quote.quote;
    const deal = {
      deal: {
        deal_id: `dl_${rec.bridge_proposal_id.slice(3)}`, deal_type: "PG", status: "booked", quote_id: quote.quote_id, media_type: "digital",
        product: quote.product, pricing: quote.pricing, terms: quote.terms, seller_id: quote.seller_id, created_at: this.cfg.now(),
        activation_instructions: { adcp: `Seller-delivered AdCP media buy ${mediaBuy}. No OpenRTB deal id was issued; there is nothing to activate in a DSP.` },
      },
      x_nfa_op_adcp: { media_buy_id: mediaBuy, terms_digest: q.terms_digest, adcp_proposal_id: (rec.snapshots.at(-1) as Record<string, any>).proposal_id, evidence: "fixture" },
    };
    // R8-11: materialized once; POST, replay and GET all return the one persisted deal, never an unpersisted copy.
    return { status: 200, body: await this.cfg.store.mergeExtIfAbsent(rec.bridge_proposal_id, "iab", "deal", { deal }) };
  }

  private async readDeal(principal: string, dealId: string): Promise<Reply> {
    const rec = dealId.startsWith("dl_") ? await this.cfg.store.getProposal(`qt_${dealId.slice(3)}`) : undefined;
    const deal = (rec?.ext?.iab as Record<string, any> | undefined)?.deal;
    return rec && rec.principal === principal && deal ? { status: 200, body: deal, booked: rec.bridge_proposal_id } : err(404, "not_found", "Unknown deal_id.");
  }
}

export async function startIabFacade(cfg: IabFacadeConfig, port = 0): Promise<{ url: string; http: HttpServer; facade: IabFacade; close: () => Promise<void> }> {
  const facade = new IabFacade(cfg);
  const http = createHttpServer((req, res) => { void facade.handle(req, res); });
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const addr = http.address();
  return { url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}`, http, facade, close: () => new Promise((r) => http.close(() => r())) };
}
