import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { BridgeContext } from "@nfa-op-adcp/profile";
import { DECLINE_REASONS, buildRefineProposals, buildRequestProposals, checkSuccessor, codeFor, dec, downstreamKey, termsDigest, type BridgeCommand } from "@nfa-op-adcp/core";
import { loadValidator, validationErrors } from "@nfa-op-adcp/core/adcp-schema";
import { CTX, NO_ADCP, SCHEMAS, golden, goldenAdcp } from "./helpers.ts";

/** A synthetic seller successor with an honest digest, so each test exercises one post-condition (R2-01). */
const honest = <T extends Record<string, any>>(p: T): T => ({ ...p, terms_digest: termsDigest(p.commercial_terms) });

const CMD: BridgeCommand = { command_id: "cmd-0001", principal: "fixture-buyer-agent", provider: "fixture://seller/mcp" };
const caps = (over: Partial<NonNullable<BridgeContext["seller_capabilities"]>>): BridgeContext => ({ ...CTX, seller_capabilities: { ...CTX.seller_capabilities!, ...over } });
const rules = (b: { report: { blocking_reasons: { rule: string }[] } }) => new Set(b.report.blocking_reasons.map((x) => x.rule));
const SOURCE = "proposal_fixture_draft_1";

describe("downstream idempotency keys (D-14)", () => {
  it("are stable per command and differ per provider and principal", () => {
    assert.equal(downstreamKey(CMD), downstreamKey({ ...CMD }));
    assert.notEqual(downstreamKey(CMD), downstreamKey({ ...CMD, provider: "fixture://other/mcp" }));
    assert.notEqual(downstreamKey(CMD), downstreamKey({ ...CMD, principal: "someone-else" }));
    assert.match(downstreamKey(CMD), /^[A-Za-z0-9_.:-]{16,255}$/); // 3.2.12 idempotency_key pattern
  });

  it("never carry the client's own key", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD);
    assert.ok(!JSON.stringify(b.request).includes("fixture-buyer-commit-0001-display"));
  });
});

describe("request_proposals (N-06)", () => {
  it("sends only the authorized brief, the verified brand and a derived key", () => {
    const b = buildRequestProposals(golden(), CTX, CMD);
    assert.equal(b.report.decision, "supported", JSON.stringify(b.report.blocking_reasons));
    assert.deepEqual(b.request, {
      adcp_version: "3.2", adcp_major_version: 3, idempotency_key: downstreamKey(CMD),
      brief: "Business decision-makers, US, Q4 awareness, fixed CPM.", brand: { domain: "fixture-brand.example" },
    });
    assert.deepEqual(b.report.required_authoritative_calls.map((c) => c.call), ["request_proposals", "refine_proposals"]);
    assert.ok(b.report.guarantees_missing.some((g) => g.id === "commitment.deferred"));
    assert.equal(b.report.dispatched, false);
  });

  it("validates against the AdCP 3.2.12 request schema", { skip: NO_ADCP }, () => {
    const v = loadValidator(SCHEMAS, "/schemas/media-buy/request-proposals-request.json");
    assert.deepEqual(validationErrors(v, buildRequestProposals(golden(), CTX, CMD).request), []);
  });

  it("refuses before dispatch without brief text, seller mapping, brand or capability", () => {
    const g = golden();
    g.proposal.brief_ref = "bridge:brief/unknown";
    const b = buildRequestProposals(g, caps({ lifecycle_tools: ["refine_proposals"] }), CMD);
    assert.equal(b.request, null);
    assert.equal(b.report.pre_dispatch_result, "PRE_MUTATION_UNSUPPORTED");
    assert.ok(rules(b).has("9") && rules(b).has("capability.request_proposals"));
    assert.ok(rules(buildRequestProposals(golden(), { ...CTX, buyer: { authenticated: true } }, CMD)).has("D-06"));
    assert.ok(rules(buildRequestProposals(golden(), caps({ adcp_version: "3.3-beta.0" }), CMD)).has("capability.version"));
    // security.mdx: no declared replay window, no state-mutating call (request_proposals included).
    assert.ok(rules(buildRequestProposals(golden(), caps({ replay_ttl_seconds: undefined }), CMD)).has("capability.idempotency"));
    assert.ok(rules(buildRequestProposals(golden(), caps({ replay_ttl_seconds: 60 }), CMD)).has("capability.idempotency"));
  });
});

describe("refine_proposals revise (one refinement, D-13)", () => {
  it("turns the commitment into typed constraints", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD);
    assert.equal(b.report.decision, "supported", JSON.stringify(b.report.blocking_reasons));
    assert.deepEqual((b.request as any).refinements, [{
      proposal_id: SOURCE, action: "revise",
      constraints: {
        total_budget: { min: 80000, max: 80000, currency: "USD" },
        flight: { start_no_later_than: "2026-11-02T00:00:00-05:00", end_no_earlier_than: "2026-12-21T23:59:59-05:00" },
      },
    }]);
    assert.deepEqual(b.post_conditions.map((p) => p.id), ["revise.total_budget", "revise.flight_exact", "revise.single_fixed_cpm"]);
    assert.ok(b.report.guarantees_missing.some((g) => g.id === "flight.exact_on_wire"));
  });

  it("validates against the AdCP 3.2.12 refine schema", { skip: NO_ADCP }, () => {
    const v = loadValidator(SCHEMAS, "/schemas/media-buy/refine-proposals-request.json");
    assert.deepEqual(validationErrors(v, buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD).request), []);
    assert.deepEqual(validationErrors(v, buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "finalize" }, CTX, CMD).request), []);
  });

  it("refuses a dimension the seller does not declare instead of dropping it", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "revise" }, caps({ supported_dimensions: ["total_budget"] }), CMD);
    assert.equal(b.request, null);
    assert.ok(rules(b).has("capability.flight"));
    assert.equal(codeFor("capability.flight").code, "bridge.capability_missing");
  });

  it("refuses an amount that cannot survive JCS exactly", () => {
    const g = golden();
    g.line_items[0]!.commitment.amount = dec("0.30000000000000001");
    assert.ok(rules(buildRefineProposals(g, { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD)).has("48.b"));
  });

  it("refuses date-only flights and multi-line wrappers", () => {
    const g = golden();
    g.line_items[0]!.commitment.flight_start = "2026-11-02";
    assert.ok(rules(buildRefineProposals(g, { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD)).has("48.d"));
    const two = golden();
    two.line_items.push(structuredClone(two.line_items[0]!));
    assert.ok(rules(buildRefineProposals(two, { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD)).has("S4"));
  });

  it("checks the seller's successor exactly", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "revise" }, CTX, CMD);
    const [good] = goldenAdcp();
    assert.deepEqual(checkSuccessor(good, b.post_conditions), []);
    const wider = structuredClone(good);
    wider.commercial_terms.purchases[0].start_time = "2026-10-26T00:00:00-05:00"; // satisfies start_no_later_than, not the exact flight
    assert.deepEqual(checkSuccessor(honest(wider), b.post_conditions), ["revise.flight_exact"]);
    assert.deepEqual(checkSuccessor(wider, b.post_conditions), ["terms_digest.integrity", "revise.flight_exact"]);
    const pricier = structuredClone(good);
    pricier.commercial_terms.total_budget.amount = 90000;
    assert.deepEqual(checkSuccessor(honest(pricier), b.post_conditions), ["revise.total_budget"]);
  });
});

describe("refine_proposals finalize (N-02, D-03)", () => {
  it("sends no constraints and requires the connector's terms-preserving finalize", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "finalize" }, CTX, CMD);
    assert.deepEqual((b.request as any).refinements, [{ proposal_id: SOURCE, action: "finalize" }]);
    const refused = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "finalize" }, caps({ finalize_preserves_terms: false }), CMD);
    assert.equal(refused.request, null);
    assert.ok(rules(refused).has("capability.finalize"));
  });

  it("rejects a repriced or terms-only successor", () => {
    const b = buildRefineProposals(golden(), { source_proposal_id: SOURCE, action: "finalize" }, CTX, CMD);
    const [draft] = goldenAdcp();
    const committed = { ...structuredClone(draft), proposal_status: "committed" };
    assert.deepEqual(checkSuccessor(committed, b.post_conditions, draft.terms_digest), []);
    assert.deepEqual(checkSuccessor({ ...committed, terms_digest: "sha256:" + "B".repeat(43) }, b.post_conditions, draft.terms_digest), ["terms_digest.integrity", "finalize.terms_unchanged"]);
    assert.deepEqual(checkSuccessor({ ...committed, hold_policy: { available: false } }, b.post_conditions, draft.terms_digest), ["finalize.inventory_hold"]);
  });
});

describe("decline_proposals reasons (#5)", () => {
  it("the core's DECLINE_REASONS equals the pinned schema's enum, so a re-pin that changes it fails here", { skip: NO_ADCP }, () => {
    const pinned = JSON.parse(readFileSync(join(SCHEMAS, "enums", "proposal-decline-reason.json"), "utf8")).enum as string[];
    assert.deepEqual([...DECLINE_REASONS].sort(), [...pinned].sort());
  });
});
