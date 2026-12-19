import type { JsonObject, JsonValue, StepInput, TemplateScope, WorkflowNode } from "./types.ts";

const placeholder = /\{\{([^{}]*)\}\}/g;

export function parsePath(path: string) {
  const [root, id, ...parts] = path.split(".");
  if (!id || parts.includes("")) return;
  if (root === "inputs") return { root, id, parts } as const;
  if (root === "nodes" && parts.shift() === "output") return { root, id, parts } as const;
}

export function readPath(value: JsonValue, parts: string[], path: string): JsonValue {
  for (const key of parts) {
    // Imported documents can name prototype members. Only JSON data is addressable.
    if (value === null || typeof value !== "object" || !key || !Object.hasOwn(value, key)) {
      throw new Error(`Unresolved path: ${path}`);
    }
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(key)) throw new Error(`Unresolved path: ${path}`);
      value = value[Number(key)];
    } else {
      value = value[key];
    }
  }
  return value;
}

export function resolvePath(path: string, scope: TemplateScope): JsonValue {
  if (!parsePath(path)) throw new Error(`Unresolved path: ${path}`);
  return readPath(scope, path.split("."), path);
}

export function render(template: string, scope: TemplateScope): string {
  return template.replace(placeholder, (_, path: string) => {
    const value = resolvePath(path.trim(), scope);
    return typeof value === "string" ? value : JSON.stringify(value);
  });
}

export function templatePaths(node: WorkflowNode): string[] {
  if (node.kind === "input" || node.kind === "output") return [];
  if (node.kind === "branch") return [node.on];
  const paths: string[] = [];
  stepInput(node, (text) => {
    for (const [, path] of text.matchAll(placeholder)) paths.push(path.trim());
    return text;
  });
  return paths;
}

function mapObject(obj: JsonObject, transform: (text: string) => string): JsonObject {
  function visit(value: JsonValue): JsonValue {
    if (typeof value === "string") return transform(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value !== null && typeof value === "object") return mapObject(value, transform);
    return value;
  }
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, visit(value)]));
}

// Validation and execution must agree on which fields are templates. In particular,
// provider names and connector operations are never interpolated.
export function stepInput(
  node: Exclude<WorkflowNode, { kind: "input" | "output" | "branch" }>,
  transform: (text: string) => string,
): StepInput {
  switch (node.kind) {
    case "agent":
      return transform(node.prompt);
    case "room":
      return transform(node.brief);
    case "source":
    case "sink":
      return mapObject(node.params ?? {}, transform);
    case "workflow":
      return mapObject(node.inputs ?? {}, transform);
  }
}
