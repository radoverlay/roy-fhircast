import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { loadScenarios, readScenarios } from "./load.ts";
import { validate } from "./schema.ts";

const { files, schema } = readScenarios();
const { fixtures, scenarios } = loadScenarios();

test("every scenario file follows the schema", () => {
  expect(files.size).toBeGreaterThan(0);
  const problems = [...files].flatMap(([name, file]) =>
    validate(schema, file).map((problem) => `${name}: ${problem}`),
  );
  expect(problems).toEqual([]);
});

/** The names that the matchers of a pattern use, by matcher. */
function names(pattern: unknown, found: Record<string, string[]> = {}) {
  if (typeof pattern !== "object" || pattern === null) return found;
  for (const [key, value] of Object.entries(pattern)) {
    if (key === "$new" || key === "$var") (found[key] ??= []).push(String(value));
    else if (key === "$proof") (found.$var ??= []).push("secret", "clientNonce", "hubNonce");
    else names(value, found);
  }
  return found;
}

test("every variable is set by the message that uses it, or by an earlier one", () => {
  const unset: string[] = [];
  for (const { steps } of scenarios.values()) {
    const set = new Set<string>();
    for (const { from, given: _, ...step } of steps) {
      const { $new = [], $var = [] } = names(step);
      const path = "request" in step ? [...step.request.path.matchAll(/\{(\w+)\}/g)] : [];
      const used = [...$var, ...path.map(([, variable]) => variable)];
      for (const variable of $new) set.add(variable);
      unset.push(
        ...used.flatMap((variable) => (set.has(variable ?? "") ? [] : [`${from}: ${variable}`])),
      );
    }
  }
  expect(unset).toEqual([]);
});

test("a scenario starts with the steps of its given scenarios, each once", () => {
  const steps = scenarios.get("02-session-unknown-pairing")?.steps ?? [];
  expect([...new Set(steps.map(({ from }) => from.split(" ")[0]))]).toEqual([
    "01-pair-approved",
    "02-session-start",
    "02-session-unknown-pairing",
  ]);
  expect(steps.map(({ given }) => given).lastIndexOf(true)).toBe(steps.length - 6);
});

test("each case on the wire is what the client builds from its facts", () => {
  for (const { facts, report, patient, studies } of Object.values(fixtures.cases)) {
    const { status: _, presentedForm: __, ...core } = buildCase(facts).report;
    expect({ ...buildCase(facts), report: core }).toEqual({ report, patient, studies });
  }
});
