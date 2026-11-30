// The upstream AdCP 3.2.12 training-agent proposal policy and the @adcp/sdk version that commit locks, run locally as
// an independent oracle (evidence level upstream_local). Set up with `node scripts/oracle-setup.ts`; skipped otherwise.
// What this shows: an independent implementation agrees with our terms digest, accepts our refine requests, verifies
// our fixture seller's responses, and negotiates against our requests with outcomes our post-conditions judge
// correctly. What it does not show: interoperability with a production or partner seller.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { before, describe, it } from "node:test";
import { buildRefineProposals, buildRequestProposals, checkSuccessor, termsDigest, type BridgeCommand } from "@nfa-op-adcp/core";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { CTX, NO_ADCP, ROOT, golden, goldenAdcp } from "../core/helpers.ts";

const ORACLE = join(ROOT, ".oracle");
// Skipped only when no oracle was set up. A setup that exists but did not verify fails, so a broken install can never
// be counted as passed or as skipped (R2-12).
const NO_ORACLE = existsSync(ORACLE) ? NO_ADCP : "oracle not set up (node scripts/oracle-setup.ts)";
const NOW = new Date(CTX.evaluated_at);
const CALL = { principal: "gw", tool: "test" };
const cmd = (id: string): BridgeCommand => ({ command_id: id, principal: "fixture-buyer-agent", provider: "fixture://seller/mcp" });

describe("upstream_local: AdCP 3.2.12 training-agent policy and @adcp/sdk as an oracle", { skip: NO_ORACLE }, () => {
  let sdk: any, upstream: any, seller: FixtureSeller, draft: any;
  const evaluate = (request: any, source: unknown, context: Record<string, unknown> = {}) =>
    upstream.evaluateTrainingProposal({ refinement: request.refinements[0], source, index: 0, request, context: { profile: "typed-negotiation", now: NOW, activeHoldCount: 0, purchaseForProduct: () => undefined, ...context } });
  const verify = (request: unknown, response: unknown) => sdk.verifyRefineProposalsResponse(request, response, { now: NOW });

  before(async () => {
    if (!existsSync(join(ORACLE, "VERIFIED.json"))) throw new Error(".oracle exists but its setup did not verify; rerun `node scripts/oracle-setup.ts` and read its error");
    sdk = await import(pathToFileURL(join(ORACLE, "node_modules", "@adcp", "sdk", "dist", "lib", "index.mjs")).href);
    upstream = await import(pathToFileURL(join(ORACLE, "upstream", "proposal-negotiation-profiles.ts")).href);
    seller = new FixtureSeller({ now: () => CTX.evaluated_at, flight_policy: "exact", accounts: { gw: { account_id: "fixture_account_1", brand_domain: "fixture-brand.example" } } });
    draft = ((await seller.requestProposals(buildRequestProposals(golden(), CTX, cmd("req")).request!, CALL)) as any).proposals[0];
  });

  it("computes the same terms_digest as our core (RFC 8785 JCS, sha256, base64url)", () => {
    const [adcp] = goldenAdcp();
    const odd = { ...structuredClone(draft.commercial_terms), total_budget: { amount: 1234567.89, currency: "USD" } };
    odd.purchases[0].pricing.fixed_price = 22.35;
    for (const terms of [draft.commercial_terms, adcp.commercial_terms, odd]) assert.equal(sdk.proposalTermsDigest(terms), termsDigest(terms));
  });

  it("accepts our revise and finalize requests", () => {
    const rev = buildRefineProposals(golden(), { source_proposal_id: draft.proposal_id, action: "revise" }, CTX, cmd("rev"));
    const fin = buildRefineProposals(golden(), { source_proposal_id: draft.proposal_id, action: "finalize" }, CTX, cmd("fin"));
    for (const b of [rev, fin]) assert.doesNotThrow(() => sdk.validateRefineProposalsRequest(b.request));
    // The validator is not vacuous: the same request with a malformed flight bound is refused.
    const broken = structuredClone(rev.request) as any;
    broken.refinements[0].constraints.flight.start_no_later_than = "2026-11-02";
    assert.throws(() => sdk.validateRefineProposalsRequest(broken), /ISO date-times/);
  });

  it("revises to our commitment; our post-conditions pass; the SDK verifies both its and our fixture's responses", async () => {
    const rev = buildRefineProposals(golden(), { source_proposal_id: draft.proposal_id, action: "revise" }, CTX, cmd("rev2"));
    const result = evaluate(rev.request, draft);
    assert.equal(result.outcome, "revised");
    assert.deepEqual(checkSuccessor(result.proposals[0], rev.post_conditions, draft.terms_digest), []);
    assert.equal(result.proposals[0].terms_digest, termsDigest(result.proposals[0].commercial_terms));
    assert.deepEqual(verify(rev.request, { status: "completed", results: [result], products: [] }), { ok: true, issues: [] });
    assert.deepEqual(verify(rev.request, await seller.refineProposals(rev.request!, CALL)), { ok: true, issues: [] });
  });

  it("finalizes without repricing; our finalize post-condition passes; the SDK verifies our fixture's finalize", async () => {
    const rev = buildRefineProposals(golden(), { source_proposal_id: draft.proposal_id, action: "revise" }, CTX, cmd("rev3"));
    const revised = ((await seller.refineProposals(rev.request!, CALL)) as any).results[0].proposals[0];
    const fin = buildRefineProposals(golden(), { source_proposal_id: revised.proposal_id, action: "finalize" }, CTX, cmd("fin3"));
    const result = evaluate(fin.request, revised);
    assert.equal(result.outcome, "finalized");
    assert.equal(result.proposal.proposal_status, "committed");
    assert.deepEqual(checkSuccessor(result.proposal, fin.post_conditions, revised.terms_digest), []);
    assert.deepEqual(verify(fin.request, { status: "completed", results: [result], products: [] }), { ok: true, issues: [] });
    assert.deepEqual(verify(fin.request, await seller.refineProposals(fin.request!, CALL)), { ok: true, issues: [] });
  });

  it("keeps an earlier start under 3.2 flight bounds; the protocol allows it, and our exact-flight post-condition refuses it", () => {
    const early = structuredClone(draft);
    early.commercial_terms.start_time = early.commercial_terms.purchases[0].start_time = "2026-10-26T00:00:00-05:00";
    early.terms_digest = sdk.proposalTermsDigest(early.commercial_terms);
    const rev = buildRefineProposals(golden(), { source_proposal_id: early.proposal_id, action: "revise" }, CTX, cmd("rev4"));
    const result = evaluate(rev.request, early);
    assert.equal(result.outcome, "revised");
    assert.equal(result.proposals[0].commercial_terms.start_time, "2026-10-26T00:00:00-05:00");
    assert.deepEqual(verify(rev.request, { status: "completed", results: [result], products: [] }), { ok: true, issues: [] });
    assert.deepEqual(checkSuccessor(result.proposals[0], rev.post_conditions, early.terms_digest), ["revise.flight_exact"]);
  });

  it("refuses a hold past its concurrency cap with a classified reason, which the bridge records as an upstream rejection", () => {
    const fin = buildRefineProposals(golden(), { source_proposal_id: draft.proposal_id, action: "finalize" }, CTX, cmd("fin5"));
    const result = evaluate(fin.request, draft, { activeHoldCount: 3 });
    assert.equal(result.outcome, "unable");
    assert.equal(result.reason_code, "hold_unavailable");
  });
});
