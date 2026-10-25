// The core implements every field-policy rule that has an execution effect.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { manifest } from "@nfa-op-adcp/profile";
import { ENFORCED, enforcementGaps } from "@nfa-op-adcp/core";
import { DEFERRED, DELEGATED } from "../../packages/core/src/rules.ts";
import { ROOT } from "./helpers.ts";

const source = readFileSync(join(ROOT, "packages", "core", "src", "op-to-adcp.ts"), "utf8");
const isCheckLiteral = (id: string) => source.includes(`"${id}"`);
const manifestIds = new Set(manifest.rows.flatMap((r) => (r.leaves.length ? r.leaves.map((l) => l.rule_id) : [String(r.row)])));

describe("rule coverage", () => {
  it("leaves no manifest rule with an execution effect unhandled", () => {
    assert.deepEqual(enforcementGaps(manifest), []);
  });

  it("every enforced or delegated rule is a real check in the code", () => {
    for (const id of Object.keys(ENFORCED)) assert.ok(isCheckLiteral(id), `ENFORCED ${id} has no check literal`);
    for (const [id, d] of Object.entries(DELEGATED)) assert.ok(isCheckLiteral(d.via), `DELEGATED ${id} -> ${d.via} has no check literal`);
  });

  it("names only rules that exist in the manifest", () => {
    for (const id of [...Object.keys(ENFORCED), ...Object.keys(DELEGATED), ...Object.keys(DEFERRED)]) {
      assert.ok(manifestIds.has(id), `${id} is not a manifest rule id`);
    }
  });

  it("keeps the deferred list short and explained", () => {
    assert.deepEqual(Object.keys(DEFERRED).sort(), ["42", "45", "49.a"]);
    for (const why of Object.values(DEFERRED)) assert.match(why, /Phase [23]/);
  });
});
