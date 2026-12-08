// Checks a value against the part of JSON Schema that scenarios/scenario.schema.json uses.

type Json = Record<string, unknown>;

const ANNOTATIONS = new Set(["$schema", "$defs", "title", "description"]);

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasType(value: unknown, type: unknown) {
  if (type === "object") return isObject(value);
  if (type === "array") return Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

/** Gives each way in which the value breaks the schema, by path. */
export function validate(schema: unknown, value: unknown, root = schema, path = "$"): string[] {
  if (!isObject(schema)) throw new Error("A schema is an object.");
  const array = Array.isArray(value) ? value : [];
  const object = isObject(value) ? value : {};
  const below = (sub: unknown, at: unknown, key: string | number) =>
    validate(sub, at, root, `${path}.${key}`);

  return Object.entries(schema).flatMap(([keyword, rule]): string[] => {
    if (ANNOTATIONS.has(keyword)) return [];
    const list = Array.isArray(rule) ? rule : [];
    switch (keyword) {
      case "$ref": {
        const target = String(rule).replace("#/$defs/", "");
        return validate(
          isObject(root) && isObject(root.$defs) && root.$defs[target],
          value,
          root,
          path,
        );
      }
      case "type":
        return hasType(value, rule) ? [] : [`${path} must be of type ${String(rule)}`];
      case "const":
        return value === rule ? [] : [`${path} must be ${JSON.stringify(rule)}`];
      case "enum":
        return list.includes(value) ? [] : [`${path} must be one of ${list.join(", ")}`];
      case "required":
        return list.flatMap((key) =>
          String(key) in object ? [] : [`${path} lacks ${String(key)}`],
        );
      case "properties":
        return Object.entries(isObject(rule) ? rule : {}).flatMap(([key, sub]) =>
          key in object ? below(sub, object[key], key) : [],
        );
      case "additionalProperties": {
        const known = isObject(schema.properties) ? schema.properties : {};
        return Object.keys(object).flatMap((key) =>
          key in known ? [] : [`${path} must not have ${key}`],
        );
      }
      case "minItems":
        return array.length >= Number(rule) ? [] : [`${path} must have ${String(rule)} or more`];
      case "items":
        return array.flatMap((item, index) => below(rule, item, index));
      case "oneOf": {
        const results = list.map((sub) => validate(sub, value, root, path));
        const passing = results.filter((problems) => problems.length === 0).length;
        if (passing === 1) return [];
        // The alternative that comes closest says most about what is wrong.
        const closest = results.reduce((a, b) => (b.length < a.length ? b : a), results[0] ?? []);
        return passing > 1 ? [`${path} fits more than one alternative`] : closest;
      }
      default:
        throw new Error(`The schema keyword ${keyword} is not supported.`);
    }
  });
}
