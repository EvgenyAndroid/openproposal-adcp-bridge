import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { MAX_ARTIFACT_BYTES, ingestArtifact, isDec, provenance, type IngestInput } from "@nfa-op-adcp/core";
import { GOLDEN_YAML, goldenAdcp, op } from "./helpers.ts";

const enc = new TextEncoder();
const input = (text: string | Uint8Array, over: Partial<IngestInput> = {}): IngestInput => ({
  bytes: typeof text === "string" ? enc.encode(text) : text,
  content_type: "application/yaml",
  source: { protocol: "openproposal", version: "3.0-draft-1", commit: "44dfaaf618736219426c311ec997b6d37e94b950" },
  retrieved_at: "2026-10-25T00:00:00Z",
  retrieved_from: "fixture:tests/fixtures/profile/golden-display-direct.yaml",
  ...over,
});
const ok = (i: IngestInput) => {
  const r = ingestArtifact(i);
  if (!r.ok) throw new Error(JSON.stringify(r.reasons));
  return r;
};
const rule = (i: IngestInput) => {
  const r = ingestArtifact(i);
  assert.equal(r.ok, false);
  return r.ok ? "" : r.reasons[0]?.rule;
};

describe("source artifact ingestion", () => {
  it("identifies an artifact by the SHA-256 of its exact bytes and keeps provenance", () => {
    const { artifact } = ok(input(GOLDEN_YAML));
    const want = createHash("sha256").update(enc.encode(GOLDEN_YAML)).digest("hex");
    assert.equal(artifact.artifact_id, `sha256:${want}`);
    assert.deepEqual(provenance(artifact), {
      artifact_id: `sha256:${want}`, sha256: want, byte_length: enc.encode(GOLDEN_YAML).byteLength, content_type: "application/yaml",
      protocol: "openproposal", version: "3.0-draft-1", commit: "44dfaaf618736219426c311ec997b6d37e94b950", document_id: null, revision: null,
      retrieved_at: "2026-10-25T00:00:00Z", retrieved_from: "fixture:tests/fixtures/profile/golden-display-direct.yaml", authenticated_source: null,
    });
    assert.ok(!("bytes" in provenance(artifact)));
  });

  it("keeps a private copy of the original bytes", () => {
    const buf = enc.encode(GOLDEN_YAML);
    const { artifact } = ok(input(buf));
    assert.equal(buf[0], 0x23); // the fixture starts with '#'
    buf[0] = 0x41;
    assert.equal(artifact.bytes[0], 0x23);
    assert.equal(Buffer.from(artifact.bytes).toString("utf8"), GOLDEN_YAML);
  });

  it("separates original-byte identity from the normalized projection", () => {
    const a = ok(input(GOLDEN_YAML));
    const b = ok(input(GOLDEN_YAML.replace("amount:          80000.00", "amount: 80000.00   # reformatted")));
    assert.notEqual(a.artifact.artifact_id, b.artifact.artifact_id);
    const pa = op(a.parsed as any).projection as any, pb = op(b.parsed as any).projection as any;
    assert.equal(pa.terms_digest, pb.terms_digest);
  });

  it("parses OpenProposal JSON with exact decimals too", () => {
    const { parsed } = ok(input('{"profile":"nfa-op-adcp/fixed-cpm-v0.1","proposal":{"x":24.00},"line_items":[]}', { content_type: "application/json; charset=utf-8" }));
    const x = (parsed as any).proposal.x;
    assert.ok(isDec(x) && x.text === "24.00");
  });

  it("parses AdCP JSON as JSON numbers", () => {
    const [p] = goldenAdcp();
    const { parsed, artifact } = ok(input(JSON.stringify(p), { content_type: "application/json", source: { protocol: "adcp", version: "3.2" } }));
    assert.equal((parsed as any).commercial_terms.total_budget.amount, 80000);
    assert.equal(artifact.media_type, "json");
  });

  it("refuses oversize, non-UTF-8, BOM-prefixed, mistyped and unprovenanced input", () => {
    assert.equal(rule(input(new Uint8Array(MAX_ARTIFACT_BYTES + 1))), "ingest.size");
    assert.equal(rule(input(new Uint8Array([0x61, 0xff, 0x62]))), "ingest.encoding");
    assert.equal(rule(input(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))), "ingest.encoding");
    assert.equal(rule(input("a: 1", { content_type: "text/plain" })), "ingest.content_type");
    assert.equal(rule(input("a: 1", { content_type: "application/yaml; charset=latin-1" })), "ingest.content_type");
    assert.equal(rule(input("a: 1", { source: { protocol: "adcp", version: "3.2" } })), "ingest.content_type");
    assert.equal(rule(input("a: 1", { retrieved_at: "2026-10-25" })), "ingest.provenance");
    assert.equal(rule(input("a: 1", { retrieved_from: "" })), "ingest.provenance");
  });

  it("refuses duplicate keys in YAML and JSON", () => {
    assert.equal(rule(input("a: 1\na: 2\n")), "ingest.parse");
    assert.equal(rule(input('{"amount": 1, "amount": 2}', { content_type: "application/json", source: { protocol: "adcp", version: "3.2" } })), "ingest.parse");
  });

  it("refuses YAML aliases with a named rule", () => {
    const r = ingestArtifact(input("a: &a 1\nb: *a\n"));
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.reasons[0]?.reason ?? "", /aliases are not accepted/);
  });

  it("refuses alias expansion bombs", () => {
    const bomb = ["a: &a [x, x, x, x, x, x, x, x, x, x]"]
      .concat(Array.from({ length: 8 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [*${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}, *${String.fromCharCode(97 + i)}]`))
      .join("\n");
    assert.equal(rule(input(bomb)), "ingest.parse");
  });
});
