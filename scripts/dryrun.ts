// Phase 1 dry run: evaluate the field policy against real inputs in both directions with the TypeScript core.
// Offline: reads the golden fixture, the pinned upstream checkouts (if fetched) and the fixture context. Nothing is
// dispatched. Writes docs/dryrun/report.json. Run from the repo root: npm run dryrun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILE_ID, manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { Policy, evaluateAdcp, evaluateOp, guideProposals, parseOpYaml, roundTrip, type AdcpToOpReport, type OpToAdcpReport } from "@nfa-op-adcp/core";
import { loadValidator, validationErrors } from "@nfa-op-adcp/core/adcp-schema";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OP_SRC = join(ROOT, "handoff", "reference_sources", "openproposal");
const ADCP_32 = join(ROOT, "reference_sources", "adcp-3-2");
const GUIDE = join(ADCP_32, "docs", "media-buy", "product-discovery", "proposal-negotiation.mdx");
const SCHEMAS = join(ADCP_32, "static", "schemas", "source");
const OUT = join(ROOT, "docs", "dryrun", "report.json");

const policy = new Policy(manifest);
const ctx = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "profile", "context.json"), "utf8")) as BridgeContext;
const validate = existsSync(SCHEMAS) ? loadValidator(SCHEMAS) : undefined;
const yamlAt = (p: string) => parseOpYaml(readFileSync(p, "utf8")) as Wrapper;

const golden = yamlAt(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct.yaml"));
const goldenReport = evaluateOp("golden fixture: display, DIRECT_IO, fixed CPM (synthetic)", golden, ctx, policy, "fixture");
if (goldenReport.projection && validate) goldenReport.schema_errors = validationErrors(validate, goldenReport.projection);
const opReports: OpToAdcpReport[] = [goldenReport];
if (existsSync(OP_SRC)) {
  const prop = parseOpYaml(readFileSync(join(OP_SRC, "examples", "proposal.yaml"), "utf8")) as Record<string, unknown>;
  for (const ex of ["display", "ctv", "audio"]) {
    const li = parseOpYaml(readFileSync(join(OP_SRC, "examples", `line-item-${ex}.yaml`), "utf8")) as Record<string, unknown>;
    opReports.push(evaluateOp(`upstream example: proposal.yaml + line-item-${ex}.yaml`, { profile: PROFILE_ID, proposal: prop, line_items: [li] }, ctx, policy, "upstream_example"));
  }
}

const adcpReports: AdcpToOpReport[] = [];
if (existsSync(GUIDE)) {
  for (const { line, proposal } of guideProposals(readFileSync(GUIDE, "utf8"))) {
    const r = evaluateAdcp(`AdCP 3.2.7 guide L${line}: ${String(proposal.proposal_id)} (${String(proposal.proposal_status)})`, proposal, ctx, "upstream_example");
    if (validate) r.schema_errors = validationErrors(validate, proposal);
    adcpReports.push(r);
  }
}

const report = {
  generated_by: "scripts/dryrun.ts (@nfa-op-adcp/core)",
  profile_id: manifest.profile_id,
  manifest_version: manifest.manifest_version,
  sources: manifest.sources,
  evaluated_at: ctx.evaluated_at,
  note: "Policy dry run. No network, no upstream code, nothing dispatched. Fixture results are simulated.",
  op_to_adcp: opReports,
  adcp_to_op: adcpReports,
  round_trip: goldenReport.projection ? roundTrip(golden, goldenReport, ctx) : null,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n", "utf8");

for (const r of [...opReports, ...adcpReports]) {
  const digest = "digest" in r ? ` digest=${r.digest.match ? "ok" : "MISMATCH"}` : "";
  const schema = r.schema_errors ? ` schema_errors=${r.schema_errors.length}` : "";
  console.log(`${r.direction.padEnd(10)} ${r.decision.padEnd(15)} blockers=${String(r.blocking_reasons.length).padStart(2)}${digest}${schema}  ${r.name}`);
}
const rt = report.round_trip;
if (rt) {
  const kept = rt.fields.filter((f) => f.preserved).length;
  console.log(`round trip ${rt.decision}: ${kept}/${rt.fields.length} leaves kept; undeclared=${JSON.stringify(rt.undeclared)} unused=${JSON.stringify(rt.unused_declarations)} collapsed_ok=${rt.collapsed_checks.every((c) => c.equal)}`);
}
