// R8 numeric robustness: decimal magnitude is bounded before any BigInt is allocated; exact money is unchanged.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { cmp, dec, decEq, parseOpYaml, wireExact, wireNumber, type Dec } from "@nfa-op-adcp/core";

const quick = (f: () => unknown) => { const t = performance.now(); assert.throws(f, RangeError); return performance.now() - t; };
// An unbounded expansion of 1e1000000000 never finishes; 1 s keeps that signal with headroom for a loaded machine
// (100 ms was exceeded once under three concurrent suites, D-59).
const LIMIT_MS = 1_000;

describe("R8 numeric robustness: bounded decimal magnitude", () => {
  it("refuses a short literal with a huge exponent quickly, with a typed RangeError", () => {
    for (const lit of ["1e1000000000", "1e-1000000000", "1e100000", "1.5E-3000000", `1e${"9".repeat(5000)}`]) {
      assert.ok(quick(() => dec(lit)) < LIMIT_MS, lit);
    }
    assert.ok(quick(() => parseOpYaml("amount: 1e1000000000")) < LIMIT_MS);
  });

  it("refuses a coefficient beyond the digit bound and a Dec carrying an out-of-range scale", () => {
    assert.throws(() => dec("1".repeat(401)), RangeError);
    assert.throws(() => dec(`0.${"0".repeat(400)}1`), RangeError);
    const forged: Dec = Object.freeze({ kind: "dec", coef: 1n, scale: 1e9, text: "1" });
    assert.ok(quick(() => cmp(forged, dec("1"))) < LIMIT_MS);
  });

  it("keeps exact money and the full IEEE-754 double range", () => {
    assert.equal(cmp(dec("80000"), dec("80000.00")), 0);
    assert.equal(cmp(dec("0.1"), dec("0.10000000000000001")), -1);
    assert.ok(decEq(dec("8e4"), dec("80000.00")));
    assert.ok(decEq(dec("2.45E1"), dec("24.50")));
    assert.equal(wireNumber(dec("80000.00")), 80000);
    assert.equal(wireNumber(dec("24.50")), 24.5);
    assert.throws(() => wireNumber(dec("0.30000000000000001")), RangeError);
    for (const n of [1.7976931348623157e308, 5e-324, 4.9406564584124654e-324, 2.2250738585072014e-308, 1e21, 1e-7]) {
      assert.ok(wireExact(dec(String(n))), String(n));
    }
    assert.equal(wireExact(dec("1e-400")), false);
    assert.equal(wireExact(dec("1e400")), false);
    assert.ok(decEq(dec("9".repeat(399)), dec(`${"9".repeat(399)}.0`)));
  });
});
