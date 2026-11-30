// R8-03: the pinned 3.2.12 schemas state cross-field `x-adcp-validation.verifier_constraints` that JSON Schema does not
// enforce. These checks run at the authoritative-response boundary, before any field is normalized or discarded. The
// terms digest cannot stand in for them: several of these fields are outside the digested terms.
import { jcs } from "./primitives.ts";
import { asArray, asRecord } from "./report.ts";

/** media-buy-commitment-response.json: the outer media buy is the accepted snapshot's, and bindings are a bijection. */
export function acceptanceBindingIssues(response: Record<string, unknown>): string[] {
  const accepted = asRecord(response.accepted_proposal);
  if (!accepted) return ["semantic.accepted_proposal_missing"];
  const out: string[] = [];
  if (accepted.proposal_status !== "accepted") out.push("semantic.proposal_status");
  if (typeof response.media_buy_id !== "string" || response.media_buy_id !== accepted.media_buy_id) out.push("semantic.media_buy_id");
  if ("purchase_bindings" in response) {
    const purchases = asArray(asRecord(accepted.commercial_terms)?.purchases).map((x) => asRecord(x) ?? {});
    const bindings = asArray(response.purchase_bindings).map((x) => asRecord(x) ?? {});
    const indexes = new Set(bindings.map((b) => b.purchase_index));
    const packages = new Set(bindings.map((b) => b.package_id));
    if (bindings.length !== purchases.length || indexes.size !== bindings.length || packages.size !== bindings.length) out.push("semantic.purchase_bindings");
    else if (bindings.some((b) => typeof b.purchase_index !== "number" || purchases[b.purchase_index]?.product_id !== b.product_id)) out.push("semantic.purchase_bindings");
  }
  return out;
}

/** get-media-buys-response.json `accepted_proposal_binding`: compact fields agree with the nested accepted snapshot. */
export function readBackBindingIssues(buy: Record<string, unknown>): string[] {
  const accepted = asRecord(buy.accepted_proposal);
  if (!accepted) return ["semantic.accepted_proposal_missing"];
  const out: string[] = [];
  if (buy.accepted_proposal_id !== accepted.proposal_id) out.push("semantic.accepted_proposal_id");
  if (buy.accepted_proposal_terms_digest !== accepted.terms_digest) out.push("semantic.accepted_proposal_terms_digest");
  if (typeof buy.media_buy_id !== "string" || buy.media_buy_id !== accepted.media_buy_id) out.push("semantic.media_buy_id");
  if (accepted.proposal_status !== "accepted") out.push("semantic.proposal_status");
  return out;
}

export type TaskTerminal =
  | { outcome: "success"; result: Record<string, unknown> }
  | { outcome: "failure" | "conflict" | "canceled" | "pending"; reason: string };

/**
 * C-02: one classifier for a `get_task_status` answer (gateway and qualifier). `result` is the canonical terminal
 * payload: a completed task needs a terminal success result and no error summary; a failed or rejected task needs no
 * success or non-terminal result, and its error summary must agree with the canonical fatal error
 * (get-task-status-response.json `error`). Disagreement is a conflict, never a settlement. Task id and type
 * correlation stay with the caller.
 */
export function classifyTaskTerminal(task: Record<string, unknown>): TaskTerminal {
  const result = asRecord(task.result);
  const summary = asRecord(task.error);
  const status = result?.status;
  // A result is terminal success only as the completed arm; `failed` carries the canonical error (adcp_error and/or
  // errors[], media-buy-commitment-response.json); anything else (submitted, working, ...) is still in flight.
  const shape = !result ? "absent" : status === undefined || status === "completed" ? "success" : status === "failed" ? "failure" : "nonterminal";
  const errors = result ? [asRecord(result.adcp_error), ...asArray(result.errors).map(asRecord)].filter((e): e is Record<string, unknown> => !!e) : [];
  if (task.status === "completed") {
    if (shape === "absent") return { outcome: "conflict", reason: "completed without its terminal result" };
    if (shape === "nonterminal") return { outcome: "conflict", reason: `completed, but the result is still ${String(status)}` };
    // A success arm may carry advisory errors[] (refine and request responses); adcp_error is always fatal.
    if (shape === "failure" || result!.adcp_error !== undefined || summary) return { outcome: "conflict", reason: "completed, but with a fatal result or an error summary" };
    return { outcome: "success", result: result! };
  }
  if (task.status === "failed" || task.status === "rejected") {
    if (shape === "absent") return { outcome: "failure", reason: `${task.status} (status only)` };
    if (shape !== "failure" || !errors.length) return { outcome: "conflict", reason: `${task.status}, but the result is ${shape === "failure" ? "a failure without an error" : `a ${shape} result`}` };
    const [fatal, ...rest] = errors;
    // `errors[0]` and `adcp_error` both state the fatal error when both are present; the summary must agree with it.
    if (asRecord(result!.adcp_error) && rest.length && !agree(fatal!, rest[0]!)) return { outcome: "conflict", reason: "the canonical result's errors disagree" };
    if (summary && !agree(summary, fatal!)) return { outcome: "conflict", reason: `the error summary (${String(summary.code)}) disagrees with the terminal error (${String(fatal!.code)})` };
    return { outcome: "failure", reason: String(task.status) };
  }
  if (task.status === "canceled") return { outcome: "canceled", reason: "canceled; whether any effect happened first is not proven" };
  return { outcome: "pending", reason: String(task.status) };
}

/** Two error statements agree on code and message, and on details where both give them (compared canonically). */
function agree(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return a.code === b.code && a.message === b.message && (a.details === undefined || b.details === undefined || jcs(a.details) === jcs(b.details));
}
