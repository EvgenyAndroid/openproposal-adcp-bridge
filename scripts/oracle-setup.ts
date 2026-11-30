// Sets up the upstream AdCP 3.2.12 training-agent proposal policy as an independent local oracle (evidence level
// upstream_local). Everything lands in .oracle/ (gitignored), isolated from the workspace:
//   - the dependency tree pinned in scripts/oracle/package-lock.json (the SDK version the pinned upstream commit
//     locks, its peers, and every transitive package with its integrity hash), installed with `npm ci --ignore-scripts`;
//   - two upstream files copied from reference_sources/adcp-3-2 after a SHA-256 check against the pinned commit.
// Then every import the oracle tests need is resolved and loaded. Only a fully verified setup writes
// .oracle/VERIFIED.json; the tests fail (not skip) on a setup that exists but did not verify (R2-12).
// The upstream code is run, never trusted: it only produces data that our checks compare against.
//
// `--refresh-lock` re-resolves the tree with `npm install --before=<date>` and rewrites the committed lockfile. That
// is a dependency change: record it in docs/DECISIONS.md with its reason.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OUT = join(ROOT, ".oracle");
const PINS = join(ROOT, "scripts", "oracle");
const SRC = join(ROOT, "reference_sources", "adcp-3-2", "server", "src", "training-agent");
/** Cut-off for --refresh-lock: nothing resolved newer than two weeks before the oracle was introduced. */
const BEFORE = "2026-10-11";
const FILES: Record<string, string> = {
  "proposal-negotiation-profiles.ts": "5c35b4f254cbd7643880246e6833b0c8601e11f775d4ed504e393aa6689958b0",
  "frequency-caps.ts": "ce719f0632f049c07b8cea3a0b0ffa512b8ae63e3ec3aff18d247d52fe5d2617",
};
/** Every module the oracle tests import, directly or through the upstream policy file. */
const IMPORTS = ["@adcp/sdk", "@adcp/sdk/server", "zod", "zod/v3", "@modelcontextprotocol/sdk/server/index.js", "./upstream/proposal-negotiation-profiles.ts"];

const fail = (msg: string): never => {
  rmSync(join(OUT, "VERIFIED.json"), { force: true });
  console.error(`oracle setup FAILED: ${msg}`);
  process.exit(1);
};
const run = (args: string[]) => spawnSync("npm", args, { cwd: OUT, stdio: "inherit", shell: process.platform === "win32" }).status === 0;

if (!existsSync(SRC)) fail(`missing ${SRC}: fetch the AdCP 3.2.12 checkout first (README, Testing step 1)`);
rmSync(join(OUT, "VERIFIED.json"), { force: true });
mkdirSync(join(OUT, "upstream"), { recursive: true });
for (const [name, sha] of Object.entries(FILES)) {
  const bytes = readFileSync(join(SRC, name));
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== sha) fail(`${name}: sha256 ${got} does not match the pinned ${sha}; refusing to copy`);
  // The one edit: Node type stripping resolves the literal specifier, so the .js import of a sibling becomes .ts.
  writeFileSync(join(OUT, "upstream", name), bytes.toString("utf8").replace('from "./frequency-caps.js"', 'from "./frequency-caps.ts"'));
}
writeFileSync(join(OUT, "upstream", "SOURCE.json"), JSON.stringify({ repository: "adcontextprotocol/adcp", commit: "b3743fbb45931d78548614a9b5210016203f7f76", path: "server/src/training-agent", files: FILES, edits: ["./frequency-caps.js -> ./frequency-caps.ts"] }, null, 2) + "\n");

copyFileSync(join(PINS, "package.json"), join(OUT, "package.json"));
if (process.argv.includes("--refresh-lock")) {
  rmSync(join(OUT, "package-lock.json"), { force: true });
  if (!run(["install", "--ignore-scripts", "--no-audit", "--no-fund", `--before=${BEFORE}`])) fail("npm install failed");
  copyFileSync(join(OUT, "package-lock.json"), join(PINS, "package-lock.json"));
  console.log("Lockfile refreshed: record the change and its reason in docs/DECISIONS.md.");
} else {
  copyFileSync(join(PINS, "package-lock.json"), join(OUT, "package-lock.json"));
  // npm ci installs exactly the locked tree, checks every integrity hash and deletes any existing node_modules first.
  if (!run(["ci", "--ignore-scripts", "--no-audit", "--no-fund"])) fail("npm ci failed (the locked tree could not be installed exactly)");
}

// Verify: load every module the tests need, in the oracle directory, in a fresh process.
const probe = `for (const m of ${JSON.stringify(IMPORTS)}) { try { await import(m); } catch (e) { console.error(m + ": " + e.message); process.exit(1); } }`;
const check = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: OUT, encoding: "utf8" });
if (check.status !== 0) fail(`a required module does not load: ${(check.stderr || check.stdout).trim()}`);
const lock = JSON.parse(readFileSync(join(OUT, "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> };
const versions = Object.fromEntries(["@adcp/sdk", "zod", "@modelcontextprotocol/sdk"].map((p) => [p, lock.packages[`node_modules/${p}`]?.version]));
writeFileSync(join(OUT, "VERIFIED.json"), JSON.stringify({ verified_imports: IMPORTS, versions, lockfile_sha256: createHash("sha256").update(readFileSync(join(PINS, "package-lock.json"))).digest("hex") }, null, 2) + "\n");
console.log(`oracle ready and verified in ${OUT}: ${JSON.stringify(versions)}`);
