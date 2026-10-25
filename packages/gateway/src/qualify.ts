// Phase 5 preparation: qualify a native AdCP 3.2 seller endpoint for the bridge's Direction B connector. Read-only
// mode calls only tools/list and get_adcp_capabilities. Sandbox mode runs the proposal lifecycle and must only ever be
// pointed at a partner's sandbox, with the partner's agreement; accept (a media buy) needs its own explicit opt-in.
// Every check names the rule it rests on. The caller labels the evidence; this module never claims more than it saw.
import type { AdcpBody } from "@nfa-op-adcp/adcp-binding";

export interface QualifyClient {
  tools(): Promise<string[]>;
  call(tool: string, args: AdcpBody): Promise<AdcpBody>;
  readonly transcript: { tool: string; request: AdcpBody; response: AdcpBody; response_schema_valid: boolean }[];
}

export interface QualifyOptions {
  mode: "read_only" | "sandbox";
  /** Sandbox only: also accept the committed proposal (creates a media buy in the partner's sandbox). */
  allow_accept?: boolean;
  brand: { domain: string };
  account?: { account_id: string };
  brief: string;
  /** Sandbox only: the commitment to negotiate to (fixed amount and exact flight). */
  commitment?: { amount: number; currency: string; start: string; end: string };
  /** Prefix for idempotency keys; unique per run. */
  run_id: string;
}

export interface QualifyCheck { id: string; pass: boolean; rule: string; detail: string }
export interface QualifyReport { mode: QualifyOptions["mode"]; checks: QualifyCheck[]; passed: boolean; calls: number; schema_valid_calls: number }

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
  const caps = (await client.call("get_adcp_capabilities", {})) as Record<string, any>;
  check("capabilities.schema", client.transcript.at(-1)?.response_schema_valid === true, "3.2.7 get-adcp-capabilities-response.json", "response validated against the pinned schema");
  check("capabilities.major", Array.isArray(caps.adcp?.major_versions) && caps.adcp.major_versions.includes(3), "N-11", `major_versions ${JSON.stringify(caps.adcp?.major_versions)}`);
  const ttl = caps.adcp?.idempotency?.replay_ttl_seconds;
  check("capabilities.replay_ttl", typeof ttl === "number" && ttl >= 3600 && ttl <= 604800, "security.mdx rule 7; D-34", `replay_ttl_seconds ${JSON.stringify(ttl)}`);
  const lifecycle: string[] = caps.media_buy?.lifecycle_tools ?? [];
  const missing = LIFECYCLE.filter((t) => !lifecycle.includes(t) || !tools.includes(t));
  check("capabilities.lifecycle", missing.length === 0, "proposal-negotiation.mdx", missing.length ? `missing ${missing.join(", ")}` : "all four lifecycle tools listed and served");
  const dims: string[] = caps.media_buy?.proposal_refinement?.supported_dimensions ?? [];
  check("capabilities.dimensions", dims.includes("total_budget") && dims.includes("flight"), "D-24", `supported_dimensions ${JSON.stringify(dims)} (total_budget and flight carry the client's commitment)`);

  if (opts.mode === "sandbox") await lifecycleChecks(client, opts, check, key, wire);
  const valid = client.transcript.filter((e) => e.response_schema_valid).length;
  check("wire.schema_valid", valid === client.transcript.length, "3.2.7 response schemas", `${valid} of ${client.transcript.length} responses valid`);
  return { mode: opts.mode, checks, passed: checks.every((c) => c.pass), calls: client.transcript.length, schema_valid_calls: valid };
}

async function lifecycleChecks(
  client: QualifyClient, opts: QualifyOptions, check: (id: string, pass: boolean, rule: string, detail: string) => boolean,
  key: (s: string) => string, wire: Record<string, unknown>,
) {
  const v4 = await client.call("request_proposals", { ...wire, adcp_major_version: 4, idempotency_key: key("v4"), brief: opts.brief, brand: opts.brand });
  check("version.unsupported_major", (v4.adcp_error as any)?.code === "VERSION_UNSUPPORTED", "N-11", `answer to a major-4 request: ${String((v4.adcp_error as any)?.code ?? v4.status)}`);

  const reqArgs = { ...wire, idempotency_key: key("req"), brief: opts.brief, brand: opts.brand };
  const req = await client.call("request_proposals", reqArgs);
  const draft = (req.proposals as any[] | undefined)?.[0];
  if (!check("lifecycle.request", !!draft?.proposal_id && !!draft?.terms_digest, "request_proposals.mdx", draft ? `draft ${draft.proposal_id}` : `no proposal: ${JSON.stringify(req).slice(0, 200)}`)) return;

  const replay = await client.call("request_proposals", reqArgs);
  check("idempotency.replay", replay.replayed === true && JSON.stringify((replay.proposals as any[])?.[0]?.proposal_id) === JSON.stringify(draft.proposal_id), "security.mdx rules 2 and 4", `replayed ${String(replay.replayed)}`);
  const conflict = await client.call("request_proposals", { ...reqArgs, brief: `${opts.brief} (changed)` });
  check("idempotency.conflict", (conflict.adcp_error as any)?.code === "IDEMPOTENCY_CONFLICT", "security.mdx rule 5", `answer: ${String((conflict.adcp_error as any)?.code ?? conflict.status)}`);

  let source = draft;
  if (opts.commitment) {
    const c = opts.commitment;
    const rev = await client.call("refine_proposals", { ...wire, idempotency_key: key("rev"), refinements: [{ proposal_id: draft.proposal_id, action: "revise", constraints: { total_budget: { min: c.amount, max: c.amount, currency: c.currency }, flight: { start_no_later_than: c.start, end_no_earlier_than: c.end } } }] });
    const r = (rev.results as any[] | undefined)?.[0];
    const next = r?.proposals?.[0];
    const terms = next?.commercial_terms;
    check("lifecycle.revise", r?.outcome === "revised" && !!next, "refine_proposals.mdx", `outcome ${String(r?.outcome)}`);
    check("revise.budget_exact", terms?.total_budget?.amount === c.amount && terms?.total_budget?.currency === c.currency, "D-24 post-condition revise.total_budget", `total_budget ${JSON.stringify(terms?.total_budget)}`);
    const exact = terms?.purchases?.length === 1 && terms.purchases[0].start_time === c.start && terms.purchases[0].end_time === c.end;
    check("revise.flight_exact", exact, "D-24 post-condition revise.flight_exact (3.2 flight constraints are bounds)", `purchase flight ${JSON.stringify([terms?.purchases?.[0]?.start_time, terms?.purchases?.[0]?.end_time])}`);
    if (next) source = next;
  }

  const fin = await client.call("refine_proposals", { ...wire, idempotency_key: key("fin"), refinements: [{ proposal_id: source.proposal_id, action: "finalize" }] });
  const f = (fin.results as any[] | undefined)?.[0];
  const committed = f?.proposal;
  check("lifecycle.finalize", f?.outcome === "finalized" && committed?.proposal_status === "committed", "refine_proposals.mdx; N-04 (finalize is an inventory hold)", `outcome ${String(f?.outcome)}, status ${String(committed?.proposal_status)}`);
  check("finalize.terms_unchanged", committed?.terms_digest === source.terms_digest, "D-03 post-condition finalize.terms_unchanged", `digest ${String(committed?.terms_digest)} vs source ${String(source.terms_digest)}`);
  check("finalize.hold_deadline", typeof committed?.expires_at === "string", "N-04: committed expires_at is the hold deadline", `expires_at ${String(committed?.expires_at)}`);
  if (!committed) return;

  if (opts.allow_accept) {
    const acc = await client.call("accept_proposal", { ...wire, idempotency_key: key("acc"), ...(opts.account ? { account: opts.account } : {}), proposal_id: committed.proposal_id, proposal_terms_digest: committed.terms_digest });
    const accepted = acc.accepted_proposal as any;
    const pending = acc.status === "submitted" && typeof acc.task_id === "string";
    check("lifecycle.accept", pending || accepted?.terms_digest === committed.terms_digest, "accept_proposal.mdx; post-condition accept.same_terms", pending ? `submitted, task ${String(acc.task_id)}` : `accepted digest ${String(accepted?.terms_digest)}`);
  } else {
    const dec = await client.call("decline_proposals", { ...wire, idempotency_key: key("dec"), declines: [{ proposal_id: committed.proposal_id, reason: "other", detail: "Bridge qualification run; releasing the hold." }] });
    check("lifecycle.decline", (dec.results as any[] | undefined)?.[0]?.outcome === "declined", "decline_proposals.mdx", "hold released without accepting");
  }
}
