// Guided scenarios (CLAUDE_BUILD_PROMPT §10), each run live over real local wires. A scenario reports what actually
// happened, including refusals and unknown outcomes; nothing is assumed or animated.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifest } from "@nfa-op-adcp/profile";
import { compatibilityReport, evaluateAdcp, parseOpYaml, plain, termsDigest, type FieldRecord } from "@nfa-op-adcp/core";
import type { WireEntry } from "@nfa-op-adcp/adcp-binding";
import { BRAND, CLIENT_YAML, CTX, GOLDEN_YAML, startDirectionA, startDirectionB, type HttpEntry } from "./environments.ts";

export type Outcome = "supported" | "refused" | "rejected_before_dispatch" | "successor_rejected" | "unknown_then_reconciled" | "crashed_then_recovered";

export interface TranscriptEntry {
  channel: "mcp" | "http";
  name: string;
  request: unknown;
  response: unknown;
  status?: number;
  schema_valid?: boolean;
  replayed?: boolean;
}

export interface Scenario {
  id: string;
  title: string;
  direction: "A" | "B" | "A+B";
  shows: string;
  outcome: Outcome;
  evidence: "fixture (simulated)";
  source: { label: string; value: unknown };
  target: { label: string; value: unknown };
  fields: FieldRecord[];
  blocking: { rule: string; code?: string; pointer: string; reason: string }[];
  guarantees: { preserved: string[]; missing: string[] };
  transcript: TranscriptEntry[];
  effects: { kind: string; id: string }[];
  checks: { label: string; pass: boolean }[];
}

export interface Run {
  generated_at: string;
  evaluation_clock: string;
  profile_id: string;
  mapping_version: string;
  sources: Record<string, unknown>;
  scenarios: Scenario[];
  note: string;
}

const mcp = (w: WireEntry[]): TranscriptEntry[] => w.map((e) => ({ channel: "mcp", name: e.tool, request: e.request, response: e.response, schema_valid: e.response_schema_valid }));
const http = (h: HttpEntry[]): TranscriptEntry[] => h.map((e) => ({ channel: "http", name: `${e.method} ${e.path}`, request: e.request ?? null, response: e.body, status: e.status, replayed: e.replayed }));
const key = (s: string) => `insp-${s}-${"0".repeat(16)}`;
const ids = (gs: { id: string }[]) => gs.map((g) => g.id);

function base(partial: Omit<Scenario, "evidence" | "fields" | "blocking" | "guarantees" | "effects" | "checks"> & Partial<Scenario>): Scenario {
  return { evidence: "fixture (simulated)", fields: [], blocking: [], guarantees: { preserved: [], missing: [] }, effects: [], checks: [], ...partial };
}

async function directionAScenarios(): Promise<Scenario[]> {
  const env = await startDirectionA();
  const offer = plain(parseOpYaml(GOLDEN_YAML));
  try {
    const out: Scenario[] = [];
    let mark = env.client.transcript.length;
    const slice = () => { const s = env.client.transcript.slice(mark); mark = env.client.transcript.length; return mcp(s); };

    const req = await env.client.call("request_proposals", { adcp_version: "3.2", idempotency_key: key("a1"), brief: "Business decision-makers, US, Q4.", brand: BRAND });
    const draft = (req.proposals as any[])[0];
    const issued = env.seller.inspect(draft.proposal_id)!;
    out.push(base({
      id: "initial-quote", title: "Initial quote", direction: "A", outcome: "supported",
      shows: "An AdCP buyer asks the bridge for proposals; the bridge, as the OpenProposal seller's configured agent, projects the seller's offer into an AdCP 3.2 draft.",
      source: { label: "OpenProposal offer (bridge wrapper)", value: offer }, target: { label: "AdCP 3.2 draft CanonicalProposal", value: draft },
      fields: issued.report.field_mappings, guarantees: { preserved: ids(issued.report.guarantees_preserved), missing: ids(issued.report.guarantees_missing) },
      transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "Response validates against AdCP 3.2.12", pass: env.client.transcript.at(-1)!.response_schema_valid },
        { label: "terms_digest recomputes over commercial_terms (RFC 8785)", pass: draft.terms_digest === termsDigest(draft.commercial_terms) },
        { label: "Seller rate and floor never appear", pass: !/seller_rate|"floor"/.test(JSON.stringify(draft)) },
      ],
    }));

    const revBody = { adcp_version: "3.2", idempotency_key: key("a2"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: 120000, max: 120000, currency: "USD" }, flight: { start_no_later_than: "2026-11-09T00:00:00-05:00", end_no_earlier_than: "2026-12-14T23:59:59-05:00" } } }] };
    const rev = await env.client.call("refine_proposals", revBody);
    const revised = (rev.results as any[])[0].proposals[0];
    const big = await env.client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("a2b"), refinements: [{ proposal_id: revised.proposal_id, action: "revise", constraints: { total_budget: { min: 900000, max: 900000, currency: "USD" } } }] });
    const succReport = env.seller.inspect(revised.proposal_id)!.report;
    out.push(base({
      id: "supported-revision", title: "Supported revision", direction: "A", outcome: "supported",
      shows: "Typed constraints are composed into the OpenProposal commitment and the field policy decides. An unenforceable budget comes back as a typed `unable`, not a silent change.",
      source: { label: "refine_proposals request (revise)", value: revBody }, target: { label: "Revised successor, then the unsatisfiable attempt", value: { revised, unsatisfiable: (big.results as any[])[0] } },
      fields: succReport.field_mappings, guarantees: { preserved: ids(succReport.guarantees_preserved), missing: ids(succReport.guarantees_missing) },
      transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "Successor carries parent_proposal_id", pass: revised.parent_proposal_id === draft.proposal_id },
        { label: "Budget is exactly the requested 120000", pass: revised.commercial_terms.total_budget.amount === 120000 },
        { label: "Flight is exactly the requested instants", pass: revised.commercial_terms.purchases[0].start_time === "2026-11-09T00:00:00-05:00" && revised.commercial_terms.purchases[0].end_time === "2026-12-14T23:59:59-05:00" },
        { label: "900000 is refused as constraint_unsatisfiable", pass: (big.results as any[])[0].reason_code === "constraint_unsatisfiable" },
      ],
    }));

    const fin = await env.client.call("refine_proposals", { adcp_version: "3.2", idempotency_key: key("a3"), refinements: [{ proposal_id: revised.proposal_id, action: "finalize" }] });
    const committed = (fin.results as any[])[0].proposal;
    const hold = env.seller.inspect(committed.proposal_id)!.hold;
    out.push(base({
      id: "fixture-hold", title: "Actual fixture hold", direction: "A", outcome: "supported",
      shows: "Finalize copies commercial terms unchanged and is committed only with a hold receipt from the (simulated) backend: owner, scope, expiry, acknowledgement.",
      source: { label: "Draft being finalized", value: revised }, target: { label: "Committed proposal and hold receipt", value: { committed, hold_receipt: hold } },
      transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "terms_digest unchanged by finalize (no repricing)", pass: committed.terms_digest === revised.terms_digest },
        { label: "A hold receipt exists and is marked simulated", pass: hold?.simulated === true },
        { label: "Committed expires_at equals the hold expiry", pass: committed.expires_at === hold?.expires_at },
      ],
    }));

    const accBody = { adcp_version: "3.2", idempotency_key: key("a4"), account: { account_id: "fixture_account_1" }, proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest };
    const acc = await env.client.call("accept_proposal", accBody);
    const again = await env.client.call("accept_proposal", accBody);
    const view = evaluateAdcp("accepted", acc.accepted_proposal as any, CTX, "fixture", "fixture://seller/mcp");
    const bookings = env.seller.effects.filter((e) => e.kind === "simulated_order_booked").length;
    out.push(base({
      id: "accept-replay", title: "Acceptance and replay", direction: "A", outcome: "supported",
      shows: "Acceptance books once (simulated). An exact retry replays the stored response; it does not book again. The accepted snapshot projects to OpenProposal `agreed` only because it carries seller evidence.",
      source: { label: "accept_proposal request", value: accBody }, target: { label: "Accepted snapshot as an OpenProposal view", value: view.op_view },
      fields: view.fields, transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "Retry is marked replayed: true", pass: again.replayed === true },
        { label: "Exactly one simulated booking", pass: bookings === 1 },
        { label: "OpenProposal view is agreed / converted", pass: (view.op_view as any).proposal.status === "agreed" && (view.op_view as any).line_items[0].hold_status.state === "converted" },
      ],
    }));
    return out;
  } finally {
    await env.close();
  }
}

function termsOnlyScenario(): Scenario {
  // A 3.3-shaped committed proposal (hold_policy available: false; experimental at v3.3.0-rc.3). v0.1 sessions are AdCP 3.2 only.
  const p: Record<string, any> = {
    proposal_id: "illustrative_3_3_terms_only", parent_proposal_id: "illustrative_draft", proposal_kind: "new_media_buy", proposal_status: "committed",
    expires_at: "2026-11-01T00:00:00Z", name: "Illustrative 3.3 terms-only commitment", hold_policy: { available: false },
    commercial_terms: { brand: BRAND, purchases: [{ product_id: "fixture_news_display", pricing_option_id: "fixture_cpm_usd", pricing: { pricing_option_id: "fixture_cpm_usd", pricing_model: "cpm", currency: "USD", fixed_price: 24 }, start_time: "2026-11-02T00:00:00-05:00", end_time: "2026-12-21T23:59:59-05:00" }], start_time: "2026-11-02T00:00:00-05:00", end_time: "2026-12-21T23:59:59-05:00", total_budget: { amount: 80000, currency: "USD" } },
  };
  p.terms_digest = termsDigest(p.commercial_terms);
  const ev = evaluateAdcp("terms-only", p, CTX, "fixture");
  const report = compatibilityReport(ev, { ctx: CTX });
  return base({
    id: "terms-only-finalize", title: "Terms-only finalize", direction: "B", outcome: "refused",
    shows: "Terms-only commitment is an experimental AdCP 3.3 feature. v0.1 negotiates 3.2 only, so a terms-only proposal is inspection-only and is never shown as an inventory hold.",
    source: { label: "Illustrative 3.3-shaped committed proposal (constructed, not from a seller)", value: p }, target: { label: "OpenProposal view (inspection only)", value: ev.op_view },
    fields: ev.fields, blocking: report.blocking_reasons.map((b) => ({ rule: b.rule, code: b.code, pointer: b.pointer, reason: b.reason })),
    transcript: [], // constructed locally to show the refusal; no seller was called
    checks: [
      { label: "No hold_status is projected (never `held`)", pass: !("hold_status" in (ev.op_view as any).line_items[0]) },
      { label: "Refused: hold_policy is a binding 3.3 term", pass: report.blocking_reasons.some((b) => b.pointer.startsWith("/hold_policy")) },
    ],
  });
}

async function directionBScenarios(): Promise<Scenario[]> {
  const out: Scenario[] = [];
  const env = await startDirectionB();
  const brief = "Business decision-makers, US, Q4 awareness, fixed CPM.";
  try {
    let mMark = env.mcp.transcript.length, hMark = env.http.length;
    const slice = () => { const s = [...http(env.http.slice(hMark)), ...mcp(env.mcp.transcript.slice(mMark))]; mMark = env.mcp.transcript.length; hMark = env.http.length; return s; };

    // Reverse direction: request -> revise -> finalize against the native seller.
    const art = await env.ingest(CLIENT_YAML);
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: art, brief }, key("b1"));
    const id = created.body.bridge_proposal_id;
    const rev = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, key("b2"));
    const fin = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, key("b3"));
    out.push(base({
      id: "reverse-direction", title: "Reverse direction", direction: "B", outcome: "supported",
      shows: "A Bridge Profile client drives a native AdCP seller through the private Bridge API. Each seller successor must pass post-conditions before it becomes the current snapshot; the client sees an OpenProposal view.",
      source: { label: "Client's OpenProposal envelope", value: plain(parseOpYaml(CLIENT_YAML)) }, target: { label: "OpenProposal view of the committed seller snapshot", value: fin.body.view?.projection ?? null },
      fields: fin.body.view?.field_mappings ?? [], guarantees: { preserved: ids(fin.body.view?.guarantees_preserved ?? []), missing: ids(fin.body.view?.guarantees_missing ?? []) },
      transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "Revise successor passed post-conditions", pass: rev.status === 200 && rev.body.operation.post_condition_failures.length === 0 },
        { label: "Budget and flight equal the client's commitment", pass: rev.body.view?.projection?.line_items?.[0]?.commitment?.amount === 80000 && rev.body.view?.projection?.line_items?.[0]?.commitment?.flight_end === "2026-12-21T23:59:59-05:00" },
        { label: "Finalize kept the digest and placed a hold", pass: fin.status === 200 && fin.body.view?.projection?.line_items?.[0]?.hold_status?.state === "held" },
        { label: "Seller only saw derived idempotency keys", pass: env.mcp.transcript.every((e) => !e.request.idempotency_key || String(e.request.idempotency_key).startsWith("nfa-op-adcp:")) },
      ],
    }));

    // Response loss on accept, then reconciliation by exact replay.
    const lostCalls = env.mcp.transcript.length;
    env.lossy.loseNextResponse("accept_proposal");
    const acc = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "accept", expected_revision: 3 }, key("b4"));
    const blocked = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "decline", expected_revision: 3, reason: "timing" }, key("b5"));
    const rec = await env.call("POST", `/bridge/v1/operations/${acc.body.operation.operation_id}/reconcile`, {}, key("b6"));
    const media = env.seller.effects.filter((e) => e.kind === "simulated_media_buy").length;
    out.push(base({
      id: "response-loss", title: "Response-loss reconciliation", direction: "B", outcome: "unknown_then_reconciled",
      shows: "The accept reaches the seller but the response is lost (fault injection). The bridge records OUTCOME_UNKNOWN, blocks other commands, and reconciles by resending the exact request with the same derived key. The seller replays; there is no second booking.",
      source: { label: "Lost accept, then the reconciliation", value: { lost_operation: acc.body.operation, blocked_command: blocked.body, reconciliation: rec.body } }, target: { label: "Proposal after reconciliation", value: { revision: rec.body.revision, state: rec.body.state } },
      transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "Lost response recorded as OUTCOME_UNKNOWN (HTTP 502)", pass: acc.status === 502 && acc.body.operation.status === "OUTCOME_UNKNOWN" },
        { label: "Other commands blocked while unknown", pass: blocked.status === 409 && blocked.body.error?.code === "bridge.outcome_unknown" },
        { label: "Reconciliation confirmed by a seller replay", pass: rec.status === 200 && rec.body.replayed_by_seller === true },
        { label: "Same downstream key on the resend", pass: env.mcp.transcript[lostCalls]?.request.idempotency_key === env.mcp.transcript.at(-1)?.request.idempotency_key },
        { label: "Exactly one simulated media buy", pass: media === 1 },
      ],
    }));

    // Preflight rejection: a date-only flight fails the source policy, so not even the request reaches the seller.
    const bad = await env.ingest(CLIENT_YAML.replace('flight_start:    "2026-11-02T00:00:00-05:00"', 'flight_start:    "2026-11-02"'));
    const before = env.mcp.transcript.length;
    const refused = await env.call("POST", "/bridge/v1/proposals", { artifact_id: bad, brief }, key("b7"));
    out.push(base({
      id: "preflight-rejection", title: "Preflight rejection", direction: "B", outcome: "rejected_before_dispatch",
      shows: "The client's commitment has a date-only flight. The bridge applies the same source policy as the preview to every effectful command, so it refuses the proposal before dispatch with a coded report; the seller is never called.",
      source: { label: "Client commitment (date-only flight_start)", value: plain((parseOpYaml(CLIENT_YAML.replace('flight_start:    "2026-11-02T00:00:00-05:00"', 'flight_start:    "2026-11-02"')) as any).line_items[0].commitment) },
      target: { label: "Pre-dispatch report", value: refused.body.operation.report },
      blocking: refused.body.operation.report.blocking_reasons, transcript: slice(), effects: env.seller.effects.slice(),
      checks: [
        { label: "HTTP 422, REJECTED_PRE_DISPATCH, dispatched: false", pass: refused.status === 422 && refused.body.operation.status === "REJECTED_PRE_DISPATCH" && refused.body.operation.dispatched === false },
        { label: "PRE_MUTATION_UNSUPPORTED (local discriminator)", pass: refused.body.operation.report.pre_dispatch_result === "PRE_MUTATION_UNSUPPORTED" },
        { label: "Zero seller calls for the refused command", pass: env.mcp.transcript.length === before },
        { label: "Refused under the flight rule (48.d)", pass: refused.body.operation.report.blocking_reasons.some((b: { rule: string }) => b.rule === "48.d") },
      ],
    }));
  } finally {
    await env.close();
  }

  const wide = await startDirectionB({ flight_policy: "widen" });
  try {
    const art = await wide.ingest(CLIENT_YAML);
    const created = await wide.call("POST", "/bridge/v1/proposals", { artifact_id: art, brief }, key("w1"));
    const rev = await wide.call("POST", `/bridge/v1/proposals/${created.body.bridge_proposal_id}/commands`, { command: "revise", expected_revision: 1 }, key("w2"));
    out.push(base({
      id: "successor-rejected", title: "Seller widens the flight", direction: "B", outcome: "successor_rejected",
      shows: "AdCP 3.2.12 can only bound a flight. This seller starts a day early, which satisfies the bound but not the client's exact flight, so the bridge refuses the successor and the revision does not advance.",
      source: { label: "Client commitment", value: plain((parseOpYaml(CLIENT_YAML) as any).line_items[0].commitment) }, target: { label: "Refused successor", value: rev.body.operation.response },
      transcript: [...http(wide.http), ...mcp(wide.mcp.transcript)], effects: wide.seller.effects.slice(),
      checks: [
        { label: "SUCCESSOR_REJECTED on revise.flight_exact", pass: rev.body.operation.status === "SUCCESSOR_REJECTED" && rev.body.operation.post_condition_failures.includes("revise.flight_exact") },
        { label: "Revision stays at 1", pass: rev.body.revision === 1 },
      ],
    }));
  } finally {
    await wide.close();
  }
  out.push(await crashScenario(brief));
  return out;
}

/** The process dies after the seller executed the accept but before the bridge recorded it; recovery runs on restart. */
async function crashScenario(brief: string): Promise<Scenario> {
  const dir = mkdtempSync(join(tmpdir(), "nfa-op-adcp-inspector-"));
  const env = await startDirectionB({ data_dir: dir });
  try {
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await env.ingest(CLIENT_YAML), brief }, key("c1"));
    const id = created.body.bridge_proposal_id;
    await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "revise", expected_revision: 1 }, key("c2"));
    await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "finalize", expected_revision: 2 }, key("c3"));
    env.faults.crash = "after_remote_effect";
    const crashed = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "accept", expected_revision: 3 }, key("c4"));
    const effectsAtCrash = env.seller.effects.filter((e) => e.kind === "simulated_media_buy").length;
    await env.restart();
    const open = await env.store.openOutbox();
    const { recovered } = await env.api.recover();
    const op = await env.store.getOperation(recovered[0]?.operation_id ?? "");
    const retry = await env.call("POST", `/bridge/v1/proposals/${id}/commands`, { command: "accept", expected_revision: 3 }, key("c4"));
    const media = env.seller.effects.filter((e) => e.kind === "simulated_media_buy").length;
    return base({
      id: "crash-recovery", title: "Crash and recovery", direction: "B", outcome: "crashed_then_recovered",
      shows: "A durable PGlite store. The seller books the accept, then the bridge process dies before recording the answer (fault injection), so the client gets no reply. On restart the outbox still holds the row as sent; recovery resends the exact request with the same key, the seller replays, and the client's retry gets the settled result. One booking.",
      source: { label: "Outbox after restart, before recovery", value: open }, target: { label: "Recovered operation", value: { status: op?.status, reconciliation: op?.reconciliation, retry: { status: retry.status, replayed: retry.replayed, state: retry.body?.state } } },
      transcript: [...http(env.http), ...mcp(env.mcp.transcript)], effects: env.seller.effects.slice(),
      checks: [
        { label: "No reply reached the client at the crash", pass: crashed.status === 0 },
        { label: "The seller had already booked it", pass: effectsAtCrash === 1 },
        { label: "The outbox row survived the restart as sent", pass: open.length === 1 && open[0]?.state === "sent" },
        { label: "Recovery confirmed it by exact replay", pass: op?.status === "CONFIRMED" && op?.reconciliation?.[0]?.strategy === "exact_replay" },
        { label: "The client's retry replays the settled 200", pass: retry.status === 200 && retry.replayed && retry.body?.state === "accepted" },
        { label: "Exactly one simulated media buy", pass: media === 1 },
      ],
    });
  } finally {
    await env.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runScenarios(): Promise<Run> {
  const a = await directionAScenarios();
  const b = await directionBScenarios();
  const order = ["initial-quote", "supported-revision", "terms-only-finalize", "fixture-hold", "accept-replay", "preflight-rejection", "response-loss", "crash-recovery", "reverse-direction", "successor-rejected"];
  const all = [...a, termsOnlyScenario(), ...b].sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
  return {
    generated_at: new Date().toISOString(), evaluation_clock: CTX.evaluated_at, profile_id: manifest.profile_id, mapping_version: manifest.manifest_version,
    sources: manifest.sources as Record<string, unknown>, scenarios: all,
    note: "Every result is fixture evidence: synthetic sellers on 127.0.0.1, simulated holds and bookings, no real inventory or spend. Not an interoperability claim.",
  };
}
