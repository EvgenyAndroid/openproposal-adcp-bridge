// Extract every digested CanonicalProposal from an AdCP guide's ```json blocks (upstream examples as test inputs).

export function guideProposals(mdx: string): { line: number; proposal: Record<string, unknown> }[] {
  const found: { line: number; proposal: Record<string, unknown> }[] = [];
  for (const m of mdx.replace(/\r\n/g, "\n").matchAll(/```json\n([\s\S]*?)\n```/g)) {
    let doc: unknown;
    try {
      doc = JSON.parse(m[1] ?? "");
    } catch {
      continue;
    }
    const line = mdx.replace(/\r\n/g, "\n").slice(0, m.index).split("\n").length + 1;
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (o && typeof o === "object") {
        const r = o as Record<string, unknown>;
        if ("commercial_terms" in r && "terms_digest" in r && "proposal_status" in r) found.push({ line, proposal: r });
        Object.values(r).forEach(walk);
      }
    };
    walk(doc);
  }
  return found;
}
