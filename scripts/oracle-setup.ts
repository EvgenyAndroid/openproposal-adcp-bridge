// Sets up the upstream AdCP 3.2.7 training-agent proposal policy as an independent local oracle (evidence level
// upstream_local). Everything lands in .oracle/ (gitignored), isolated from the workspace:
//   - the SDK version the pinned upstream commit locks, installed with --ignore-scripts and --before (no package
//     resolved newer than two weeks before setup was written);
//   - two upstream files copied from reference_sources/adcp-3-2 after a SHA-256 check against the pinned commit.
// The upstream code is run, never trusted: it only produces data that our checks compare against.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OUT = join(ROOT, ".oracle");
const SRC = join(ROOT, "reference_sources", "adcp-3-2", "server", "src", "training-agent");
/** AdCP commit 8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e (v3.2.7), root package.json and package-lock.json. */
const DEPENDENCIES = { "@adcp/sdk": "14.0.0-rc.53", zod: "4.6.5", "@modelcontextprotocol/sdk": "1.30.0" };
const BEFORE = "2026-10-11";
const FILES: Record<string, string> = {
  "proposal-negotiation-profiles.ts": "5c35b4f254cbd7643880246e6833b0c8601e11f775d4ed504e393aa6689958b0",
  "frequency-caps.ts": "ce719f0632f049c07b8cea3a0b0ffa512b8ae63e3ec3aff18d247d52fe5d2617",
};

mkdirSync(join(OUT, "upstream"), { recursive: true });
writeFileSync(join(OUT, "package.json"), JSON.stringify({ name: "nfa-op-adcp-oracle", private: true, type: "module", dependencies: DEPENDENCIES }, null, 2) + "\n");
for (const [name, sha] of Object.entries(FILES)) {
  const bytes = readFileSync(join(SRC, name));
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== sha) throw new Error(`${name}: sha256 ${got} does not match the pinned ${sha}; refusing to copy`);
  // The one edit: Node type stripping resolves the literal specifier, so the .js import of a sibling becomes .ts.
  const text = bytes.toString("utf8").replace('from "./frequency-caps.js"', 'from "./frequency-caps.ts"');
  writeFileSync(join(OUT, "upstream", name), text);
}
writeFileSync(join(OUT, "upstream", "SOURCE.json"), JSON.stringify({ repository: "adcontextprotocol/adcp", commit: "8d1d3244b2ef33e1aeb6cfc0d332dbd79125955e", path: "server/src/training-agent", files: FILES, edits: ["./frequency-caps.js -> ./frequency-caps.ts"] }, null, 2) + "\n");
const npm = spawnSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", `--before=${BEFORE}`], { cwd: OUT, stdio: "inherit", shell: process.platform === "win32" });
if (npm.status !== 0) throw new Error("npm install failed");
console.log(`oracle ready in ${OUT}`);
