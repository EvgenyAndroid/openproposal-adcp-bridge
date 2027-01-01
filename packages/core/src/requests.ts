// Direction B: build AdCP 3.2 request bodies for a Bridge Profile client talking to a native AdCP seller. Pure: the
// result is a request to send plus a compatibility report; nothing is dispatched here.
import { createHash } from "node:crypto";
import { PROFILE_ID, manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { codeFor, type CodedReason, type CompatibilityReport, type Guarantee, type AuthoritativeCall } from "./compat.ts";
import { isInstant, isPositive, jcs, money, ms, termsDigest, wireNumber, type Dec } from "./primitives.ts";
import { asArray, asRecord, dedupe, type BlockingReason } from "./report.ts";
import { readSource, sourcePointer } from "./op10.ts";

/** One logical bridge command. The downstream key is derived from it per provider (D-14). */
export interface BridgeCommand {
  command_id: string;
  /** Authenticated principal that issued the command. */
  principal: string;
  /** Downstream provider / trust principal the request goes to (e.g. the seller endpoint). */
  provider: string;
}

/** A check the seller's successor must pass before it is treated as satisfying the client's commitment. */
export interface PostCondition {
  id: string;
  pointer: string;
  expected: unknown;
  why: string;
}

export interface RequestBuild {
  request: Record<string, unknown> | null;
  post_conditions: PostCondition[];
  report: CompatibilityReport;
}

const WIRE = { adcp_version: "3.2", adcp_major_version: 3 } as const; // D-02

/**
 * D-14: a stable downstream idempotency key per (provider, principal, command). The client's own key never crosses
 * the trust boundary; the same command always yields the same key, so a retry replays rather than re-executes.
 */
export function downstreamKey(cmd: BridgeCommand): string {
  const h = createHash("sha256").update(`${cmd.provider}\u0000${cmd.principal}\u0000${cmd.command_id}`, "utf8").digest("hex");
  return `nfa-op-adcp:${h.slice(0, 48)}`;
}

function sellerEndpoint(proposal: Record<string, unknown>, ctx: BridgeContext): string | undefined {
  return ctx.identity_map?.[String(proposal.seller_id)]?.adcp_endpoint;
}

function report(operation: "request_proposals" | "refine_proposals" | "accept_proposal" | "decline_proposals", blockers: BlockingReason[], request: Record<string, unknown> | null,
  ctx: BridgeContext, calls: AuthoritativeCall[], preserved: Guarantee[], missing: Guarantee[], profile: string = PROFILE_ID): CompatibilityReport {
  const at = (p: string) => sourcePointer(profile, p);
  const located = (list: Guarantee[]) => list.map((g) => ({ ...g, pointers: g.pointers.map(at) }));
  const coded: CodedReason[] = dedupe(blockers.map((b) => ({ ...b, pointer: at(b.pointer) }))).map((b) => ({ ...b, ...codeFor(b.rule) }));
  const ok = coded.length === 0;
  return {
    report_version: "0.1.0", decision: ok ? "supported" : "unsupported", profile_id: profile, profile_version: profile.split("-v").pop() ?? "",
    mapping_version: manifest.manifest_version, direction: "op_to_adcp", operation, evidence: "fixture",
    source_commit: null, connector_revision: ctx.connector_revision ?? null, source_artifact_id: null, source_hash: null, source: null,
    field_mappings: [], declared_extensions: [], guarantees_preserved: ok ? located(preserved) : [], guarantees_missing: ok ? located(missing) : [],
    blocking_reasons: coded, required_authoritative_calls: ok ? calls : [], dispatched: false,
    pre_dispatch_result: ok ? null : "PRE_MUTATION_UNSUPPORTED", projection: ok ? request : null, projection_label: ok ? "executable" : null,
  };
}

/** Seller capability checks shared by every dispatching builder (and the IAB facade). */
export function capabilityChecks(tool: string, ctx: BridgeContext, block: (rule: string, pointer: string, reason: string) => void) {
  const caps = ctx.seller_capabilities;
  if (!caps) return block("capability.declared", "seller_capabilities", "The seller's get_adcp_capabilities result is not in the verified context.");
  if (caps.adcp_version !== "3.2") block("capability.version", "seller_capabilities/adcp_version", `v0.1 negotiates AdCP 3.2 only; the seller serves ${caps.adcp_version} (D-01, D-02).`);
  if (!caps.lifecycle_tools.includes(tool)) block(`capability.${tool}`, "seller_capabilities/lifecycle_tools", `The seller does not list ${tool}.`);
  const ttl = caps.replay_ttl_seconds;
  if (typeof ttl !== "number" || ttl < 3600 || ttl > 604800) {
    block("capability.idempotency", "seller_capabilities/replay_ttl_seconds", "The seller does not declare adcp.idempotency.replay_ttl_seconds (3600-604800). 3.2.12 clients fail closed before any state-mutating task, since a retry could not be shown to deduplicate.");
  }
}

/** request_proposals (N-06): brief, one brand source and an idempotency key only. No ask, constraints or criteria are invented. */
export function buildRequestProposals(source: Wrapper, ctx: BridgeContext, cmd: BridgeCommand): RequestBuild {
  const { wrapper, blockers: found, profile_id: profile } = readSource(source, ctx);
  const blockers: BlockingReason[] = [...found];
  const block = (rule: string, pointer: string, reason: string) => blockers.push({ rule, pointer, reason });
  const p = asRecord(wrapper.proposal) ?? {};
  if (p.type !== "custom") block("5", "/proposal/type", "Only a custom (brief-driven) proposal starts with request_proposals.");
  const briefRef = p.brief_ref === undefined ? undefined : String(p.brief_ref);
  const brief = briefRef ? ctx.brief_text?.[briefRef] : undefined;
  if (!briefRef) block("N-OP6", "/proposal/brief_ref", "REQUIRED when type is custom.");
  else if (!brief) block("9", "/proposal/brief_ref", "No authorized brief text supplied for this reference; the bridge does not dereference brief_ref itself.");
  const endpoint = sellerEndpoint(p, ctx);
  if (!endpoint) block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).");
  if (!ctx.buyer?.brand) block("D-06", "identity_context/brand", "AdCP requires a brand; it must come from the authenticated identity context.");
  capabilityChecks("request_proposals", ctx, block);
  const ok = dedupe(blockers).length === 0;
  const request = ok ? { ...WIRE, idempotency_key: downstreamKey(cmd), brief, brand: ctx.buyer.brand } : null;
  const li = asRecord(asArray(wrapper.line_items)[0]) ?? {};
  const missing: Guarantee[] = [];
  if (asRecord(li.commitment)) {
    missing.push({ id: "commitment.deferred", description: "request_proposals carries no constraints (N-06); the commitment follows as refine_proposals constraints on the seller's first draft.", pointers: ["/line_items/0/commitment"] });
  }
  const calls: AuthoritativeCall[] = [
    { call: "request_proposals", target: endpoint ?? "seller endpoint", why: "The seller authors the first draft; the bridge never invents proposal or product ids." },
    { call: "refine_proposals", target: endpoint ?? "seller endpoint", why: "Apply the client's commitment as typed constraints to the returned draft." },
  ];
  const preserved: Guarantee[] = [
    { id: "brief.authorized", description: "The brief text comes from the authorized reference, unchanged.", pointers: ["/proposal/brief_ref"] },
    { id: "identity.verified", description: "Brand comes from verified context, not the wrapper.", pointers: [] },
    { id: "idempotency.derived", description: "A downstream key derived per provider; the client's key is not forwarded (D-14).", pointers: [] },
  ];
  return { request, post_conditions: [], report: report("request_proposals", blockers, request, ctx, calls, preserved, missing, profile) };
}

export interface RefineInput {
  /** The seller's AdCP proposal id to refine, from the bridge's id map. */
  source_proposal_id: string;
  action: "revise" | "finalize";
}

/**
 * refine_proposals with exactly one refinement (D-13). `revise` turns the client's commitment into typed constraints:
 * total_budget min = max = amount, and flight bounds. AdCP 3.2.12 flight constraints are bounds only, so exact flight
 * equality is a post-condition on the successor. `finalize` carries no constraints and needs the seller's declared
 * terms-preserving finalize (N-02, D-03).
 */
export function buildRefineProposals(source: Wrapper, input: RefineInput, ctx: BridgeContext, cmd: BridgeCommand): RequestBuild {
  const { wrapper, blockers: found, profile_id: profile } = readSource(source, ctx);
  const blockers: BlockingReason[] = [...found];
  const block = (rule: string, pointer: string, reason: string) => blockers.push({ rule, pointer, reason });
  const p = asRecord(wrapper.proposal) ?? {};
  const items = asArray(wrapper.line_items);
  if (items.length !== 1) block("S4", "/line_items", `Exactly one line item is executable; got ${items.length}.`);
  const li = asRecord(items[0]) ?? {};
  const endpoint = sellerEndpoint(p, ctx);
  if (!endpoint) block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).");
  if (!input.source_proposal_id) block("1", "source_proposal_id", "The seller's proposal id is required (from the bridge id map).");
  capabilityChecks("refine_proposals", ctx, block);
  const post: PostCondition[] = [];
  let refinement: Record<string, unknown> = { proposal_id: input.source_proposal_id, action: input.action };

  if (input.action === "finalize") {
    if (ctx.seller_capabilities?.finalize_preserves_terms !== true) {
      block("capability.finalize", "seller_capabilities/finalize_preserves_terms", "The connector has not shown that finalize copies commercial_terms unchanged; finalize is refused before dispatch (N-02, D-03).");
    }
    post.push({ id: "finalize.terms_unchanged", pointer: "/terms_digest", expected: "equal to the source draft's terms_digest", why: "Finalize never reprices (D-03); a different digest is a connector fault." });
    post.push({ id: "finalize.inventory_hold", pointer: "/proposal_status", expected: "committed", why: "In 3.2 a committed successor is an inventory hold until expires_at (N-04)." });
  } else {
    const c = asRecord(li.commitment) ?? {};
    const dims = ctx.seller_capabilities?.supported_dimensions ?? [];
    const amount = money(c.amount);
    const constraints: Record<string, unknown> = {};
    if (c.basis !== "spend") block("48.a", "/line_items/0/commitment/basis", "Only spend basis is executable.");
    if (!amount || !isPositive(amount)) block("48.b", "/line_items/0/commitment/amount", "Amount must be a positive number.");
    if (typeof c.currency !== "string" || !/^[A-Z]{3}$/.test(c.currency)) block("44", "/line_items/0/commitment/currency", "ISO-4217 alpha code required.");
    const fs = c.flight_start, fe = c.flight_end;
    for (const [k, v, rule] of [["flight_start", fs, "48.d"], ["flight_end", fe, "48.e"]] as const) {
      if (!isInstant(v)) block(rule, `/line_items/0/commitment/${k}`, `\`${String(v)}\` is not an RFC 3339 instant with offset; no time zone is guessed (D-10).`);
    }
    if (isInstant(fs) && isInstant(fe) && ms(fe) <= ms(fs)) block("48.e", "/line_items/0/commitment/flight_end", "Flight ends before it starts.");
    if (amount && isPositive(amount) && typeof c.currency === "string") {
      if (!dims.includes("total_budget")) block("capability.total_budget", "seller_capabilities/supported_dimensions", "The seller does not declare the total_budget dimension; the budget is not dropped or moved into ask.");
      else {
        let wire: number | undefined;
        try { wire = wireNumber(amount as Dec); } catch { block("48.b", "/line_items/0/commitment/amount", "Amount does not survive JCS number serialization exactly (D-05)."); }
        if (wire !== undefined) {
          constraints.total_budget = { min: wire, max: wire, currency: c.currency };
          post.push({ id: "revise.total_budget", pointer: "/commercial_terms/total_budget", expected: { amount: wire, currency: c.currency }, why: "The successor's total budget must equal the commitment." });
        }
      }
    }
    if (isInstant(fs) && isInstant(fe)) {
      if (!dims.includes("flight")) block("capability.flight", "seller_capabilities/supported_dimensions", "The seller does not declare the flight dimension; the flight is not dropped.");
      else {
        constraints.flight = { start_no_later_than: fs, end_no_earlier_than: fe };
        post.push({ id: "revise.flight_exact", pointer: "/commercial_terms/purchases/0", expected: { start_time: fs, end_time: fe }, why: "3.2.12 flight constraints are bounds; the client's flight is exact, so the successor's purchase must match it exactly." });
      }
    }
    if (!Object.keys(constraints).length) block("48", "/line_items/0/commitment", "No commitment term can be expressed as a typed constraint.");
    refinement = { ...refinement, constraints };
    post.push({ id: "revise.single_fixed_cpm", pointer: "/commercial_terms/purchases", expected: "exactly one purchase with fixed-price CPM", why: "The v0.1 executable subset (D-13)." });
  }
  const ok = dedupe(blockers).length === 0;
  const request = ok ? { ...WIRE, idempotency_key: downstreamKey(cmd), refinements: [refinement] } : null;
  const calls: AuthoritativeCall[] = [{ call: "refine_proposals", target: endpoint ?? "seller endpoint", why: input.action === "finalize" ? "The seller commits terms and places the inventory hold." : "The seller authors the revised draft." }];
  const preserved: Guarantee[] = [
    { id: "refine.single", description: "One refinement per call; the full 1-25 batch surface is not claimed (D-13).", pointers: [] },
    { id: "idempotency.derived", description: "A downstream key derived per provider; the client's key is not forwarded (D-14).", pointers: [] },
  ];
  const missing: Guarantee[] = input.action === "revise"
    ? [{ id: "flight.exact_on_wire", description: "AdCP 3.2.12 can only bound the flight; exactness is checked on the successor (post-condition).", pointers: ["/line_items/0/commitment/flight_start", "/line_items/0/commitment/flight_end"] }]
    : [];
  return { request, post_conditions: ok ? post : [], report: report("refine_proposals", blockers, request, ctx, calls, preserved, missing, profile) };
}

/**
 * accept_proposal (N-08): the committed snapshot's id and its stored terms_digest, never a digest recomputed from a
 * projection; the account comes from verified context. The bridge never follows this with create_media_buy (U-20).
 */
export function buildAcceptProposal(snapshot: Record<string, unknown>, ctx: BridgeContext, cmd: BridgeCommand, sellerId: string): RequestBuild {
  const blockers: BlockingReason[] = [];
  const block = (rule: string, pointer: string, reason: string) => blockers.push({ rule, pointer, reason });
  const endpoint = ctx.identity_map?.[sellerId]?.adcp_endpoint;
  if (!endpoint) block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).");
  capabilityChecks("accept_proposal", ctx, block);
  if (snapshot.proposal_status !== "committed") block("D-07", "/proposal_status", "Only a committed proposal can be accepted; finalize it first.");
  if (isInstant(snapshot.expires_at) && ms(snapshot.expires_at) <= ms(ctx.evaluated_at)) block("D-07", "/expires_at", "The hold has lapsed; request and finalize a fresh proposal.");
  if (typeof snapshot.terms_digest !== "string") block("N-01", "/terms_digest", "The stored snapshot has no terms_digest.");
  if (!asRecord(ctx.buyer?.account)) block("D-06", "identity_context/account", "accept_proposal needs the verified account.");
  const ok = dedupe(blockers).length === 0;
  const request = ok ? { ...WIRE, idempotency_key: downstreamKey(cmd), account: ctx.buyer.account, proposal_id: snapshot.proposal_id, proposal_terms_digest: snapshot.terms_digest } : null;
  const calls: AuthoritativeCall[] = [{ call: "accept_proposal", target: endpoint ?? "seller endpoint", why: "The seller executes the media buy; acceptance is reported only from its response." }];
  const preserved: Guarantee[] = [{ id: "terms.digest", description: "The stored committed digest is sent unchanged.", pointers: ["/terms_digest"] }];
  const post: PostCondition[] = [{ id: "accept.same_terms", pointer: "/accepted_proposal/terms_digest", expected: snapshot.terms_digest, why: "The accepted snapshot must carry the committed terms unchanged." }];
  return { request, post_conditions: ok ? post : [], report: report("accept_proposal", blockers, request, ctx, calls, preserved, []) };
}

export const DECLINE_REASONS = ["price", "inventory_fit", "audience_fit", "creative_unsupported", "measurement_unsupported", "policy", "timing", "budget_changed", "selected_alternative", "other"] as const;

/** decline_proposals (N-09): one proposal, a 3.2.12 decline reason, and `detail` when the reason is `other`. */
export function buildDeclineProposals(proposalId: string, reason: string, detail: string | undefined, ctx: BridgeContext, cmd: BridgeCommand, sellerId: string): RequestBuild {
  const blockers: BlockingReason[] = [];
  const block = (rule: string, pointer: string, why: string) => blockers.push({ rule, pointer, reason: why });
  const endpoint = ctx.identity_map?.[sellerId]?.adcp_endpoint;
  if (!endpoint) block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).");
  capabilityChecks("decline_proposals", ctx, block);
  if (!(DECLINE_REASONS as readonly string[]).includes(reason)) block("D-04", "/reason", `reason must be one of ${DECLINE_REASONS.join(", ")}.`);
  if (reason === "other" && !detail) block("D-04", "/detail", "detail is required when reason is other.");
  const ok = dedupe(blockers).length === 0;
  const decline: Record<string, unknown> = { proposal_id: proposalId, reason, ...(detail ? { detail } : {}) };
  const request = ok ? { ...WIRE, idempotency_key: downstreamKey(cmd), declines: [decline] } : null;
  const calls: AuthoritativeCall[] = [{ call: "decline_proposals", target: endpoint ?? "seller endpoint", why: "Terminal; the seller fences later refine and accept calls." }];
  return { request, post_conditions: [], report: report("decline_proposals", blockers, request, ctx, calls, [], []) };
}

/** Check a seller's successor against the post-conditions from buildRefineProposals. Returns the failed condition ids. */
/** R3-01: the purchase terms an artifact's projection binds: product, pricing option, CPM, currency and formats. */
export function intentTerms(proposal: Record<string, unknown>): Record<string, unknown> {
  const p = asRecord(asArray(asRecord(proposal.commercial_terms)?.purchases)[0]) ?? {};
  const pricing = asRecord(p.pricing) ?? {};
  return { product_id: p.product_id, pricing_option_id: p.pricing_option_id, fixed_price: pricing.fixed_price, currency: pricing.currency, format_option_refs: p.format_option_refs ?? [] };
}

/** R8-02: the authenticated advertiser binds every snapshot; a digest only proves the terms hash, not whose they are. */
export function brandCondition(brand: unknown): PostCondition {
  return { id: "intent.brand", pointer: "/commercial_terms/brand", expected: brandKey(brand), why: "The authenticated principal's brand binds every snapshot the seller returns." };
}

/** C-01: the whole BrandKey is the advertiser identity, in a fixed key order. An absent brand_id or countries is meaningful;
 * countries are a set. */
function brandKey(brand: unknown): Record<string, unknown> {
  const b = asRecord(brand) ?? {};
  const out: Record<string, unknown> = { domain: b.domain };
  if ("brand_id" in b) out.brand_id = b.brand_id;
  if ("countries" in b) out.countries = Array.isArray(b.countries) ? [...b.countries].sort() : b.countries;
  return out;
}

export function checkSuccessor(successor: Record<string, unknown>, conditions: PostCondition[], sourceDigest?: string): string[] {
  // The snapshot is the proposal itself, or the accepted proposal inside an accept_proposal response.
  const snapshot = asRecord(successor.accepted_proposal) ?? successor;
  const terms = asRecord(snapshot.commercial_terms) ?? {};
  const purchases = asArray(terms.purchases).map((x) => asRecord(x) ?? {});

  const failed: string[] = [];
  // R2-01: a stated digest is only a claim. Every snapshot that carries terms must hash to the digest it states.
  const honest = (p: Record<string, unknown>) => "commercial_terms" in p && termsDigest(p.commercial_terms) === p.terms_digest;
  if (conditions.length && "commercial_terms" in snapshot && !honest(snapshot)) failed.push("terms_digest.integrity");
  for (const c of conditions) {
    const exp = c.expected as Record<string, unknown>;
    switch (c.id) {
      case "intent.brand": {
        if (JSON.stringify(brandKey(terms.brand)) !== JSON.stringify(brandKey(exp))) failed.push(c.id);
        break;
      }
      case "revise.total_budget": {
        const tb = asRecord(terms.total_budget) ?? {};
        if (tb.amount !== exp.amount || tb.currency !== exp.currency) failed.push(c.id);
        break;
      }
      case "revise.flight_exact":
        if (purchases.length !== 1 || purchases[0]?.start_time !== exp.start_time || purchases[0]?.end_time !== exp.end_time) failed.push(c.id);
        break;
      case "revise.single_fixed_cpm": {
        const pr = asRecord(purchases[0]?.pricing) ?? {};
        if (purchases.length !== 1 || pr.pricing_model !== "cpm" || typeof pr.fixed_price !== "number") failed.push(c.id);
        break;
      }
      case "finalize.terms_unchanged":
        if (!sourceDigest || successor.terms_digest !== sourceDigest || !honest(successor)) failed.push(c.id);
        break;
      case "accept.same_terms": {
        const acc = asRecord(successor.accepted_proposal) ?? {};
        if (acc.terms_digest !== c.expected || !honest(acc)) failed.push(c.id);
        break;
      }
      case "intent.terms": {
        // D-52: with formats_by_product, a purchase that names no format refs is covered by the connector's verified
        // product. A purchase that does name refs must match the client's formats exactly, as without the opt-in.
        const exp = { ...(c.expected as Record<string, unknown>) };
        const got = intentTerms(snapshot);
        const byProduct = exp.formats_by_product === true && !("format_option_refs" in (purchases[0] ?? {}));
        delete exp.formats_by_product;
        if (byProduct) { delete exp.format_option_refs; delete got.format_option_refs; }
        if (jcs(got) !== jcs(exp)) failed.push(c.id);
        break;
      }
      case "iab.same_product":
        if (purchases.length !== 1 || purchases[0]?.product_id !== c.expected) failed.push(c.id);
        break;
      case "iab.cpm_unchanged":
        if ((asRecord(purchases[0]?.pricing) ?? {}).fixed_price !== c.expected) failed.push(c.id);
        break;
      case "iab.impressions_exact":
        // R2-05: the guaranteed volume is the seller's contracted purchases[0].impressions, not budget / CPM arithmetic.
        if (purchases.length !== 1 || purchases[0]?.impressions !== c.expected) failed.push(c.id);
        break;
      case "finalize.inventory_hold":
        if (successor.proposal_status !== "committed" || "hold_policy" in successor) failed.push(c.id);
        break;
      default:
        failed.push(c.id);
    }
  }
  return failed;
}
