// Runs the test suite in two passes. Light files run in parallel; files that open PGlite stores (WASM PostgreSQL) run
// one at a time, because several of them at once saturated the machine and pushed seller calls past the bridge's
// 10 s dispatch timeout (the open load flake). Races inside a test (the R2-03/R3-02/R3-03 barriers) are unaffected:
// their concurrency is within one file. Exit code is non-zero if either pass fails.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HEAVY = /PgStore|durable: true|setup\(true|\{ durable|data_dir|runScenarios/;

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".test.ts")) files.push(relative(ROOT, p).replaceAll("\\", "/"));
  }
})(join(ROOT, "tests"));
files.sort();
const heavy = files.filter((f) => HEAVY.test(readFileSync(join(ROOT, f), "utf8")));
const light = files.filter((f) => !heavy.includes(f));

const pass = (label, args) => {
  console.log(`\n# ${label}: ${args.filter((a) => a.endsWith(".ts")).length} files`);
  return spawnSync(process.execPath, ["--test", ...args], { cwd: ROOT, stdio: "inherit" }).status === 0;
};
const a = pass("parallel pass", light);
const b = pass("serial pass (PGlite suites, --test-concurrency=1)", ["--test-concurrency=1", ...heavy]);
process.exit(a && b ? 0 : 1);
