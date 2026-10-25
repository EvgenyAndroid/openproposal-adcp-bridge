import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dec, validateWrapper } from "@nfa-op-adcp/core";
import { golden, op, rules } from "./helpers.ts";

const errors = (mutate: (g: ReturnType<typeof golden>) => void) => {
  const g = golden();
  mutate(g);
  return validateWrapper(g);
};

describe("private wrapper schema (D-04)", () => {
  it("accepts the golden fixture", () => {
    assert.deepEqual(validateWrapper(golden()), []);
  });

  it("requires the profile id", () => {
    const e = errors((g) => { delete (g as any).profile; });
    assert.deepEqual(e.map((x) => x.pointer), ["/profile"]);
  });

  it("rejects another profile id", () => {
    assert.equal(errors((g) => { (g as any).profile = "nfa-op-adcp/fixed-cpm-v9"; })[0]?.pointer, "/profile");
  });

  it("rejects unknown wrapper keys but keeps unknown source fields", () => {
    assert.match(errors((g) => { (g as any).identity_context = { brand: "x" }; })[0]?.reason ?? "", /unknown wrapper key `identity_context`/);
    assert.deepEqual(errors((g) => { g.line_items[0]!.x_vendor_note = "kept"; }), []);
  });

  it("checks the draft's enums and types with RFC 6901 pointers", () => {
    assert.deepEqual(errors((g) => { g.proposal.status = "live"; }).map((x) => x.pointer), ["/proposal/status"]);
    assert.deepEqual(errors((g) => { g.line_items[0]!.channel = "radio"; }).map((x) => x.pointer), ["/line_items/0/channel"]);
    assert.deepEqual(errors((g) => { g.proposal.version = dec("1.5"); }).map((x) => x.pointer), ["/proposal/version"]);
    assert.deepEqual(errors((g) => { g.line_items[0]!.commitment.amount = "80000.00"; }).map((x) => x.pointer), ["/line_items/0/commitment/amount"]);
    assert.deepEqual(errors((g) => { g.line_items[0]!.hold_status.state = "reserved"; }).map((x) => x.pointer), ["/line_items/0/hold_status/state"]);
  });

  it("requires at least one line item", () => {
    assert.deepEqual(errors((g) => { g.line_items = []; }).map((x) => x.pointer), ["/line_items"]);
  });

  it("schema errors block projection under rule D-04", () => {
    const g = golden();
    g.proposal.status = "live";
    const r = op(g);
    assert.ok(rules(r).has("D-04"));
    assert.equal(r.projection, null);
  });
});
