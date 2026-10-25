// Offline validation against a pinned AdCP schema tree. Tooling for tests and the dry run: it reads a local
// directory and never fetches. The projection functions do not import it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/** Compile `rootId` (e.g. "/schemas/core/canonical-proposal.json") with every schema in `schemaDir` registered by $id. */
export function loadValidator(schemaDir: string, rootId = "/schemas/core/canonical-proposal.json"): ValidateFunction {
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
  const v = ajv.getSchema(rootId);
  if (!v) throw new Error(`schema ${rootId} not found under ${schemaDir}`);
  return v;
}

export function validationErrors(validate: ValidateFunction, value: unknown): string[] {
  return validate(value) ? [] : (validate.errors ?? []).map((e: ErrorObject) => `${e.instancePath || "/"}: ${e.message ?? e.keyword}`);
}
