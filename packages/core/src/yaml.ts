// Parse an OpenProposal YAML artifact with exact numbers. YAML 1.2 core schema: dates stay strings,
// so date-only values remain visible to the instant rule (D-10).
import { isMap, isScalar, isSeq, parseDocument, type Node } from "yaml";
import { parseDec } from "./primitives.ts";

export function parseOpYaml(text: string): unknown {
  const doc = parseDocument(text, { keepSourceTokens: true });
  if (doc.errors.length) throw new SyntaxError(doc.errors.map((e) => e.message).join("; "));
  return convert(doc.contents);
}

function convert(node: Node | null | undefined | unknown): unknown {
  if (node == null) return null;
  if (isMap(node)) {
    const out: Record<string, unknown> = {};
    for (const pair of node.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      out[key] = convert(pair.value);
    }
    return out;
  }
  if (isSeq(node)) return node.items.map(convert);
  if (isScalar(node)) {
    if (typeof node.value === "number") {
      const source = (node.srcToken as { source?: string } | undefined)?.source;
      if (source === undefined) throw new Error("numeric scalar without source text");
      return parseDec(source.replace(/^\+/, ""));
    }
    return node.value;
  }
  throw new TypeError("unsupported YAML node");
}
