import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cmp, dec, jcs, money, termsDigest, wireNumber } from "@nfa-op-adcp/core";
import { NO_ADCP, guide } from "./helpers.ts";

describe("RFC 8785 JCS", () => {
  it("serializes numbers in ECMAScript form", () => {
    const cases: [number, string][] = [
      [0, "0"], [-0, "0"], [1e21, "1e+21"], [1e20, "100000000000000000000"], [1e-7, "1e-7"], [0.000001, "0.000001"],
      [333333333.3333333, "333333333.3333333"], [9007199254740992, "9007199254740992"], [295147905179352830000, "295147905179352830000"],
      [5e-324, "5e-324"], [24, "24"], [0.1, "0.1"], [-1.5, "-1.5"], [1.7976931348623157e308, "1.7976931348623157e+308"], [-0.0000033, "-0.0000033"],
    ];
    for (const [n, s] of cases) assert.equal(jcs(n), s, String(n));
  });

  it("sorts keys by UTF-16 code units and escapes strings like JSON.stringify", () => {
    assert.equal(jcs({ b: 1, a: [true, null, "é\n"], "€": 2, "\u0080": 3 }), '{"a":[true,null,"é\\n"],"b":1,"\u0080":3,"€":2}');
  });

  it("rejects non-finite numbers", () => {
    assert.throws(() => jcs({ n: Infinity }), RangeError);
  });

  it("matches every digest published in the AdCP 3.2.12 negotiation guide", { skip: NO_ADCP }, () => {
    const found = guide();
    assert.ok(found.length >= 4);
    for (const { line, proposal } of found) assert.equal(termsDigest(proposal.commercial_terms), proposal.terms_digest, `guide line ${line}`);
  });
});

describe("money rule D-05", () => {
  it("accepts decimals that survive JCS exactly", () => {
    assert.equal(wireNumber(dec("80000.00")), 80000);
    assert.equal(wireNumber(dec("24.50")), 24.5);
    assert.throws(() => wireNumber(dec("0.30000000000000001")), RangeError);
  });

  it("compares exactly across scales", () => {
    assert.equal(cmp(dec("80000"), dec("80000.00")), 0);
    assert.equal(cmp(dec("0.1"), dec("0.10000000000000001")), -1);
  });

  it("treats only decimals and integers as money", () => {
    assert.ok(money(dec("1")));
    assert.ok(money(5n));
    for (const bad of ["80000.00", true, 80000.5, null]) assert.equal(money(bad), undefined, String(bad));
  });
});
