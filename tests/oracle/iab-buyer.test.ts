// Phase 4 independent contract test: the unchanged IAB buyer-agent DealsClient (Python, buyer-agent 47ac319c with
// iab-agentic-primitives v0.5.1) quotes and books through the facade. Set up with `python -I scripts/oracle_py_setup.py`;
// skipped otherwise. Evidence: fixture seller behind the facade; the client is the upstream implementation.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ROOT } from "../core/helpers.ts";
import { SKIP, setup } from "../wire/iab-env.ts";

const PY = join(ROOT, ".oracle-py", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
// Skipped only when never set up; an unverified setup fails the test (R2-12).
const NO_PY = existsSync(join(ROOT, ".oracle-py")) ? SKIP : "buyer contract client not set up (python -I scripts/oracle_py_setup.py)";

describe("unchanged IAB buyer-agent DealsClient against the facade", { skip: NO_PY }, () => {
  it("quotes, books, reads back, and gets typed refusals", async () => {
    assert.ok(existsSync(join(ROOT, ".oracle-py", "VERIFIED.json")), ".oracle-py exists but its setup did not verify; rerun `python -I scripts/oracle_py_setup.py`");
    const env = await setup();
    try {
      const run = spawn(PY, ["-I", join(ROOT, "tests", "oracle", "iab_buyer_driver.py"), ROOT, env.url, "native_news_display"], { env: { ...process.env, NFA_IAB_KEY: env.apiKey } });
      let stdout = "", stderr = "";
      run.stdout.on("data", (b) => { stdout += String(b); });
      run.stderr.on("data", (b) => { stderr += String(b); });
      const code = await new Promise<number | null>((r) => run.on("close", r));
      assert.equal(code, 0, stderr.slice(-2000));
      const out = JSON.parse(stdout.trim().split("\n").at(-1)!);
      // What the upstream client parsed (its own models, floats in dollars after reading integer micros off the wire).
      assert.equal(out.quote.pricing.final_cpm, 22);
      assert.equal(out.quote.pricing.currency, "USD");
      assert.equal(out.quote.terms.impressions, 1_000_000);
      assert.equal(out.quote.terms.guaranteed, true);
      assert.equal(out.deal.status, "booked");
      assert.equal(out.deal.deal_type, "PG");
      assert.equal(out.deal.quote_id, out.quote.quote_id);
      assert.equal(out.deal.openrtb_params, null);
      assert.equal(out.deal_read.deal_id, out.deal.deal_id);
      // Refusals arrive as the client's typed errors, with the canonical codes it can act on.
      assert.deepEqual([out.second_booking.status_code, out.second_booking.error_code], [409, "contention"]);
      assert.deepEqual([out.pd_quote.status_code, out.pd_quote.error_code, out.pd_quote.unsupported[0]?.capability], [400, "unsupported_capability", "deal_type"]);
      assert.deepEqual([out.no_flight.status_code, out.no_flight.error_code], [400, "validation"]);
      assert.equal(env.buys(), 1);
      for (const e of env.client.transcript) assert.ok(e.response_schema_valid, e.tool);
    } finally {
      await env.close();
    }
  });
});
