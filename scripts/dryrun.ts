// Phase 1 dry run: evaluate the field policy against real inputs in both directions with the TypeScript core.
// Offline: reads the golden fixture, the pinned upstream checkouts (if fetched) and the fixture context. Nothing is
// dispatched. Writes docs/dryrun/report.json. Run from the repo root: npm run dryrun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILE_ID, manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { Policy, compatibilityReport, evaluateAdcp, evaluateOp, guideProposals, ingestArtifact, roundTrip, type AdcpToOpReport, type CompatibilityReport, type OpToAdcpReport, type SourceArtifact } from "@nfa-op-adcp/core";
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
const OP_COMMIT = "44dfaaf618736219426c311ec997b6d37e94b950";
const ADCP_COMMIT = "b3743fbb45931d78548614a9b5210016203f7f76";
/** Ingest a local file as a source artifact: original bytes and provenance kept, values parsed exactly. */
function ingestFile(path: string, protocol: "openproposal" | "adcp", commit: string, from: string): { artifact: SourceArtifact; parsed: any } {
  const r = ingestArtifact({
    bytes: readFileSync(path), content_type: path.endsWith(".json") ? "application/json" : "application/yaml",
    source: { protocol, version: protocol === "adcp" ? "3.2" : "3.0-draft-1", commit }, retrieved_at: ctx.evaluated_at, retrieved_from: from,
  });
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(r.reasons)}`);
  return r;
}
const compat: CompatibilityReport[] = [];

const goldenIn = ingestFile(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct.yaml"), "openproposal", OP_COMMIT, "fixture:tests/fixtures/profile/golden-display-direct.yaml");
const golden = goldenIn.parsed as Wrapper;
const goldenReport = evaluateOp("golden fixture: display, DIRECT_IO, fixed CPM (synthetic)", golden, ctx, policy, "fixture");
if (goldenReport.projection && validate) goldenReport.schema_errors = validationErrors(validate, goldenReport.projection);
const opReports: OpToAdcpReport[] = [goldenReport];
compat.push(compatibilityReport(goldenReport, { ctx, artifact: goldenIn.artifact, source: { proposal: golden.proposal ?? {}, line_item: golden.line_items?.[0] ?? {} } }));
if (existsSync(OP_SRC)) {
  const prop = ingestFile(join(OP_SRC, "examples", "proposal.yaml"), "openproposal", OP_COMMIT, "IABTechLab/OpenProposal:examples/proposal.yaml").parsed as Record<string, unknown>;
  for (const ex of ["display", "ctv", "audio"]) {
    const liIn = ingestFile(join(OP_SRC, "examples", `line-item-${ex}.yaml`), "openproposal", OP_COMMIT, `IABTechLab/OpenProposal:examples/line-item-${ex}.yaml`);
    const li = liIn.parsed as Record<string, unknown>;
    const r = evaluateOp(`upstream example: proposal.yaml + line-item-${ex}.yaml`, { profile: PROFILE_ID, proposal: prop, line_items: [li] }, ctx, policy, "upstream_example");
    opReports.push(r);
    compat.push(compatibilityReport(r, { ctx, artifact: liIn.artifact, source: { proposal: prop, line_item: li } }));
  }
}

const adcpReports: AdcpToOpReport[] = [];
if (existsSync(GUIDE)) {
  for (const { line, proposal } of guideProposals(readFileSync(GUIDE, "utf8"))) {
    const r = evaluateAdcp(`AdCP 3.2.12 guide L${line}: ${String(proposal.proposal_id)} (${String(proposal.proposal_status)})`, proposal, ctx, "upstream_example");
    if (validate) r.schema_errors = validationErrors(validate, proposal);
    adcpReports.push(r);
    compat.push(compatibilityReport(r, { ctx }));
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
  compatibility_reports: compat,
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
