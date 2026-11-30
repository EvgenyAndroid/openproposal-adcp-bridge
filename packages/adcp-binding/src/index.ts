// AdCP 3.2 over MCP: schema-validated tools on the real MCP Streamable HTTP transport, and a client that reads typed
// structuredContent (calling guide: "Read structuredContent for the typed response"). Transport only: business
// semantics live in the handlers. Every request and response is validated against the pinned 3.2.12 schemas.
import { createServer, type IncomingMessage, type RequestListener, type Server as HttpServer, type ServerResponse } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { jsonPathLite, schemaSet, validationIssues, type SchemaSet } from "@nfa-op-adcp/core/adcp-schema";

export const ADCP_WIRE_VERSION = "3.2";

/** Tool name -> pinned 3.2.12 request and response schema ids. */
export const TOOL_SCHEMAS: Record<string, { request: string; response: string }> = {
  get_adcp_capabilities: { request: "/schemas/protocol/get-adcp-capabilities-request.json", response: "/schemas/protocol/get-adcp-capabilities-response.json" },
  request_proposals: { request: "/schemas/media-buy/request-proposals-request.json", response: "/schemas/media-buy/request-proposals-response.json" },
  refine_proposals: { request: "/schemas/media-buy/refine-proposals-request.json", response: "/schemas/media-buy/refine-proposals-response.json" },
  accept_proposal: { request: "/schemas/media-buy/accept-proposal-request.json", response: "/schemas/media-buy/accept-proposal-response.json" },
  decline_proposals: { request: "/schemas/media-buy/decline-proposals-request.json", response: "/schemas/media-buy/decline-proposals-response.json" },
  get_task_status: { request: "/schemas/protocol/get-task-status-request.json", response: "/schemas/protocol/get-task-status-response.json" },
  get_media_buys: { request: "/schemas/media-buy/get-media-buys-request.json", response: "/schemas/media-buy/get-media-buys-response.json" },
  get_products: { request: "/schemas/media-buy/get-products-request.json", response: "/schemas/media-buy/get-products-response.json" },
};
const ENVELOPE = "/schemas/core/protocol-envelope.json";

export type AdcpBody = Record<string, unknown>;
export interface CallContext {
  /** Authenticated principal for this request (from the bearer token). */
  principal: string;
  tool: string;
}
export type ToolHandler = (args: AdcpBody, ctx: CallContext) => Promise<AdcpBody> | AdcpBody;

/** A 3.2 producer error: always carries `recovery` (error-handling.mdx, Level 2). */
export function adcpError(code: string, message: string, recovery: "transient" | "correctable" | "terminal", extra: AdcpBody = {}): AdcpBody {
  const err = { code, message, recovery, ...extra };
  return { status: "failed", adcp_error: err, errors: [err] };
}

export interface ServerOptions {
  name: string;
  version: string;
  schemaDir: string;
  tools: Record<string, { description: string; handler: ToolHandler }>;
  /** Bearer token -> principal. Tokens are generated at startup; none is stored in the repository. */
  tokens: Map<string, string>;
  /** Records every validated call, for transcripts. */
  onCall?: (entry: { tool: string; principal: string; request: AdcpBody; response: AdcpBody }) => void;
}

function readBody(req: IncomingMessage, limit = 1024 * 1024): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("request too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function mcpServerFor(opts: ServerOptions, schemas: SchemaSet, principal: string): Server {
  const server = new Server({ name: opts.name, version: opts.version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(opts.tools).map(([name, t]) => ({
      name,
      description: `${t.description} Arguments are validated against AdCP 3.2.12 ${TOOL_SCHEMAS[name]?.request ?? "?"}.`,
      inputSchema: { type: "object" as const, additionalProperties: true },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    const tool = opts.tools[name];
    const ids = TOOL_SCHEMAS[name];
    const args = (req.params.arguments ?? {}) as AdcpBody;
    let body: AdcpBody;
    if (!tool || !ids) {
      body = adcpError("UNSUPPORTED_FEATURE", `Tool ${name} is not implemented by this agent.`, "correctable");
    } else {
      const issues = validationIssues(schemas.validator(ids.request), args);
      // N-11 / D-02: a different major is VERSION_UNSUPPORTED; a higher 3.x release is served as 3.2 (downshift).
      const majors = [args.adcp_version === undefined ? undefined : Number(String(args.adcp_version).split(".")[0]), args.adcp_major_version as number | undefined]
        .filter((m): m is number => m !== undefined);
      if (majors.some((m) => m !== 3)) {
        body = adcpError("VERSION_UNSUPPORTED", "This agent serves AdCP major version 3 only (release 3.2).", "correctable", { details: { supported_major_versions: [3], served_release: ADCP_WIRE_VERSION } });
      } else if (issues.length) {
        body = adcpError("VALIDATION_ERROR", "Request does not match the AdCP 3.2.12 schema.", "correctable", { field: jsonPathLite(issues[0]!.pointer), issues });
      } else {
        body = await tool.handler(args, { principal, tool: name });
      }
      // A producer bug must never reach the wire as a valid-looking response.
      const isError = body.status === "failed" && "adcp_error" in body;
      const responseIssues = validationIssues(schemas.validator(isError ? ENVELOPE : ids.response), body);
      if (responseIssues.length) {
        body = adcpError("SERVICE_UNAVAILABLE", `Agent produced a response that fails ${isError ? ENVELOPE : ids.response}.`, "transient", { details: { issues: responseIssues.slice(0, 10) } });
      }
    }
    opts.onCall?.({ tool: name, principal, request: args, response: body });
    return {
      content: [{ type: "text" as const, text: JSON.stringify(body) }],
      structuredContent: body,
      isError: body.status === "failed",
    };
  });
  return server;
}

/**
 * D-59: options for every HTTP server the bridge starts. Node advertises `Keep-Alive: timeout=5` and closes an idle socket
 * after keepAliveTimeout + keepAliveTimeoutBuffer (5 s + 1 s by default), measured from when it wrote the last response.
 * undici stops reusing a socket about 3 s after it READ that response. A stall between the write and the read (the MCP
 * client's unawaited SSE GET, answered 405 just as a heavy first call starts) moves the client's window past the server's
 * timeout, and the server closes the socket under the next request: `fetch failed (cause: ECONNRESET)`. A 30 s buffer
 * keeps the advertised 5 s while tolerating about 32 s of skew instead of about 3 s.
 */
export const HTTP_SERVER_OPTIONS = { keepAliveTimeoutBuffer: 30_000 } as const;

/**
 * KA-01: Node added `keepAliveTimeoutBuffer` in 22.19 and 24.6; older runtimes ignore it silently. A server that would
 * run without it is refused at start. There is no fallback: a longer keepAliveTimeout also lengthens the advertised hint,
 * and the client's window with it.
 */
export function assertKeepAliveBuffer(http: HttpServer): void {
  if (http.keepAliveTimeoutBuffer !== HTTP_SERVER_OPTIONS.keepAliveTimeoutBuffer) {
    throw new Error(`Node ${process.version} ignores keepAliveTimeoutBuffer (D-59); the bridge needs Node ^22.19.0 or >=24.6.0`);
  }
}

/** Every HTTP server the bridge starts: HTTP_SERVER_OPTIONS, checked to have taken effect (D-59, KA-01). */
export function createHttpServer(handler: RequestListener): HttpServer {
  const http = createServer(HTTP_SERVER_OPTIONS, handler);
  assertKeepAliveBuffer(http);
  return http;
}

/** Start an AdCP MCP server on 127.0.0.1. Stateless Streamable HTTP with JSON responses at POST /mcp. */
export async function startAdcpMcpServer(opts: ServerOptions, port = 0): Promise<{ url: string; http: HttpServer; close: () => Promise<void> }> {
  const schemas = schemaSet(opts.schemaDir);
  const http = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== "/mcp" || req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" }).end(JSON.stringify({ error: "POST /mcp only" }));
      return;
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const principal = token ? opts.tokens.get(token) : undefined;
    if (!principal) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" }).end(JSON.stringify({ error: "unauthenticated" }));
      return;
    }
    let parsed: unknown;
    try {
      parsed = await readBody(req);
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid request body" }));
      return;
    }
    const server = mcpServerFor(opts, schemas, principal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsed);
  });
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const addr = http.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}/mcp`;
  return { url, http, close: () => new Promise((r) => http.close(() => r())) };
}

export interface WireEntry {
  tool: string;
  request: AdcpBody;
  response: AdcpBody;
  response_schema_valid: boolean;
  /** The MCP envelope's isError marker, kept as evidence (R8-05). */
  mcp_is_error?: boolean;
  /** D-68: the release the seller answered in, when it is above the release the request pinned. */
  served_adcp_version?: string;
}

/** D-68: true when a response's `adcp_version` names a higher major.minor release than the request pinned. */
export function servedAbove(pinned: unknown, served: unknown): boolean {
  const rel = (v: unknown) => (typeof v === "string" ? v.split(".").slice(0, 2).map((x) => Number.parseInt(x, 10)) : undefined);
  const p = rel(pinned), s = rel(served);
  if (!p || !s || p.some(Number.isNaN) || s.some(Number.isNaN)) return false;
  return s[0]! > p[0]! || (s[0] === p[0] && s[1]! > p[1]!);
}

/**
 * Keep the transport's underlying cause: undici reports only "fetch failed" and hides the socket error in `cause`.
 * Diagnostics for the intermittent local flake (D-53), for setup and tools/list as well as tool calls.
 */
function withCause(phase: string, e: unknown): Error {
  const c = (e as { cause?: { code?: string; message?: string } }).cause;
  return new Error(`${phase}: ${(e as Error).message}${c ? ` (cause: ${c.code ?? ""}${c.code && c.message ? " " : ""}${c.message ?? ""})` : ""}`, { cause: e });
}

/** A response that fails the pinned 3.2.12 schema. Recorded in the transcript, never returned as data (R2-01). */
export class InvalidResponseError extends Error {}
/** A request that fails the pinned 3.2.12 request schema. Refused before sending: nothing reaches the seller. */
export class InvalidRequestError extends Error {}

/**
 * An AdCP MCP client: real tools/call over Streamable HTTP; returns structuredContent, validated client-side too.
 * Strict by default: a schema-invalid request throws InvalidRequestError before it is sent, and a schema-invalid
 * response throws InvalidResponseError, so no caller can act on it. A caller that must send or report invalid
 * messages rather than act on them (the qualification runner) passes `{ strict: false }`.
 */
export class AdcpClient {
  private client: Client | undefined;
  private readonly schemas: SchemaSet;
  readonly url: string;
  private readonly token: string;
  readonly transcript: WireEntry[] = [];

  private readonly strict: boolean;

  constructor(url: string, token: string, schemaDir: string, opts: { strict?: boolean } = {}) {
    this.url = url;
    this.token = token;
    this.schemas = schemaSet(schemaDir);
    this.strict = opts.strict ?? true;
  }

  async connect(): Promise<this> {
    const transport = new StreamableHTTPClientTransport(new URL(this.url), { requestInit: { headers: { authorization: `Bearer ${this.token}` } } });
    this.client = new Client({ name: "nfa-op-adcp-bridge", version: "0.1.0" });
    try {
      await this.client.connect(transport);
    } catch (e) {
      throw withCause("connect", e);
    }
    return this;
  }

  async tools(): Promise<string[]> {
    if (!this.client) throw new Error("not connected");
    try {
      return (await this.client.listTools()).tools.map((t) => t.name).sort();
    } catch (e) {
      throw withCause("tools/list", e);
    }
  }

  async call(tool: string, args: AdcpBody): Promise<AdcpBody> {
    if (!this.client) throw new Error("not connected");
    const ids = TOOL_SCHEMAS[tool];
    if (this.strict) {
      const issues = ids ? validationIssues(this.schemas.validator(ids.request), args) : [{ pointer: "", message: "unknown tool" }];
      if (issues.length) throw new InvalidRequestError(`${tool} request fails the AdCP 3.2.12 schema; not sent: ${issues.slice(0, 3).map((i) => `${i.pointer || "/"} ${i.message}`).join("; ")}`);
    }
    let res;
    try {
      res = await this.client.callTool({ name: tool, arguments: args });
    } catch (e) {
      throw withCause(tool, e);
    }
    const body = (res.structuredContent ?? {}) as AdcpBody;
    const isError = body.status === "failed" && "adcp_error" in body;
    const envelopeError = res.isError === true;
    // R8-05: the MCP error marker is read before success extraction. An error envelope must carry a typed AdCP
    // error, and a typed error must be marked; a contradictory pair is not a valid answer either way.
    let valid = envelopeError === isError && (ids ? validationIssues(this.schemas.validator(isError ? ENVELOPE : ids.response), body).length === 0 : false);
    // R8-01: a polled terminal result is validated against the originating task's own response schema.
    if (valid && tool === "get_task_status" && body.result !== undefined) {
      const resultIds = TOOL_SCHEMAS[String(body.task_type)];
      const result = body.result as AdcpBody;
      const resultIsError = result.status === "failed" && "adcp_error" in result;
      valid = !!resultIds && validationIssues(this.schemas.validator(resultIsError ? ENVELOPE : resultIds.response), result).length === 0;
    }
    // D-68: a seller may downshift below the release a request pins, never answer above it. A 3.3 answer to a 3.2 request
    // is not the 3.2 contract, so it is not acted on, however the open 3.2.12 schema scores it.
    const above = servedAbove(args.adcp_version, body.adcp_version);
    if (above) valid = false;
    this.transcript.push({ tool, request: args, response: body, response_schema_valid: valid, ...(envelopeError ? { mcp_is_error: true } : {}), ...(above ? { served_adcp_version: String(body.adcp_version) } : {}) });
    if (this.strict && above) throw new InvalidResponseError(`${tool} response was served as AdCP ${String(body.adcp_version)} to a ${String(args.adcp_version)} request; it is not acted on (D-68)`);
    if (this.strict && !valid) throw new InvalidResponseError(`${tool} response fails the AdCP 3.2.12 schema; it is not acted on`);
    return body;
  }

  async close(): Promise<void> {
    await this.client?.close();
  }
}
