// PROTOTYPE. A buyer's agent for an AAMP 3.0 store (IAB Tech Lab working draft, not reviewed or agreed by its task
// force). Core calls, hold and release only, over HTTP. Every call is signed with a Buyer Passport (RFC 9421, Ed25519).
import { createHash, createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { parseOpYaml } from "@nfa-op-adcp/core";

const b64url = (b: Buffer) => b.toString("base64url");

/** Headers for one request: the proof, the body's digest and the agent's signature over both. Never reused. */
export function passportHeaders(key: KeyObject, proof: string, method: string, url: string, body: string, nowSeconds: number): Record<string, string> {
  const x = createPublicKey(key).export({ format: "jwk" }).x!;
  const keyid = b64url(createHash("sha256").update(JSON.stringify({ crv: "Ed25519", kty: "OKP", x })).digest());
  const headers: Record<string, string> = { "buyer-passport": proof, ...(body ? { "content-digest": `sha-256=:${createHash("sha256").update(body).digest("base64")}:` } : {}) };
  const covered: [string, string][] = [["@method", method], ["@target-uri", url], ...Object.entries(headers)];
  const params = `(${covered.map(([k]) => `"${k}"`).join(" ")});created=${nowSeconds};expires=${nowSeconds + 300};nonce="${b64url(randomBytes(16))}";keyid="${keyid}";tag="buyer-passport"`;
  const base = [...covered.map(([k, v]) => `"${k}": ${v}`), `"@signature-params": ${params}`].join("\n");
  return { ...headers, "signature-input": `sig1=${params}`, signature: `sig1=:${sign(null, Buffer.from(base), key).toString("base64")}:` };
}

/** The store answered and said no. A transport failure is never this: its outcome is unknown. */
export class StoreRefusal extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, reason: string, message: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export interface AampClientConfig {
  /** The store's own address; discovery is read from it. */
  store: string;
  key: KeyObject;
  /** A current proof for the one client this agent buys for. */
  proof: () => string | Promise<string>;
  timeout_ms?: number;
  /** For a store that does not publish the AAMP discovery document yet: its `http` path and calls, as configured by the operator. */
  undiscovered?: { http: string; calls: string[] };
}
type Body = Record<string, unknown>;
const NEEDED = ["find_proposals", "get_proposal", "quote", "accept", "decline", "proposal_status"];

export class AampClient {
  private readonly cfg: AampClientConfig;
  private base = "";
  calls: string[] = [];
  constructor(cfg: AampClientConfig) { this.cfg = cfg; }

  async connect(): Promise<this> {
    const res = await fetch(new URL("/.well-known/openproposal", this.cfg.store), { redirect: "error", signal: AbortSignal.timeout(this.cfg.timeout_ms ?? 10_000) });
    let doc = (await res.json()) as Body;
    if (doc.aamp === undefined && this.cfg.undiscovered) doc = { aamp: "3.0", http: new URL(this.cfg.undiscovered.http, this.cfg.store).href, calls: this.cfg.undiscovered.calls };
    this.calls = (doc.calls ?? []) as string[];
    const missing = NEEDED.filter((c) => !this.calls.includes(c));
    if (!res.ok || doc.aamp !== "3.0" || missing.length || typeof doc.http !== "string") throw new Error(`Not an AAMP 3.0 store this client can use (version ${String(doc.aamp)}, missing ${missing.join(", ") || "nothing"}).`);
    // The proof is for this store alone: a discovery document may not send it to another origin.
    if (new URL(doc.http).origin !== new URL(this.cfg.store).origin) throw new Error("The store's `http` address is on another origin.");
    this.base = doc.http.replace(/\/$/, "");
    return this;
  }

  /** Numbers come back as exact decimals, as from any other OpenProposal source. */
  private async call(method: string, path: string, body?: Body): Promise<Body> {
    const url = this.base + path, text = body === undefined ? "" : JSON.stringify(body);
    const headers = passportHeaders(this.cfg.key, await this.cfg.proof(), method, url, text, Math.floor(Date.now() / 1000));
    const res = await fetch(url, { method, redirect: "error", headers: { ...headers, ...(text ? { "content-type": "application/json" } : {}) }, ...(text ? { body: text } : {}), signal: AbortSignal.timeout(this.cfg.timeout_ms ?? 10_000) });
    const answer = await res.text();
    if (res.status >= 500) throw new Error(`The store answered ${res.status}.`);
    if (!res.ok) {
      const e = JSON.parse(answer) as { error?: string; message?: string; reason?: string; details?: { reason?: string } };
      throw new StoreRefusal(res.status, e.details?.reason ?? e.reason ?? e.error ?? "other", String(e.message ?? "refused"));
    }
    return parseOpYaml(answer) as Body;
  }

  private at = (id: string, rest = "") => `/proposals/${encodeURIComponent(id)}${rest}`;
  find = async () => ((await this.call("GET", "/proposals")).proposals ?? []) as Body[];
  get = (id: string) => this.call("GET", this.at(id));
  quote = (id: string, body: Body) => this.call("POST", this.at(id, "/quote"), body);
  hold = (id: string, body: Body) => this.call("POST", this.at(id, "/hold"), body);
  release = (id: string) => this.call("POST", this.at(id, "/hold/release"), {});
  accept = (id: string, body: Body) => this.call("POST", this.at(id, "/accept"), body);
  decline = (id: string, reason: string) => this.call("POST", this.at(id, "/decline"), { reason });
  status = (id: string) => this.call("GET", this.at(id, "/status"));
}
