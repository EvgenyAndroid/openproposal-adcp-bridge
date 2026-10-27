// Exact decimals, RFC 8785 JCS, the AdCP terms digest and RFC 3339 instants. No binary-float arithmetic on money.
import { createHash } from "node:crypto";

/** An exact decimal from source text (YAML or the private wrapper). `text` keeps the source spelling, e.g. "24.00". */
export interface Dec {
  readonly kind: "dec";
  readonly coef: bigint;
  readonly scale: number;
  readonly text: string;
}

const DEC = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
// R8 numeric robustness: bounds checked before any BigInt is built. Every IEEE-754 double (up to 1.8e308, down to 4.9e-324,
// 17 significant digits) fits with room to spare; anything larger is refused, never expanded.
const MAX_DIGITS = 400, MAX_EXP = 400, MAX_SCALE = MAX_DIGITS + MAX_EXP;

export function parseDec(text: string): Dec {
  const m = DEC.exec(text);
  if (!m) throw new Error(`not a decimal literal: ${text}`);
  const [, sign = "", whole = "", frac = "", exp = "0"] = m;
  if (whole.length + frac.length > MAX_DIGITS || exp.length > 6 || Math.abs(Number(exp)) > MAX_EXP) {
    throw new RangeError(`decimal ${text.slice(0, 40)}${text.length > 40 ? "..." : ""} is outside the supported magnitude (at most ${MAX_DIGITS} digits, exponent within ±${MAX_EXP})`);
  }
  let coef = BigInt(sign + whole + frac);
  let scale = frac.length - Number(exp);
  if (scale < 0) {
    coef *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return Object.freeze({ kind: "dec", coef, scale, text });
}

export function isDec(v: unknown): v is Dec {
  return typeof v === "object" && v !== null && (v as { kind?: unknown }).kind === "dec";
}

export function dec(text: string): Dec {
  return parseDec(text);
}

function aligned(a: Dec, b: Dec): [bigint, bigint] {
  // R8 numeric robustness: a Dec not built by parseDec could carry any scale; the padding below is bounded either way.
  for (const d of [a, b]) if (!Number.isInteger(d.scale) || d.scale < 0 || d.scale > MAX_SCALE) throw new RangeError(`decimal scale ${d.scale} is outside the supported range`);
  const s = Math.max(a.scale, b.scale);
  return [a.coef * 10n ** BigInt(s - a.scale), b.coef * 10n ** BigInt(s - b.scale)];
}

export function cmp(a: Dec, b: Dec): -1 | 0 | 1 {
  const [x, y] = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export const decEq = (a: Dec, b: Dec): boolean => cmp(a, b) === 0;
export const isPositive = (a: Dec): boolean => a.coef > 0n;

/**
 * Normalize a permitted numeric input before validation: a decimal from source text, or an integer.
 * Booleans, binary floats and strings are not money (finding 8).
 */
export function money(v: unknown): Dec | undefined {
  if (isDec(v)) return v;
  if (typeof v === "bigint") return parseDec(v.toString());
  return undefined;
}

/**
 * D-05: a decimal goes on the AdCP wire as a JSON number only if the number JCS emits means exactly the
 * same value. ECMAScript's String(n) is the JCS number form.
 */
export function wireExact(d: Dec): boolean {
  const n = Number(d.text);
  return Number.isFinite(n) && decEq(parseDec(String(n)), d);
}

export function wireNumber(d: Dec): number {
  const n = Number(d.text);
  if (!Number.isFinite(n) || !decEq(parseDec(String(n)), d)) {
    throw new RangeError(`${d.text} does not survive JCS number serialization exactly`);
  }
  return n;
}

/** RFC 8785 JSON Canonicalization Scheme. */
export function jcs(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError("non-finite number");
    return String(value);
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    if (BigInt(n) !== value) throw new RangeError(`integer ${value} is not exactly representable as an IEEE-754 double`);
    return String(n);
  }
  if (isDec(value)) return String(wireNumber(value));
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (typeof value === "object") {
    // Default sort compares UTF-16 code units, as RFC 8785 §3.2.3 requires.
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  throw new TypeError(`cannot canonicalize ${typeof value}`);
}

/** AdCP terms_digest: sha256 + base64url SHA-256 of the JCS serialization of commercial_terms (N-01). */
export function termsDigest(commercialTerms: unknown): string {
  return "sha256:" + createHash("sha256").update(jcs(commercialTerms), "utf8").digest("base64url");
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** D-10: an RFC 3339 date-time with an explicit offset. Date-only values are not instants. */
export function isInstant(v: unknown): v is string {
  return typeof v === "string" && INSTANT.test(v) && !Number.isNaN(Date.parse(v));
}

/** Milliseconds since the epoch. Sub-millisecond digits are ignored, which no v0.1 clock relies on. */
export function ms(v: string): number {
  return Date.parse(v);
}

/** Report form of a value: decimals keep their source spelling; integer literals become JSON integers. */
export function plain(value: unknown): unknown {
  if (isDec(value)) {
    return /^-?\d+$/.test(value.text) && Number.isSafeInteger(Number(value.text)) ? Number(value.text) : value.text;
  }
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(plain);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}
