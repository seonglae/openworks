import runSchema from "@openworks/workflow/schema/run-v1.schema.json";
import documentSchema from "@openworks/workflow/schema/workflow-v1.schema.json";

// Only the keywords used by the two schemas, for JSON fixtures in this test suite.
type Rule = {
  $ref?: string;
  type?: string;
  const?: string;
  enum?: unknown[];
  oneOf?: Rule[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  items?: Rule;
  required?: string[];
  properties?: Record<string, Rule | undefined>;
  additionalProperties?: boolean | Rule;
  unevaluatedProperties?: boolean;
};

type Definitions = Record<string, Rule>;

function check(value: unknown, rule: Rule, definitions: Definitions): boolean {
  const matches = (value: unknown, rule: Rule): boolean => check(value, rule, definitions);
  if (rule.$ref) return matches(value, definitions[rule.$ref.slice("#/$defs/".length)]);
  if (rule.const !== undefined && rule.const !== value) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;

  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (rule.type && rule.type !== type && !(rule.type === "integer" && Number.isInteger(value))) return false;
  const variants = rule.oneOf?.filter((variant) => matches(value, variant));
  if (variants && variants.length !== 1) return false;
  if (typeof value === "number") return value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
  if (Array.isArray(value)) {
    const { items } = rule;
    return value.length >= (rule.minItems ?? 0) && (!items || value.every((item) => matches(item, items)));
  }
  if (value === null || typeof value !== "object") return true;
  if (rule.required?.some((key) => !Object.hasOwn(value, key))) return false;
  return Object.entries(value).every(([key, entry]) => {
    if (rule.properties && Object.hasOwn(rule.properties, key)) return matches(entry, rule.properties[key]!);
    const extra = rule.additionalProperties;
    if (typeof extra === "object") return matches(entry, extra);
    // The matching oneOf branch has already checked its own fields.
    if (rule.unevaluatedProperties === false) return Object.hasOwn(variants?.[0].properties ?? {}, key);
    return extra !== false;
  });
}

export function matchesDocumentSchema(value: unknown): boolean {
  return check(value, documentSchema, documentSchema.$defs);
}

export function matchesRunSchema(value: unknown): boolean {
  return check(value, runSchema, runSchema.$defs);
}
