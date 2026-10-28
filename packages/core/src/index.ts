// Pure mapping and policy core: accepts a source artifact plus verified context, returns a projection and a
// compatibility report or a typed rejection. It never fetches, dispatches or reads credentials.
export * from "./primitives.ts";
export * from "./report.ts";
export { parseOpYaml } from "./yaml.ts";
export { validateWrapper } from "./wrapper.ts";
export { MAX_ARTIFACT_BYTES, ingestArtifact, provenance, type ArtifactSource, type IngestInput, type IngestResult, type SourceArtifact } from "./artifact.ts";
export { AMBIGUOUS, COMPOSITION, CONFIDENTIAL, OFFER_STATES, Policy, effective, evaluateOp, matchProduct, projectToAdcp } from "./op-to-adcp.ts";
export { ADCP_BLOCKING, BUDGET_AND_IMPRESSIONS, REQUIRED_OP, budgetImpressionsIssues, evaluateAdcp, formatsByProduct, getPointer, hasAcceptanceEvidence, leaves, sellerTermsAllow, termsProfileIssues } from "./adcp-to-op.ts";
export { EXPECTED_LOSS, manifestLoss, roundTrip, type RoundTripResult } from "./round-trip.ts";
export { guideProposals } from "./guide.ts";
export { ENFORCED, enforcementGaps } from "./rules.ts";
export { DECLINE_REASONS, buildAcceptProposal, buildDeclineProposals, buildRefineProposals, buildRequestProposals, brandCondition, capabilityChecks, checkSuccessor, intentTerms, downstreamKey, type BridgeCommand, type PostCondition, type RefineInput, type RequestBuild } from "./requests.ts";
export { acceptanceBindingIssues, classifyTaskTerminal, readBackBindingIssues, type TaskTerminal } from "./semantics.ts";
export { codeFor, compatibilityReport, type AuthoritativeCall, type CodedReason, type CompatibilityReport, type CompatOptions, type Decision, type Guarantee, type Operation } from "./compat.ts";
