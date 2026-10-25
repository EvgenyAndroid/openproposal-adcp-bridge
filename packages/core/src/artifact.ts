// Source artifact ingestion (CLAUDE_BUILD_PROMPT §4): keep the original bytes, content type, SHA-256, source
// protocol/version/commit, document id/revision and retrieval provenance, separate from the parsed values. Pure:
// the caller supplies bytes it already holds; nothing is fetched. Parsed values are never re-serialized into the
// artifact, and normalized bytes are never used in place of the original.
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { isInstant } from "./primitives.ts";
import type { BlockingReason } from "./report.ts";
import { parseOpYaml } from "./yaml.ts";

export const MAX_ARTIFACT_BYTES = 1024 * 1024;
const MAX_YAML_ALIASES = 32;

export interface ArtifactSource {
  protocol: "openproposal" | "adcp";
  /** e.g. "3.0-draft-1" or "3.2". */
  version: string;
  /** Spec or schema commit the artifact claims to follow, if known. */
  commit?: string;
  document_id?: string;
  revision?: string;
}

export interface IngestInput {
  bytes: Uint8Array;
  content_type: string;
  source: ArtifactSource;
  retrieved_at: string;
  /** Where the bytes came from, as recorded by the caller (a connector, upload or fixture path). */
  retrieved_from: string;
  /** The authenticated principal or endpoint that supplied them, if any. Absent means unauthenticated. */
  authenticated_source?: string;
}

export interface SourceArtifact {
  artifact_id: string;
  sha256: string;
  byte_length: number;
  content_type: string;
  media_type: "yaml" | "json";
  source: ArtifactSource;
  retrieved_at: string;
  retrieved_from: string;
  authenticated_source: string | null;
  /** A private copy of the original bytes. */
  readonly bytes: Uint8Array;
}

export type IngestResult =
  | { ok: true; artifact: SourceArtifact; parsed: unknown }
  | { ok: false; artifact_id: string | null; reasons: BlockingReason[] };

const MEDIA: Record<string, "yaml" | "json"> = {
  "application/yaml": "yaml", "application/x-yaml": "yaml", "text/yaml": "yaml", "application/json": "json",
};

function mediaType(contentType: string): "yaml" | "json" | undefined {
  const [type, ...params] = contentType.toLowerCase().split(";").map((s) => s.trim());
  const charset = params.find((p) => p.startsWith("charset="))?.slice("charset=".length);
  if (charset !== undefined && charset !== "utf-8") return undefined;
  return MEDIA[type ?? ""];
}

const reject = (artifactId: string | null, rule: string, reason: string): IngestResult => ({ ok: false, artifact_id: artifactId, reasons: [{ rule, pointer: "", reason }] });

export function ingestArtifact(input: IngestInput): IngestResult {
  const bytes = new Uint8Array(input.bytes); // private copy: later changes to the caller's buffer cannot alter the artifact
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const artifactId = `sha256:${sha256}`;
  if (bytes.byteLength > MAX_ARTIFACT_BYTES) return reject(artifactId, "ingest.size", `Artifact is ${bytes.byteLength} bytes; the limit is ${MAX_ARTIFACT_BYTES}.`);
  const media = mediaType(input.content_type);
  if (!media) return reject(artifactId, "ingest.content_type", `Unsupported content type \`${input.content_type}\`; only UTF-8 YAML or JSON is accepted.`);
  if (!isInstant(input.retrieved_at)) return reject(artifactId, "ingest.provenance", "retrieved_at must be an RFC 3339 instant with offset.");
  if (!input.retrieved_from) return reject(artifactId, "ingest.provenance", "retrieved_from is required.");
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return reject(artifactId, "ingest.encoding", "A UTF-8 byte-order mark is not accepted.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return reject(artifactId, "ingest.encoding", "Artifact is not valid UTF-8.");
  }
  if (input.source.protocol === "adcp" && media !== "json") return reject(artifactId, "ingest.content_type", "AdCP artifacts are JSON.");

  // Duplicate keys and alias expansion are refused for both media types; YAML 1.2 parses JSON, so one check covers both.
  const doc = parseDocument(text, { uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) return reject(artifactId, "ingest.parse", `Parse error: ${doc.errors[0]?.message ?? "unknown"}`);
  let parsed: unknown;
  try {
    doc.toJS({ maxAliasCount: MAX_YAML_ALIASES });
    // OpenProposal values keep exact decimals; AdCP numbers are IEEE-754 doubles by definition (JCS), so JSON.parse is exact for them.
    parsed = input.source.protocol === "openproposal" ? parseOpYaml(text) : JSON.parse(text);
  } catch (e) {
    return reject(artifactId, "ingest.parse", `Parse error: ${(e as Error).message}`);
  }
  const artifact: SourceArtifact = Object.freeze({
    artifact_id: artifactId, sha256, byte_length: bytes.byteLength, content_type: input.content_type, media_type: media,
    source: Object.freeze({ ...input.source }), retrieved_at: input.retrieved_at, retrieved_from: input.retrieved_from,
    authenticated_source: input.authenticated_source ?? null, bytes,
  });
  return { ok: true, artifact, parsed };
}

/** The provenance block a report carries. Never includes the bytes themselves. */
export function provenance(a: SourceArtifact) {
  return {
    artifact_id: a.artifact_id, sha256: a.sha256, byte_length: a.byte_length, content_type: a.content_type,
    protocol: a.source.protocol, version: a.source.version, commit: a.source.commit ?? null,
    document_id: a.source.document_id ?? null, revision: a.source.revision ?? null,
    retrieved_at: a.retrieved_at, retrieved_from: a.retrieved_from, authenticated_source: a.authenticated_source,
  };
}
