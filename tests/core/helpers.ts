// Shared test inputs. Upstream checkouts are optional: tests that need them skip (never pass) without them.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { manifest, type BridgeContext, type Wrapper } from "@nfa-op-adcp/profile";
import { Policy, evaluateAdcp, evaluateOp, guideProposals, parseOpYaml, termsDigest, type AdcpToOpReport, type OpToAdcpReport } from "@nfa-op-adcp/core";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const OP_SRC = join(ROOT, "handoff", "reference_sources", "openproposal");
export const ADCP_32 = join(ROOT, "reference_sources", "adcp-3-2");
export const GUIDE = join(ADCP_32, "docs", "media-buy", "product-discovery", "proposal-negotiation.mdx");
export const SCHEMAS = join(ADCP_32, "static", "schemas", "source");
export const NO_OP = existsSync(OP_SRC) ? false : "OpenProposal checkout not fetched (see README Testing)";
export const NO_ADCP = existsSync(GUIDE) ? false : "AdCP 3.2.12 checkout not fetched (see README Testing)";

export const POLICY = new Policy(manifest);
export const CTX = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "profile", "context.json"), "utf8")) as BridgeContext;
export const GOLDEN_YAML = readFileSync(join(ROOT, "tests", "fixtures", "profile", "golden-display-direct.yaml"), "utf8");

export const golden = (): Wrapper & { proposal: Record<string, any>; line_items: Record<string, any>[]; selections?: Record<string, unknown> } =>
  parseOpYaml(GOLDEN_YAML) as any;

export const rules = (r: { blocking_reasons: { rule: string }[] }) => new Set(r.blocking_reasons.map((b) => b.rule));

export const op = (w: Wrapper, ctx: BridgeContext = CTX): OpToAdcpReport => evaluateOp("t", w, ctx, POLICY, "fixture");

export const reverse = (p: Record<string, any>, ctx: BridgeContext = CTX): AdcpToOpReport =>
  evaluateAdcp("t", p, ctx, "fixture", "fixture://seller/mcp");

/** The golden fixture's AdCP projection plus a context holding its bridge record. */
export function goldenAdcp(): [Record<string, any>, BridgeContext] {
  const r = op(golden());
  if (r.decision !== "supported" || !r.projection || !r.bridge_record) throw new Error(JSON.stringify(r.blocking_reasons));
  const rec = r.bridge_record;
  return [structuredClone(r.projection), { ...CTX, bridge_records: { [rec.adcp_proposal_id]: rec } }];
}

export function redigest(p: Record<string, any>): Record<string, any> {
  p.terms_digest = termsDigest(p.commercial_terms);
  return p;
}

export const guide = () => (NO_ADCP ? [] : guideProposals(readFileSync(GUIDE, "utf8")));
export const upstreamYaml = (name: string) => parseOpYaml(readFileSync(join(OP_SRC, "examples", name), "utf8")) as Record<string, any>;
