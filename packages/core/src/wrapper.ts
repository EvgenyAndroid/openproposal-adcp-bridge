// Structural validation of the private wrapper (D-04) against the profile's bundled JSON Schema. Pure: the schema
// ships with @nfa-op-adcp/profile; nothing is read from disk or fetched.
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { wrapperSchema, wrapperSchemaV02 } from "@nfa-op-adcp/profile";
import { isDec } from "./primitives.ts";
import type { BlockingReason } from "./report.ts";

// Strict, except union types, which the draft itself uses (e.g. `specifications: String/Object`).
const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true });
const validateV01 = ajv.compile(wrapperSchema as object);
const validateV02 = ajv.compile(wrapperSchemaV02 as object);

/** JSON view for schema checks: exact decimals become numbers (type only; exactness is enforced by the core, D-05). */
function schemaView(v: unknown): unknown {
  if (isDec(v)) return Number(v.text);
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(schemaView);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, schemaView(x)]));
  return v;
}

function describe(e: ErrorObject): string {
  if (e.keyword === "additionalProperties") return `unknown wrapper key \`${String((e.params as { additionalProperty?: string }).additionalProperty)}\``;
  if (e.keyword === "enum") return `must be one of ${JSON.stringify((e.params as { allowedValues?: unknown }).allowedValues)}`;
  if (e.keyword === "const") return `must be ${JSON.stringify((e.params as { allowedValue?: unknown }).allowedValue)}`;
  return e.message ?? e.keyword;
}

/** Schema violations as blocking reasons with RFC 6901 pointers into the wrapper. */
export const validateWrapper = (wrapper: unknown): BlockingReason[] => violations(validateV01, wrapper);
export const validateWrapperV02 = (wrapper: unknown): BlockingReason[] => violations(validateV02, wrapper);

function violations(validate: ValidateFunction, wrapper: unknown): BlockingReason[] {
  if (validate(schemaView(wrapper))) return [];
  return (validate.errors ?? []).map((e) => {
    const missing = e.keyword === "required" ? `/${String((e.params as { missingProperty?: string }).missingProperty)}` : "";
    return { rule: "D-04", pointer: (e.instancePath || "") + missing || "/", reason: `Wrapper schema: ${describe(e)}.` };
  });
}
