import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { manifest, PROFILE_ID } from "@nfa-op-adcp/profile";
import { ROOT } from "./helpers.ts";

describe("field-policy manifest", () => {
  it("has 71 rows, none collapsed", () => {
    assert.deepEqual(manifest.rows.map((r) => r.row), Array.from({ length: 71 }, (_, i) => i + 1));
    assert.deepEqual(manifest.rows.filter((r) => r.names.length === 1 && r.names[0] === "status").map((r) => r.row), [6, 17]);
    assert.deepEqual(manifest.rows[7]?.names, ["valid_from", "valid_until"]);
    assert.equal(manifest.profile_id, PROFILE_ID);
  });

  it("expands grouped and mixed rows into leaves", () => {
    const rows = new Map(manifest.rows.map((r) => [r.row, r]));
    for (const i of [8, 38, 66]) assert.ok(rows.get(i)?.leaves.length, `row ${i}`);
    assert.deepEqual(rows.get(66)?.leaves.map((l) => l.name), ["seat_required", "dsp_allowed[]", "dsp_seat_id", "dsp_id", "seat_owner_entity"]);
  });

  it("classifies every rule in both directions", () => {
    for (const r of manifest.rows) {
      for (const u of r.leaves.length ? r.leaves : [r]) {
        for (const d of ["op_to_adcp", "adcp_to_op"] as const) {
          assert.ok(u[d] && u[d].classification in manifest.classifications, `${r.row} ${d}`);
        }
      }
    }
  });

  it("the profile package copy is byte-identical to docs/field-policy.json", () => {
    const docs = readFileSync(join(ROOT, "docs", "field-policy.json"));
    const pkg = readFileSync(join(ROOT, "packages", "profile", "src", "field-policy.json"));
    assert.ok(docs.equals(pkg), "regenerate with: python -I scripts/field_policy.py");
  });
});
