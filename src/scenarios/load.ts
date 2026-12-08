import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Consumer, Fixtures, Scenario, Step, StepBody } from "./types.ts";

type Json = Record<string, unknown>;

/** A scenario as its file holds it, with the fixtures filled in. */
export type ScenarioFile = {
  title: string;
  consumers?: Consumer[];
  given?: string[];
  steps: StepBody[];
};

const DIRECTORY = fileURLToPath(new URL("../../scenarios/", import.meta.url));
const SCENARIO_FILE = /^(\d\d-.+)\.json$/;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The fixture at the path of a `{ "$fixture": path }`, with the object's other keys over it. */
function fill({ $fixture: path, ...rest }: Json, fixtures: unknown): unknown {
  let found = fixtures;
  for (const key of String(path).split(".")) {
    found = Array.isArray(found) ? found[Number(key)] : isObject(found) ? found[key] : undefined;
  }
  if (found === undefined) throw new Error(`There is no fixture at ${String(path)}.`);
  return isObject(found) ? { ...found, ...rest } : found;
}

/** Reads a JSON file. With fixtures, each `$fixture` in it is filled in, the innermost first. */
const read = (directory: string, file: string, fixtures?: unknown) =>
  JSON.parse(readFileSync(directory + file, "utf8"), (_, value: unknown) =>
    fixtures !== undefined && isObject(value) && "$fixture" in value
      ? fill(value, fixtures)
      : value,
  );

/** Reads the scenario files as they are, with the fixtures filled in and nothing else done. */
export function readScenarios(directory = DIRECTORY) {
  // A test checks the files against the schema, which is what their types here rest on.
  const fixtures: Fixtures = read(directory, "fixtures.json");
  const files = new Map<string, ScenarioFile>();
  // oxlint-disable-next-line unicorn/no-array-sort -- toSorted is not in the ES2022 library
  for (const file of readdirSync(directory).sort()) {
    const name = SCENARIO_FILE.exec(file)?.[1];
    const scenario: ScenarioFile | undefined = name && read(directory, file, fixtures);
    if (name && scenario) files.set(name, scenario);
  }
  const schema: unknown = read(directory, "scenario.schema.json");
  return { fixtures, files, schema };
}

/** Loads every scenario, each with the steps of its `given` scenarios before its own. */
export function loadScenarios(directory = DIRECTORY) {
  const { fixtures, files } = readScenarios(directory);

  /** The names of the scenarios that run before this one, each once, then its own. */
  function chain(name: string, seen: string[] = []): string[] {
    const file = files.get(name);
    if (!file) throw new Error(`There is no scenario ${name}.`);
    for (const given of file.given ?? []) chain(given, seen);
    if (!seen.includes(name)) seen.push(name);
    return seen;
  }

  const scenarios = new Map<string, Scenario>();
  for (const [name, { title, consumers }] of files) {
    const steps: Step[] = [];
    for (const part of chain(name)) {
      for (const [index, step] of (files.get(part)?.steps ?? []).entries()) {
        steps.push({ ...step, from: `${part} step ${index + 1}`, given: part !== name });
      }
    }
    scenarios.set(name, { name, title, consumers: consumers ?? ["hub", "client", "page"], steps });
  }
  return { fixtures, scenarios };
}

/** The scenarios that apply to a consumer, in the order of their names. */
export function scenariosFor(consumer: Consumer, directory?: string): Scenario[] {
  return [...loadScenarios(directory).scenarios.values()].filter(({ consumers }) =>
    consumers.includes(consumer),
  );
}
