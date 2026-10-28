// D-59: the load flake (`fetch failed (cause: ECONNRESET read ECONNRESET)`), reproduced deterministically. The MCP
// client's unawaited SSE GET is answered 405; the shared event loop stalls between the server writing that response
// and the client reading it, so the client's 3 s idle window starts late. A call sent as the server's keep-alive timer
// expires is written onto the socket the server is closing. Evidence: local fixture; traced under load on Windows.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AdcpClient, HTTP_SERVER_OPTIONS, startAdcpMcpServer } from "@nfa-op-adcp/adcp-binding";
import { FixtureSeller } from "@nfa-op-adcp/fixture-seller";
import { CTX, NO_ADCP, SCHEMAS } from "../core/helpers.ts";

const busy = (ms: number) => { const end = Date.now() + ms; while (Date.now() < end); };

describe("D-59: a stall between a response's write and its read cannot reset the next request", { skip: NO_ADCP }, () => {
  it("a call sent 6 s after the SSE GET's 405, read 4 s late, reuses the socket and succeeds", async () => {
    assert.equal(HTTP_SERVER_OPTIONS.keepAliveTimeoutBuffer, 30_000);
    const seller = new FixtureSeller({ now: () => CTX.evaluated_at, accounts: { a: { account_id: "acct", brand_domain: "fixture-brand.example" } } });
    const srv = await startAdcpMcpServer({ name: "s", version: "0.1.0", schemaDir: SCHEMAS, tools: seller.tools(), tokens: new Map([["tok", "a"]]) });
    let client: AdcpClient | undefined;
    try {
      assert.equal(srv.http.keepAliveTimeoutBuffer, 30_000);
      let getPort = 0, wrote405 = 0, timedOut = false, postPort = 0;
      srv.http.on("connection", (s) => s.on("timeout", () => { if (s.remotePort === getPort) timedOut = true; }));
      const stalled = new Promise<void>((resolve) => srv.http.on("request", (req, res) => {
        if (req.method === "POST") postPort = req.socket.remotePort!;
        if (req.method !== "GET") return;
        getPort = req.socket.remotePort!;
        // The 405 is written; the loop then stalls before the client reads it (a heavy handler, under load).
        res.on("finish", () => { wrote405 = Date.now(); setImmediate(() => { busy(4000); resolve(); }); });
      }));
      client = await new AdcpClient(srv.url, "tok", SCHEMAS).connect();
      await stalled;
      // keepAliveTimeout + the default 1 s buffer after the 405: where the default server closes the socket.
      await new Promise((r) => setTimeout(r, Math.max(0, wrote405 + 6000 - Date.now())));
      const call = client.call("get_adcp_capabilities", {});
      setImmediate(() => busy(300)); // the request is written; the server reads it late, as under load
      const caps = await call;
      assert.equal(caps.status, "completed");
      assert.equal(postPort, getPort, "the call reused the socket the SSE GET was answered on");
      assert.equal(timedOut, false, "the server did not close that socket under the request");
    } finally { await client?.close(); await srv.close(); }
  });
});
