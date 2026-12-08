// The matcher vocabulary of the scenario files, as scenarios/README.md defines it.

import { createHmac, randomBytes } from "node:crypto";

/** JSON from a scenario file: a literal, or an object with a `$` key, which is a matcher. */
export type Pattern = unknown;

/** What a run has learned so far. */
export type Bindings = {
  /** The values captured by `$new`, by name. */
  vars: Record<string, string>;
  /** The origin that the subscriber's requests carry, which the proofs cover. */
  origin: string;
};

type Json = Record<string, unknown>;

/** The scenario file itself is wrong, as when it uses a variable that nothing has set. */
export class ScenarioError extends Error {}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kind(value: unknown) {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

/** Names what was found without showing it, since it may be patient data. */
function found(actual: unknown, expected: unknown) {
  if (actual === undefined) return "nothing";
  return kind(actual) === kind(expected)
    ? `another ${kind(actual)}`
    : `a value of type ${kind(actual)}`;
}

function variable(name: unknown, { vars }: Bindings) {
  const value = vars[String(name)];
  if (value === undefined) throw new ScenarioError(`The variable ${String(name)} is not set yet.`);
  return value;
}

function proof(side: unknown, bindings: Bindings) {
  const [secret, ...nonces] = ["secret", "clientNonce", "hubNonce"].map((name) =>
    variable(name, bindings),
  );
  return createHmac("sha256", Buffer.from(secret ?? "", "base64url"))
    .update([side, ...nonces, bindings.origin].join("\n"))
    .digest("base64url");
}

/** The one value that a matcher stands for, with a name for it, if it stands for one. */
function computed(pattern: Json, bindings: Bindings): [value: string, name: string] | undefined {
  if ("$var" in pattern) {
    return [variable(pattern.$var, bindings), `the value of ${String(pattern.$var)}`];
  }
  if ("$proof" in pattern) {
    return [proof(pattern.$proof, bindings), `the ${String(pattern.$proof)} proof`];
  }
  if ("$base64" in pattern) {
    return [Buffer.from(String(pattern.$base64)).toString("base64"), "the text in base64"];
  }
  return undefined;
}

function walk(
  pattern: Pattern,
  actual: unknown,
  path: string,
  bindings: Bindings,
  bound: Record<string, string>,
  problems: string[],
) {
  const differs = (expected: string, got = found(actual, pattern)) =>
    void problems.push(`${path || "the message"}: expected ${expected}, got ${got}`);

  if (Array.isArray(pattern)) {
    if (!Array.isArray(actual)) return differs("an array");
    if (actual.length !== pattern.length) {
      return differs(`${pattern.length} entries`, `${actual.length}`);
    }
    for (const [index, entry] of pattern.entries()) {
      walk(entry, actual[index], `${path}[${index}]`, bindings, bound, problems);
    }
    return undefined;
  }
  if (!isObject(pattern)) {
    return actual === pattern ? undefined : differs(JSON.stringify(pattern));
  }
  if ("$absent" in pattern) {
    return actual === undefined ? undefined : differs("nothing", `a value of type ${kind(actual)}`);
  }
  if ("$like" in pattern) {
    const type = kind(pattern.$like);
    return kind(actual) === type
      ? undefined
      : differs(`a value of type ${type}`, found(actual, pattern.$like));
  }
  if ("$new" in pattern) {
    if (typeof actual !== "string" || actual === "") return differs("a new value");
    if (Object.values(bindings.vars).includes(actual)) {
      return differs("a new value", "one that was seen before");
    }
    bound[String(pattern.$new)] = actual;
    return undefined;
  }
  const value = computed(pattern, bindings);
  if (value) return actual === value[0] ? undefined : differs(value[1], found(actual, ""));
  if (!isObject(actual)) return differs("an object");
  for (const [key, entry] of Object.entries(pattern)) {
    walk(entry, actual[key], path ? `${path}.${key}` : key, bindings, bound, problems);
  }
  return undefined;
}

/**
 * Compares a message with a pattern, and gives each difference in plain words.
 * When there is none, the values that `$new` captured are kept.
 * Within one message, `$var` gives the value from before the message.
 */
export function match(pattern: Pattern, actual: unknown, bindings: Bindings): string[] {
  const bound: Record<string, string> = {};
  const problems: string[] = [];
  walk(pattern, actual, "", bindings, bound, problems);
  if (problems.length === 0) Object.assign(bindings.vars, bound);
  return problems;
}

const OMIT = Symbol("omit");

function build(pattern: Pattern, bindings: Bindings, bound: Record<string, string>): unknown {
  if (Array.isArray(pattern)) return pattern.map((entry) => build(entry, bindings, bound));
  if (!isObject(pattern)) return pattern;
  if ("$absent" in pattern) return OMIT;
  if ("$like" in pattern) return pattern.$like;
  if ("$new" in pattern) {
    const value = randomBytes(32).toString("base64url");
    bound[String(pattern.$new)] = value;
    return value;
  }
  const value = computed(pattern, bindings);
  if (value) return value[0];
  const entries = Object.entries(pattern).map(([key, entry]) => [
    key,
    build(entry, bindings, bound),
  ]);
  return Object.fromEntries(entries.filter(([, entry]) => entry !== OMIT));
}

/** Makes the message that a pattern describes, for a runner that sends it. */
export function make(pattern: Pattern, bindings: Bindings): unknown {
  const bound: Record<string, string> = {};
  const made = build(pattern, bindings, bound);
  Object.assign(bindings.vars, bound);
  return made;
}

/** Fills each `{name}` in a request path with the variable of that name. */
export function fillPath(path: string, bindings: Bindings): string {
  return path.replaceAll(/\{(\w+)\}/g, (_, name) => variable(name, bindings));
}
