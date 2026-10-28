// Inspector server: 127.0.0.1 only. GET / serves the page; GET /api/scenarios returns the latest live run;
// POST /api/run runs every scenario again over fresh local environments.
import { createServer, type Server } from "node:http";
import { HTTP_SERVER_OPTIONS } from "@nfa-op-adcp/adcp-binding";
import { PAGE } from "./page.ts";
import { runScenarios, type Run } from "./scenarios.ts";

export async function startInspector(port = 0): Promise<{ url: string; http: Server; close: () => Promise<void> }> {
  let latest: Run = await runScenarios();
  let running: Promise<Run> | null = null;
  const http = createServer(HTTP_SERVER_OPTIONS, async (req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const headers = { "content-type": "application/json", "cache-control": "no-store" };
    if (req.method === "GET" && path === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'", "cache-control": "no-store" }).end(PAGE);
    } else if (req.method === "GET" && path === "/api/scenarios") {
      res.writeHead(200, headers).end(JSON.stringify(latest));
    } else if (req.method === "POST" && path === "/api/run") {
      running ??= runScenarios().finally(() => { running = null; });
      latest = await running;
      res.writeHead(200, headers).end(JSON.stringify(latest));
    } else {
      res.writeHead(404, headers).end(JSON.stringify({ error: "not found" }));
    }
  });
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const addr = http.address();
  return { url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}/`, http, close: () => new Promise((r) => http.close(() => r())) };
}
