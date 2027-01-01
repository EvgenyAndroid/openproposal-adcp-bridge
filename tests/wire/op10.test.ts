// Direction B with an OpenProposal 1.0 artifact (profile v0.2, D-72), over the same wires as the draft-1 tests: HTTP Bridge
// API -> MCP -> the native fixture seller. Evidence: fixture (simulated holds and bookings).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { OpBackedSeller } from "@nfa-op-adcp/gateway";
import { parseOpYaml, recordDigest } from "@nfa-op-adcp/core";
import type { Wrapper } from "@nfa-op-adcp/profile";
import { CTX, NO_ADCP, ROOT } from "../core/helpers.ts";
import { BRIEF, SELLER_ID, setup } from "./bridge-env.ts";

const FIXTURE = readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct-1.0.yaml"), "utf8");
const YAML = FIXTURE.replaceAll("24.00", "22.00"); // the native seller's CPM
const key = (s: string) => `op10-${s}-${"x".repeat(16)}`;

describe("Direction B: an OpenProposal 1.0 offer to a native AdCP seller", { skip: NO_ADCP }, () => {
  let env: Awaited<ReturnType<typeof setup>>;
  before(async () => {
    env = await setup();
    // The connector's verified 1.0 facts: the seller's domain, the buyer's domain, and the product's property by domain.
    env.config.context.identity_map[SELLER_ID]!.domain = "fixture-seller.example";
    env.config.principals["buyer-agent"]!.domain = "fixture-agency.example";
    env.config.context.product_catalog.native_news_display!.enforces.properties = ["domain:fixture-news.example"];
  });
  after(async () => { await env?.close(); });
  const ingest = async (content: string) => (await env.call("POST", "/bridge/v1/artifacts", { content_type: "application/yaml", content })).body.artifact_id as string;
  const sent = () => env.seller.effects.length;

  it("requests, revises, finalizes and accepts once", async () => {
    const created = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await ingest(YAML), brief: BRIEF }, key("create"));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.bridge_proposal_id, path = `/bridge/v1/proposals/${id}/commands`;
    let revision = created.body.revision, doc: any;
    for (const command of ["revise", "finalize"]) {
      const r = await env.call("POST", path, { command, expected_revision: revision }, key(command));
      assert.equal(r.status, 200, `${command}: ${JSON.stringify(r.body)}`);
      revision = r.body.revision;
      assert.equal(r.body.view.profile_id, "nfa-op-adcp/fixed-cpm-v0.2");
      assert.deepEqual(r.body.view.blocking_reasons, [], command);
      doc = r.body.view.projection.proposal;
      assert.equal(doc.proposal_id, "fixture-seller-q4-2026-display", "1.0 keeps the id across versions");
    }
    // The buyer works the digest out for itself from the document it reads.
    const li = doc.line_items[0], record_digest = recordDigest(doc, [li.line_item_id]);
    assert.deepEqual([li.hold.status, li.hold.record_digest], ["held", record_digest]);

    const accept = (body: object, tag: string) => env.call("POST", path, { command: "accept", expected_revision: revision, ...body }, key(tag));
    const before = sent();
    assert.equal((await accept({}, "no-version")).body.error.code, "bridge.stale_version");
    assert.equal((await accept({ version: doc.version - 1, record_digest }, "old")).body.error.code, "bridge.stale_version");
    assert.equal((await accept({ version: doc.version }, "no-digest")).body.error.code, "bridge.record_mismatch");
    assert.equal((await accept({ version: doc.version, record_digest: `sha256:${"0".repeat(64)}` }, "bad")).body.error.code, "bridge.record_mismatch");
    assert.equal(sent(), before, "a refused commitment never reaches the seller");

    const ok = await accept({ version: doc.version, record_digest }, "accept");
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.state, "accepted");
    assert.equal(env.buys(), 1);
    const agreed = ok.body.view.projection.proposal;
    assert.deepEqual(ok.body.view.blocking_reasons, []);
    assert.deepEqual([agreed.status, agreed.line_items[0].status, agreed.line_items[0].hold.status], ["agreed", "agreed", "converted"]);
    assert.deepEqual(agreed.assent.map((a: any) => [a.role, a.version, a.record_digest]), [["commitment", doc.version, record_digest], ["acceptance", doc.version, record_digest]]);
    assert.equal(recordDigest(agreed, [li.line_item_id]), record_digest, "the agreed document still hashes to what the buyer committed to");
  });

  it("previews under v0.2 and labels the source 1.0", async () => {
    const r = await env.call("POST", "/bridge/v1/projections", { artifact_id: await ingest(YAML), brief: BRIEF });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.decision, "supported_with_declared_extension", JSON.stringify(r.body.blocking_reasons));
    assert.equal(r.body.profile_id, "nfa-op-adcp/fixed-cpm-v0.2");
    assert.equal(r.body.source.version, "1.0");
  });

  it("sends the seller nothing for a term it cannot carry, another buyer, or a 1.0 document under v0.1", async () => {
    const cases: [string, string, string][] = [
      ["guarantee", YAML.replace("delivery_type: non_guaranteed", "delivery_type: guaranteed"), "bridge.binding_term_unsupported"],
      ["buyer", YAML.replace("fixture-agency.example", "other.example"), "bridge.authority_missing"],
      ["profile", YAML.replaceAll("fixed-cpm-v0.2", "fixed-cpm-v0.1"), "bridge.profile_mismatch"],
    ];
    const before = sent();
    for (const [name, yaml, code] of cases) {
      const r = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await ingest(yaml), brief: BRIEF }, key(name));
      assert.equal(r.status, 422, name);
      assert.deepEqual(r.body.operation.report.blocking_reasons.map((b: { code: string }) => b.code), [code], name);
      assert.equal(r.body.operation.dispatched, false);
    }
    const other = await env.call("POST", "/bridge/v1/proposals", { artifact_id: await ingest(YAML.replace("fixture-seller.example", "elsewhere.example")), brief: BRIEF }, key("seller"));
    assert.equal(other.body.error.code, "bridge.authority_missing");
    assert.equal(sent(), before);
  });
});

describe("Direction A", () => {
  it("does not start on a 1.0 offer, whose revisions it would write where 1.0 ignores them", () => {
    assert.throws(() => new OpBackedSeller({ now: () => CTX.evaluated_at, offer: parseOpYaml(FIXTURE) as Wrapper, context: CTX, accounts: {} } as any), /fixed-cpm-v0\.1 only/);
  });
});
