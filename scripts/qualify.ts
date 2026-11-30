// Phase 5 preparation: qualify a native AdCP 3.2 seller endpoint. See docs/PARTNER_QUALIFICATION.md.
//   NFA_QUALIFY_TOKEN=... node scripts/qualify.ts --endpoint https://sandbox.partner.example/mcp [--sandbox I-HAVE-PARTNER-AGREEMENT] [--accept]
// Read-only by default (tools/list and get_adcp_capabilities only). The token comes from the environment, is never
// printed and never written; transcripts carry no headers. Nothing here runs unless the owner runs it.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AdcpClient } from "@nfa-op-adcp/adcp-binding";
import { QUALIFY_CLIENT_OPTIONS, endpointPolicy, qualifySeller } from "@nfa-op-adcp/gateway";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCHEMAS = join(ROOT, "reference_sources", "adcp-3-2", "static", "schemas", "source");
const { values } = parseArgs({ options: {
  endpoint: { type: "string" }, sandbox: { type: "string" }, accept: { type: "boolean", default: false },
  brand: { type: "string", default: "fixture-brand.example" }, account: { type: "string" }, out: { type: "string" },
} });
const fail = (msg: string): never => { console.error(msg); process.exit(2); };

if (!existsSync(SCHEMAS)) fail("Fetch the AdCP 3.2.12 checkout first (README, Testing step 1).");
const policy = endpointPolicy(values.endpoint ?? "");
if (!policy.ok) fail(`Refusing the endpoint: ${policy.reason}.`);
const token = process.env.NFA_QUALIFY_TOKEN ?? fail("Set NFA_QUALIFY_TOKEN to the partner-issued sandbox token.");
const sandbox = values.sandbox !== undefined;
if (sandbox && values.sandbox !== "I-HAVE-PARTNER-AGREEMENT") fail("Sandbox mode changes state on the partner's side; pass --sandbox I-HAVE-PARTNER-AGREEMENT only with their written agreement.");
if (values.accept && !sandbox) fail("--accept needs sandbox mode.");

// A remote endpoint is a partner sandbox only by agreement (sandbox mode); read-only discovery of a remote agent is
// evidence about a live endpoint, nothing more.
const evidence = !policy.ok || policy.evidence === "fixture" ? "fixture" : sandbox ? "partner_sandbox" : "production (read-only discovery)";
// Not strict: qualification records a schema-invalid response as evidence instead of throwing it away; the runner
// still stops on it before any further call (R8-12).
const client = await new AdcpClient(values.endpoint!, token, SCHEMAS, QUALIFY_CLIENT_OPTIONS).connect();
try {
  const report = await qualifySeller(client, {
    mode: sandbox ? "sandbox" : "read_only", allow_accept: values.accept, run_id: randomBytes(6).toString("hex"),
    brand: { domain: values.brand! }, ...(values.account ? { account: { account_id: values.account } } : {}),
    brief: "Bridge qualification: display, fixed CPM, test campaign. No real spend.",
    commitment: { amount: 80000, currency: "USD", start: "2026-11-02T00:00:00-05:00", end: "2026-12-21T23:59:59-05:00" },
  });
  for (const c of report.checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.id}  (${c.rule})  ${c.detail}`);
  console.log(`${report.passed ? "QUALIFIED" : "NOT QUALIFIED"} for the checks run (${report.mode}); evidence: ${evidence}`);
  const out = values.out ?? join(ROOT, ".qualify", `qualify-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, JSON.stringify({ evidence, endpoint_host: new URL(values.endpoint!).host, report, transcript: client.transcript }, null, 2) + "\n");
  console.log(`Transcript: ${out} (gitignored by default; review it with the partner before sharing).`);
  process.exitCode = report.passed ? 0 : 1;
} finally {
  await client.close();
}
