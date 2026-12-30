import { plainDashes } from "@openworks/core";

// Pass just the generated fields. Identifiers, input text and the context used
// to locate an edit belong to the source.
export function plain<T>(writing: T): T {
  if (typeof writing === "string") return plainDashes(writing) as T;
  if (Array.isArray(writing)) return writing.map(plain) as T;
  if (!writing || typeof writing !== "object") return writing;
  return Object.fromEntries(Object.entries(writing).map(([key, value]) => [key, plain(value)])) as T;
}
