// Offline validation against a pinned AdCP schema tree. Tooling for tests, the binding and the dry run: it reads a
// local directory and never fetches. The projection functions do not import it.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import addFormatsModule from "ajv-formats";

const addFormats = addFormatsModule as unknown as (ajv: Ajv) => Ajv;

function* jsonFiles(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* jsonFiles(p);
    else if (e.name.endsWith(".json")) yield p;
  }
}

export interface SchemaSet {
  validator(id: string): ValidateFunction;
}

const sets = new Map<string, SchemaSet>();

/** Every schema in `schemaDir`, registered by $id once and cached per directory. */
export function schemaSet(schemaDir: string): SchemaSet {
  const key = resolve(schemaDir);
  const cached = sets.get(key);
  if (cached) return cached;
  // AdCP schemas are draft-07 with x-* annotations; strict mode would reject those annotations.
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: true });
  addFormats(ajv);
  for (const f of jsonFiles(schemaDir)) {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    const id = (doc as { $id?: unknown })?.$id;
    if (typeof id === "string" && !ajv.getSchema(id)) ajv.addSchema(doc as object, id);
  }
  const set: SchemaSet = {
    validator(id) {
      const v = ajv.getSchema(id);
      if (!v) throw new Error(`schema ${id} not found under ${schemaDir}`);
      return v;
    },
  };
  sets.set(key, set);
  return set;
}

/** Compile `rootId` (e.g. "/schemas/core/canonical-proposal.json") from the cached schema set for `schemaDir`. */
export function loadValidator(schemaDir: string, rootId = "/schemas/core/canonical-proposal.json"): ValidateFunction {
  return schemaSet(schemaDir).validator(rootId);
}

export function validationErrors(validate: ValidateFunction, value: unknown): string[] {
  return validate(value) ? [] : (validate.errors ?? []).map((e: ErrorObject) => `${e.instancePath || "/"}: ${e.message ?? e.keyword}`);
}

/** AdCP validation issues (calling guide): RFC 6901 pointer, Ajv keyword, message. */
export function validationIssues(validate: ValidateFunction, value: unknown): { pointer: string; keyword: string; message: string }[] {
  return validate(value) ? [] : (validate.errors ?? []).map((e: ErrorObject) => {
    const missing = e.keyword === "required" ? `/${String((e.params as { missingProperty?: string }).missingProperty)}` : "";
    return { pointer: (e.instancePath || "") + missing || "/", keyword: e.keyword, message: e.message ?? e.keyword };
  });
}

/** Legacy `field`: the first pointer as JSONPath-lite (`/refinements/0/criteria` -> `refinements[0].criteria`). */
export function jsonPathLite(pointer: string): string {
  return pointer.split("/").filter(Boolean).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((acc, part) => (/^\d+$/.test(part) ? `${acc}[${part}]` : acc ? `${acc}.${part}` : part), "");
}
