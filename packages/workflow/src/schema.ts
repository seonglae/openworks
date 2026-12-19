import type { JsonSchema, JsonValue } from "./types.ts";

function equal(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  if (Array.isArray(b)) return false;
  // JSON object member order is not significant, including inside an enum.
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}

export function schemaError(schema: JsonSchema, value: JsonValue, path = "output"): string | undefined {
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (schema.type && schema.type !== type && !(schema.type === "integer" && Number.isInteger(value))) {
    return `${path}: expected ${schema.type}, received ${type}`;
  }
  if (schema.enum && !schema.enum.some((entry) => equal(entry, value))) return `${path}: value outside enum`;
  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) {
      const error = schemaError(schema.items, item, `${path}[${index}]`);
      if (error) return error;
    }
  } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) return `${path}.${key}: required field missing`;
    }
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      if (!Object.hasOwn(value, key)) continue;
      const error = schemaError(field, value[key], `${path}.${key}`);
      if (error) return error;
    }
  }
}

// Unknown adapter outputs can only be checked when they arrive.
export function allowsPath(schema: JsonSchema | undefined, parts: string[]): boolean {
  for (const part of parts) {
    if (!part) return false;
    if (!schema) continue;
    if (schema.type === "array") {
      if (!/^(0|[1-9]\d*)$/.test(part)) return false;
      schema = schema.items;
    } else {
      if (schema.type && schema.type !== "object") return false;
      if (schema.properties && !Object.hasOwn(schema.properties, part)) return false;
      schema = schema.properties?.[part];
    }
  }
  return true;
}
