// Phase 5 preparation: qualify a native AdCP 3.2 seller endpoint for the bridge's Direction B connector. Read-only
// mode calls only tools/list and get_adcp_capabilities. Sandbox mode runs the proposal lifecycle and must only ever be
// pointed at a partner's sandbox, with the partner's agreement; accept (a media buy) needs its own explicit opt-in.
// Every check names the rule it rests on. The caller labels the evidence; this module never claims more than it saw.
import type { AdcpBody } from "@nfa-op-adcp/adcp-binding";
import { acceptanceBindingIssues, brandCondition, checkSuccessor, classifyTaskTerminal, jcs, termsDigest } from "@nfa-op-adcp/core";

export interface QualifyClient {
  tools(): Promise<string[]>;
  call(tool: string, args: AdcpBody): Promise<AdcpBody>;
  readonly transcript: { tool: string; request: AdcpBody; response: AdcpBody; response_schema_valid: boolean }[];
}

export interface QualifyOptions {
  mode: "read_only" | "sandbox";
  /** Sandbox only: also accept the committed proposal (creates a media buy in the partner's sandbox). */
  allow_accept?: boolean;
  brand: { domain: string; brand_id?: string; countries?: string[] };
  account?: { account_id: string };
  brief: string;
  /** Sandbox only: the commitment to negotiate to (fixed amount and exact flight). */
  commitment?: { amount: number; currency: string; start: string; end: string };
  /** Sandbox only: get_task_status polls before a submitted acceptance counts as unresolved (default 5). */
  max_task_polls?: number;
  /** Prefix for idempotency keys; unique per run. */
  run_id: string;
}

export interface QualifyCheck { id: string; pass: boolean; rule: string; detail: string }
export interface QualifyReport { mode: QualifyOptions["mode"]; checks: QualifyCheck[]; passed: boolean; calls: number; schema_valid_calls: number }

/** R8-12: the client configuration the CLI qualifies with: lenient, so an invalid response is recorded as evidence. */
export const QUALIFY_CLIENT_OPTIONS = { strict: false } as const;

const LIFECYCLE = ["request_proposals", "refine_proposals", "accept_proposal", "decline_proposals"];
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Which endpoints the CLI may call, and the evidence level a run against one earns. Remote means HTTPS only. */
export function endpointPolicy(raw: string): { ok: true; evidence: "fixture" | "partner_sandbox" } | { ok: false; reason: string } {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "not a URL" }; }
  if (u.username || u.password) return { ok: false, reason: "credentials in the URL; pass the token through NFA_QUALIFY_TOKEN" };
  if (u.search) return { ok: false, reason: "query strings are not allowed in the endpoint" };
  if (LOOPBACK.has(u.hostname)) return { ok: true, evidence: "fixture" };
  if (u.protocol !== "https:") return { ok: false, reason: "a remote endpoint must use https" };
  return { ok: true, evidence: "partner_sandbox" };
}

export async function qualifySeller(client: QualifyClient, opts: QualifyOptions): Promise<QualifyReport> {
  const checks: QualifyCheck[] = [];
  const check = (id: string, pass: boolean, rule: string, detail: string) => { checks.push({ id, pass, rule, detail }); return pass; };
  const key = (s: string) => `nfa-qualify-${opts.run_id}-${s}`.slice(0, 255);
  const wire = { adcp_version: "3.2", adcp_major_version: 3 };

  const tools = await client.tools();
  check("tools.capabilities", tools.includes("get_adcp_capabilities"), "get_adcp_capabilities.mdx", `tools/list: ${tools.join(", ")}`);
  // D-68: asked pinned to 3.2, the seller must answer 3.2. One that answers 3.3 does not downshift, and every
  // dispatching builder would refuse it (capability.version).
  const caps = (await client.call("get_adcp_capabilities", { adcp_version: wire.adcp_version })) as Record<string, any>;
  check("capabilities.schema", client.transcript.at(-1)?.response_schema_valid === true, "3.2.12 get-adcp-capabilities-response.json", "response validated against the pinned schema");
  check("capabilities.version", caps.adcp_version === wire.adcp_version, "D-68; N-11", `asked for ${wire.adcp_version}, served ${JSON.stringify(caps.adcp_version)}`);
  check("capabilities.major", Array.isArray(caps.adcp?.major_versions) && caps.adcp.major_versions.includes(3), "N-11", `major_versions ${JSON.stringify(caps.adcp?.major_versions)}`);
  const ttl = caps.adcp?.idempotency?.replay_ttl_seconds;
  check("capabilities.replay_ttl", typeof ttl === "number" && ttl >= 3600 && ttl <= 604800, "security.mdx rule 7; D-34", `replay_ttl_seconds ${JSON.stringify(ttl)}`);
  const lifecycle: string[] = caps.media_buy?.lifecycle_tools ?? [];
  const missing = LIFECYCLE.filter((t) => !lifecycle.includes(t) || !tools.includes(t));
  check("capabilities.lifecycle", missing.length === 0, "proposal-negotiation.mdx", missing.length ? `missing ${missing.join(", ")}` : "all four lifecycle tools listed and served");
  const dims: string[] = caps.media_buy?.proposal_refinement?.supported_dimensions ?? [];
  check("capabilities.dimensions", dims.includes("total_budget") && dims.includes("flight"), "D-24", `supported_dimensions ${JSON.stringify(dims)} (total_budget and flight carry the client's commitment)`);

  // R3-04: the lifecycle changes state on the seller's side; it runs only when every read-only check passed.
  if (opts.mode === "sandbox") {
    if (checks.every((c) => c.pass)) await lifecycleChecks(client, opts, check, key, wire).catch((e) => { if (e !== STOP) throw e; });
    else check("lifecycle.not_run", false, "R3-04: no lifecycle after a failed prerequisite", `skipped: ${checks.filter((c) => !c.pass).map((c) => c.id).join(", ")}`);
  }
  const valid = client.transcript.filter((e) => e.response_schema_valid).length;
  check("wire.schema_valid", valid === client.transcript.length, "3.2.12 response schemas", `${valid} of ${client.transcript.length} responses valid`);
  return { mode: opts.mode, checks, passed: checks.every((c) => c.pass), calls: client.transcript.length, schema_valid_calls: valid };
}

const STOP = Symbol("qualify.stop");
// Q-01: the seller caches the inner task payload, not the envelope (security.mdx rules 2 and 4). The envelope fields
// produced at response time (protocol-envelope.json: `replayed`, the protocol-generated `message`, `timestamp`) may
// differ on a replay; MCP carries them flat beside the payload. Everything else, including status, task_id, context and
// errors, must be the cached answer.
const RESPONSE_TIME = new Set(["replayed", "message", "timestamp"]);
const cachedPayload = (body: AdcpBody) => Object.fromEntries(Object.entries(body).filter(([k]) => !RESPONSE_TIME.has(k)));

async function lifecycleChecks(
  qc: QualifyClient, opts: QualifyOptions, check: (id: string, pass: boolean, rule: string, detail: string) => boolean,
  key: (s: string) => string, wire: Record<string, unknown>,
) {
  // R8-12: the lenient client returns invalid responses as data. Each one is kept in the transcript as evidence and
  // ends the run on the spot: no later call (above all, nothing that changes state) is made on top of it.
  const client = {
    async call(tool: string, args: AdcpBody): Promise<AdcpBody> {
      const body = await qc.call(tool, args);
      const entry = qc.transcript.at(-1);
      const fault = entry?.tool !== tool ? "no transcript entry for this call"
        : entry.response_schema_valid !== true ? "fails the pinned 3.2.12 response schema"
        : typeof body !== "object" || body === null || Array.isArray(body) ? "is not an object" : undefined;
      if (fault) {
        check("wire.lifecycle_response_valid", false, "R8-12: no further call after an invalid lifecycle response", `${tool} response ${fault}; run stopped, nothing further sent (state from this call, if any, is left for the partner)`);
        throw STOP;
      }
      return body;
    },
  };
  const v4 = await client.call("request_proposals", { ...wire, adcp_major_version: 4, idempotency_key: key("v4"), brief: opts.brief, brand: opts.brand });
  // R3-04: a seller that executed the major-4 request may have created a draft; stop before anything further.
  if (!check("version.unsupported_major", (v4.adcp_error as any)?.code === "VERSION_UNSUPPORTED", "N-11", `answer to a major-4 request: ${String((v4.adcp_error as any)?.code ?? v4.status)}`)) return;

  // C-04: schema validity is not consistency. Every snapshot keeps the run's brand, and each refinement answers for
  // the proposal it was sent (refine-proposals-response.json: parent_proposal_id equals source_proposal_id).
  const sameBrand = (p: any) => !!p && !checkSuccessor(p, [brandCondition(opts.brand)]).includes("intent.brand");
  const lineage = (r: any, p: any, from: string) => r?.source_proposal_id === from && p?.parent_proposal_id === from;
  const reqArgs = { ...wire, idempotency_key: key("req"), brief: opts.brief, brand: opts.brand };
  const req = await client.call("request_proposals", reqArgs);
  const draft = (req.proposals as any[] | undefined)?.[0];
  if (!check("lifecycle.request", !!draft?.proposal_id && !!draft?.terms_digest, "request_proposals.mdx", draft ? `draft ${draft.proposal_id}` : `no proposal: ${JSON.stringify(req).slice(0, 200)}`)) return;

  const replay = await client.call("request_proposals", reqArgs);
  const prerequisites = [
    check("idempotency.replay", replay.replayed === true && JSON.stringify((replay.proposals as any[])?.[0]?.proposal_id) === JSON.stringify(draft.proposal_id), "security.mdx rules 2 and 4", `replayed ${String(replay.replayed)}`),
    // C-04: a replay is the original answer, not a new one with the same id (Q-01: response-time envelope aside).
    check("idempotency.replay_payload", jcs(cachedPayload(replay)) === jcs(cachedPayload(req)), "security.mdx rules 2 and 4: a replay returns the cached inner payload", "replayed body compared canonically with the original, excluding the response-time envelope fields replayed, message and timestamp"),
  ];
  // Without a working replay, the conflict probe itself could execute; it runs only after replay is shown to work.
  if (!prerequisites.includes(false)) {
    const conflict = await client.call("request_proposals", { ...reqArgs, brief: `${opts.brief} (changed)` });
    prerequisites.push(check("idempotency.conflict", (conflict.adcp_error as any)?.code === "IDEMPOTENCY_CONFLICT", "security.mdx rule 5", `answer: ${String((conflict.adcp_error as any)?.code ?? conflict.status)}`));
  }
  prerequisites.push(check("digest.draft", termsDigest(draft.commercial_terms) === draft.terms_digest, "N-01: terms_digest is the JCS digest of commercial_terms", `stated ${String(draft.terms_digest)}`));
  prerequisites.push(check("brand.draft", sameBrand(draft), "R8-02 / C-01: the full BrandKey binds every snapshot", `brand ${JSON.stringify(draft.commercial_terms?.brand)}`));
  // R3-04: every safety prerequisite gates every later step that changes state (revise, finalize, accept).
  if (prerequisites.includes(false)) return;

  let source = draft;
  if (opts.commitment) {
    const c = opts.commitment;
    const rev = await client.call("refine_proposals", { ...wire, idempotency_key: key("rev"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: c.amount, max: c.amount, currency: c.currency }, flight: { start_no_later_than: c.start, end_no_earlier_than: c.end } } }] });
    const r = (rev.results as any[] | undefined)?.[0];
    const next = r?.proposals?.[0];
    const terms = next?.commercial_terms;
    const ok = [
      check("lifecycle.revise", r?.outcome === "revised" && !!next, "refine_proposals.mdx", `outcome ${String(r?.outcome)}`),
      check("revise.budget_exact", terms?.total_budget?.amount === c.amount && terms?.total_budget?.currency === c.currency, "D-24 post-condition revise.total_budget", `total_budget ${JSON.stringify(terms?.total_budget)}`),
      check("revise.flight_exact", terms?.purchases?.length === 1 && terms.purchases[0].start_time === c.start && terms.purchases[0].end_time === c.end, "D-24 post-condition revise.flight_exact (3.2 flight constraints are bounds)", `purchase flight ${JSON.stringify([terms?.purchases?.[0]?.start_time, terms?.purchases?.[0]?.end_time])}`),
      check("digest.revised", !!next && termsDigest(next.commercial_terms) === next.terms_digest, "N-01", `stated ${String(next?.terms_digest)}`),
      check("brand.revised", sameBrand(next), "R8-02 / C-01", `brand ${JSON.stringify(next?.commercial_terms?.brand)}`),
      check("lineage.revised", lineage(r, next, draft.proposal_id), "refine-proposals-response.json lineage", `source ${String(r?.source_proposal_id)}, parent ${String(next?.parent_proposal_id)}, sent ${String(draft.proposal_id)}`),
    ];
    // R2-08: a failed prerequisite ends the run before anything that places a hold or books.
    if (ok.includes(false)) return;
    source = next;
  }

  const fin = await client.call("refine_proposals", { ...wire, idempotency_key: key("fin"), refinements: [{ proposal_id: source.proposal_id, action: "finalize" }] });
  const f = (fin.results as any[] | undefined)?.[0];
  const committed = f?.proposal;
  const finOk = [
    check("lifecycle.finalize", f?.outcome === "finalized" && committed?.proposal_status === "committed", "refine_proposals.mdx; N-04 (finalize is an inventory hold)", `outcome ${String(f?.outcome)}, status ${String(committed?.proposal_status)}`),
    check("finalize.terms_unchanged", !!committed && committed.terms_digest === source.terms_digest && termsDigest(committed.commercial_terms) === committed.terms_digest, "D-03 post-condition finalize.terms_unchanged (digest recomputed)", `digest ${String(committed?.terms_digest)} vs source ${String(source.terms_digest)}`),
    check("finalize.hold_deadline", typeof committed?.expires_at === "string", "N-04: committed expires_at is the hold deadline", `expires_at ${String(committed?.expires_at)}`),
    check("brand.committed", sameBrand(committed), "R8-02 / C-01", `brand ${JSON.stringify(committed?.commercial_terms?.brand)}`),
    check("lineage.finalized", lineage(f, committed, source.proposal_id), "refine-proposals-response.json lineage", `source ${String(f?.source_proposal_id)}, parent ${String(committed?.parent_proposal_id)}, sent ${String(source.proposal_id)}`),
  ];
  if (!committed) return;
  if (finOk.includes(false)) {
    // A hold may exist on the seller's side; it is recorded, not accepted and not touched further.
    check("finalize.hold_evidence", false, "R2-08: no acceptance after a failed finalize", `seller may hold ${String(committed.proposal_id)}; left for the partner to release`);
    return;
  }

  if (opts.allow_accept) {
    let acc = await client.call("accept_proposal", { ...wire, idempotency_key: key("acc"), ...(opts.account ? { account: opts.account } : {}), proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest });
    // R2-08: `submitted` is pending, not accepted. Completion comes through get_task_status, bounded.
    if (acc.status === "submitted" && typeof acc.task_id === "string") {
      let task: AdcpBody = {};
      for (let i = 0; i < (opts.max_task_polls ?? 5) && classifyTaskTerminal(task).outcome === "pending"; i++) {
        // R8-01: include_result defaults to false in 3.2; without it a completed task may carry no result to check.
        task = await client.call("get_task_status", { task_id: acc.task_id, include_result: true, ...(opts.account ? { account: opts.account } : {}) });
        // C-04: an answer for another task is not evidence about this one.
        if (!check("task.correlated", task.task_id === acc.task_id && task.task_type === "accept_proposal", "R8-01: the poll answers for the submitted task", `poll answered ${String(task.task_type)} task ${String(task.task_id)}, submitted accept_proposal task ${acc.task_id}`)) return;
      }
      // C-04: the whole terminal envelope is classified (shared with the gateway) before its result is used.
      const c = classifyTaskTerminal(task);
      if (c.outcome !== "success") {
        check("lifecycle.accept", false, "accept_proposal.mdx; get_task_status (status, result and error summary agree)", `task ${String(acc.task_id)} ${c.outcome}: ${c.reason}`);
        return;
      }
      acc = c.result as AdcpBody;
    }
    const accepted = acc.accepted_proposal as any;
    check("lifecycle.accept", !!accepted && accepted.terms_digest === committed.terms_digest && termsDigest(accepted.commercial_terms) === accepted.terms_digest,
      "accept_proposal.mdx; post-condition accept.same_terms (digest recomputed)", `accepted digest ${String(accepted?.terms_digest)}`);
    // C-04: the same verifier constraints the gateway enforces (R8-03), and the accepted snapshot is the committed one.
    const issues = acceptanceBindingIssues(acc as Record<string, unknown>);
    check("accept.binding", issues.length === 0, "media-buy-commitment-response.json verifier_constraints", issues.length ? issues.join(", ") : "media buy id and purchase bindings agree with the accepted snapshot");
    check("accept.identity", accepted?.proposal_id === committed.proposal_id && sameBrand(accepted), "R8-02 / C-01; accept_proposal.mdx", `accepted ${String(accepted?.proposal_id)} for committed ${String(committed.proposal_id)}`);
  } else {
    const dec = await client.call("decline_proposals", { ...wire, idempotency_key: key("dec"), declines: [{ proposal_id: committed.proposal_id, reason: "other", detail: "Bridge qualification run; releasing the hold." }] });
    check("lifecycle.decline", (dec.results as any[] | undefined)?.[0]?.outcome === "declined", "decline_proposals.mdx", "hold released without accepting");
  }
}
