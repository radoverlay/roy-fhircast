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
  /** The address of the hub under test, as in `http://127.0.0.1:44769`. */
  hub: string;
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

const withBound = (bindings: Bindings, bound: Record<string, string>): Bindings => ({
  ...bindings,
  vars: { ...bindings.vars, ...bound },
});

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

const COMPUTED = ["$var", "$proof", "$base64", "$hub"];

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
  if ("$hub" in pattern) {
    return [bindings.hub + String(pattern.$hub), `the hub's address with ${String(pattern.$hub)}`];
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
  later: (() => void)[],
) {
  const differs = (expected: string, got = found(actual, pattern)) =>
    void problems.push(`${path || "the message"}: expected ${expected}, got ${got}`);

  if (Array.isArray(pattern)) {
    if (!Array.isArray(actual)) return differs("an array");
    if (actual.length !== pattern.length) {
      return differs(`${pattern.length} entries`, `${actual.length}`);
    }
    for (const [index, entry] of pattern.entries()) {
      walk(entry, actual[index], `${path}[${index}]`, bindings, bound, problems, later);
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
  if (COMPUTED.some((key) => key in pattern)) {
    // Compared once the whole message is read, so that it sees what the message itself captures.
    return void later.push(() => {
      const [value, name] = computed(pattern, withBound(bindings, bound)) ?? [];
      if (actual !== value) differs(name ?? "", found(actual, ""));
    });
  }
  if (!isObject(actual)) return differs("an object");
  for (const [key, entry] of Object.entries(pattern)) {
    walk(entry, actual[key], path ? `${path}.${key}` : key, bindings, bound, problems, later);
  }
  return undefined;
}

/**
 * Compares a message with a pattern, and gives each difference in plain words.
 * When there is none, the values that `$new` captured are kept.
 * A `$var` or a `$proof` sees what a `$new` in the same message captures.
 */
export function match(pattern: Pattern, actual: unknown, bindings: Bindings): string[] {
  const bound: Record<string, string> = {};
  const problems: string[] = [];
  const later: (() => void)[] = [];
  walk(pattern, actual, "", bindings, bound, problems, later);
  for (const compare of later) compare();
  if (problems.length === 0) Object.assign(bindings.vars, bound);
  return problems;
}

const OMIT = Symbol("omit");

/** Makes a value for each `$new` in a pattern: 32 random bytes as base64url. */
function renew(pattern: Pattern, vars: Record<string, string>) {
  if (typeof pattern !== "object" || pattern === null) return;
  for (const [key, entry] of Object.entries(pattern)) {
    if (key === "$new") vars[String(entry)] = randomBytes(32).toString("base64url");
    else renew(entry, vars);
  }
}

function build(pattern: Pattern, bindings: Bindings): unknown {
  if (Array.isArray(pattern)) return pattern.map((entry) => build(entry, bindings));
  if (!isObject(pattern)) return pattern;
  if ("$absent" in pattern) return OMIT;
  if ("$like" in pattern) return pattern.$like;
  if ("$new" in pattern) return variable(pattern.$new, bindings);
  const value = computed(pattern, bindings);
  if (value) return value[0];
  const entries = Object.entries(pattern).map(([key, entry]) => [key, build(entry, bindings)]);
  return Object.fromEntries(entries.filter(([, entry]) => entry !== OMIT));
}

/** Makes the message that a pattern describes, for a runner that sends it. */
export function make(pattern: Pattern, bindings: Bindings): unknown {
  renew(pattern, bindings.vars);
  return build(pattern, bindings);
}

/** Fills each `{name}` in a request path with the variable of that name. */
export function fillPath(path: string, bindings: Bindings): string {
  return path.replaceAll(/\{(\w+)\}/g, (_, name) => variable(name, bindings));
}
