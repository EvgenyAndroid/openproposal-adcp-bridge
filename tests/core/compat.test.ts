import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { PROFILE_ID, manifest } from "@nfa-op-adcp/profile";
import { ENFORCED, codeFor, compatibilityReport, dec, evaluateAdcp, ingestArtifact } from "@nfa-op-adcp/core";
import { DELEGATED } from "../../packages/core/src/rules.ts";
import { CTX, GOLDEN_YAML, NO_ADCP, NO_OP, ROOT, golden, goldenAdcp, guide, op, reverse, upstreamYaml } from "./helpers.ts";

const goldenReport = () => {
  const ing = ingestArtifact({
    bytes: new TextEncoder().encode(GOLDEN_YAML), content_type: "application/yaml",
    source: { protocol: "openproposal", version: "3.0-draft-1", commit: "44dfaaf618736219426c311ec997b6d37e94b950" },
    retrieved_at: "2026-10-25T00:00:00Z", retrieved_from: "fixture:golden",
  });
  if (!ing.ok) throw new Error("ingest");
  const w = ing.parsed as any;
  return compatibilityReport(op(w), { ctx: CTX, artifact: ing.artifact, source: { proposal: w.proposal, line_item: w.line_items[0] } });
};
const ids = (gs: { id: string }[]) => gs.map((x) => x.id).sort();

describe("compatibility report", () => {
  it("carries every field the build prompt requires", () => {
    const r = goldenReport();
    for (const k of ["decision", "profile_id", "profile_version", "mapping_version", "direction", "operation", "source_commit", "connector_revision",
      "source_artifact_id", "source_hash", "field_mappings", "guarantees_preserved", "guarantees_missing", "blocking_reasons",
      "required_authoritative_calls", "dispatched", "projection"]) assert.ok(k in r, k);
    assert.equal(r.profile_id, PROFILE_ID);
    assert.equal(r.profile_version, "0.1");
    assert.equal(r.mapping_version, manifest.manifest_version);
    assert.equal(r.source_commit, "44dfaaf618736219426c311ec997b6d37e94b950");
    assert.equal(r.connector_revision, "fixture-seller@0.1.0 (synthetic)");
    assert.match(r.source_artifact_id ?? "", /^sha256:[0-9a-f]{64}$/);
    assert.equal(r.dispatched, false);
  });

  it("labels the golden projection as supported with its declared extension", () => {
    const r = goldenReport();
    assert.equal(r.decision, "supported_with_declared_extension");
    assert.deepEqual(r.declared_extensions, ["/commercial_terms/purchases/0/ext/nfa_op_adcp"]);
    assert.equal(r.projection_label, "executable");
    assert.equal(r.pre_dispatch_result, null);
  });

  it("names the guarantees it keeps and the ones it loses", () => {
    const r = goldenReport();
    assert.deepEqual(ids(r.guarantees_preserved), ["budget.total", "composition.enforced", "flight.exact", "identity.verified", "price.currency", "price.fixed_cpm", "terms.digest"]);
    assert.deepEqual(ids(r.guarantees_missing), ["commitment.envelope", "hold.capability", "offer.window_end", "offer.window_start", "price.list_rate"]);
    assert.ok(r.required_authoritative_calls.some((c) => c.call === "seller authorization"));
  });

  it("reports withheld confidential rates as a kept guarantee without leaking them", () => {
    const g = golden();
    Object.assign(g.line_items[0]!.pricing[0], { seller_rate: dec("20.40"), floor: dec("21.00") });
    const r = compatibilityReport(op(g), { ctx: CTX, source: { proposal: g.proposal, line_item: g.line_items[0]! } });
    assert.ok(ids(r.guarantees_preserved).includes("confidential.withheld"));
    const text = JSON.stringify(r);
    assert.ok(!text.includes("20.4") && !text.includes("21.0"));
  });

  it("gives every blocker a bridge code and a resolution", { skip: NO_OP }, () => {
    const r = compatibilityReport(op({ profile: PROFILE_ID, proposal: upstreamYaml("proposal.yaml"), line_items: [upstreamYaml("line-item-display.yaml")] }), { ctx: CTX });
    assert.equal(r.decision, "unsupported");
    assert.equal(r.projection, null);
    assert.equal(r.projection_label, null);
    for (const b of r.blocking_reasons) {
      assert.match(b.code, /^bridge\.[a-z_]+$/);
      assert.notEqual(b.code, "bridge.unsupported_semantics", b.rule);
      assert.ok(b.resolution.length > 10);
    }
  });

  it("marks a refused mutating operation PRE_MUTATION_UNSUPPORTED, locally only", () => {
    const g = golden();
    g.proposal.status = "withdrawn";
    const r = compatibilityReport(op(g), { ctx: CTX, operation: "request_proposals" });
    assert.equal(r.pre_dispatch_result, "PRE_MUTATION_UNSUPPORTED");
    assert.ok(!r.blocking_reasons.some((b) => b.code === "PRE_MUTATION_UNSUPPORTED"));
  });

  it("labels an incomplete reverse view inspection-only and asks for the authoritative call", () => {
    const [p, ctx] = goldenAdcp();
    p.proposal_status = "accepted";
    const r = compatibilityReport(reverse(p, ctx), { ctx });
    assert.equal(r.decision, "unsupported");
    assert.equal(r.projection_label, "inspection_only");
    assert.ok(r.required_authoritative_calls.some((c) => c.call === "get_media_buys"));
    assert.ok(ids(r.guarantees_missing).includes("identity.brand"));
  });

  it("codes the upstream AdCP examples", { skip: NO_ADCP }, () => {
    for (const { proposal } of guide()) {
      const r = compatibilityReport(evaluateAdcp("g", proposal, CTX, "upstream_example"), { ctx: CTX });
      assert.ok(r.blocking_reasons.some((b) => b.code === "bridge.projection_incomplete"));
      assert.ok(ids(r.guarantees_preserved).includes("terms.digest"));
    }
  });

  it("maps every rule the core can emit to a specific code", () => {
    const src = ["op-to-adcp.ts", "adcp-to-op.ts"].map((f) => readFileSync(join(ROOT, "packages", "core", "src", f), "utf8")).join("\n");
    const literal = [...src.matchAll(/block\("([^"]+)"/g)].map((m) => m[1]!);
    const all = new Set([...literal, ...Object.keys(ENFORCED), ...Object.values(DELEGATED).map((d) => d.via), "D-04", "completeness", "adcp-only"]);
    for (const id of all) assert.notEqual(codeFor(id).code, "bridge.unsupported_semantics", id);
  });

  it("is deterministic", () => {
    assert.equal(JSON.stringify(goldenReport()), JSON.stringify(goldenReport()));
  });
});
