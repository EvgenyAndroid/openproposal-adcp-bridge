// Request observer for live sandbox runs, preloaded outside the script under test so the run's own code is unchanged:
//   OBSERVE_LOG=<file> node --import ./scripts/wire-observer.mjs scripts/sandbox-pair.ts
// Appends every request to the sandbox host (method, URL, body; never headers, so no bearer is recorded) and each HTTP
// status as JSON lines. It logs before fetch sends, so it counts client invocations (for example accept_proposal), not
// physical transmission or seller receipt. It keeps the original idempotency keys so an ambiguous acceptance can be
// reconciled with them. Status lines are not paired with requests.
import { appendFileSync } from "node:fs";
const LOG = process.env.OBSERVE_LOG;
const real = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const watched = url.startsWith("https://sandbox.sell.nofluffadvisory.com/");
  const body = typeof init.body === "string" ? init.body : null;
  if (watched) appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), method: init.method ?? "GET", url, body }) + "\n");
  const res = await real(input, init);
  if (watched) appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), status: res.status }) + "\n");
  return res;
};
