import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { validate } from "./schema.ts";

const schema: unknown = JSON.parse(
  readFileSync(new URL("../../scenarios/scenario.schema.json", import.meta.url), "utf8"),
);

const file = (step: unknown) => ({ title: "A title", steps: [step] });

test("a step of each kind follows the schema", () => {
  const steps = [
    { actor: "subscriber", intent: { do: "connect" }, request: { method: "POST", path: "/pair" } },
    { actor: "hub", response: { status: 200, json: { any: ["thing"] } } },
    { actor: "subscriber", socket: "open", url: { $var: "endpoint" } },
    { actor: "hub", socket: "closed" },
    { actor: "subscriber", intent: { do: "reload" }, socket: "closed" },
    { actor: "subscriber", intent: { do: "fail", message: "No." }, frame: { status: 500 } },
    { actor: "subscriber", intent: { do: "open", case: "one-study" } },
    { actor: "roy", action: "send-text", text: "Synthetic text.", refused: true },
    { actor: "roy", sees: "failed", event: { $var: "id" }, reason: "No." },
  ];
  expect(steps.flatMap((step) => validate(schema, file(step)))).toEqual([]);
});

test("the schema refuses what it does not know, and says where", () => {
  expect(validate(schema, file({ actor: "hub", response: {} }))).toEqual([
    "$.steps.0.response lacks status",
  ]);
  expect(validate(schema, file({ actor: "roy", action: "dance" }))).not.toEqual([]);
  expect(validate(schema, file({ actor: "hub", request: { method: "GET", path: "/" } }))).toEqual([
    '$.steps.0.actor must be "subscriber"',
  ]);
  expect(validate(schema, file({ actor: "subscriber", intent: { do: "open" } }))).not.toEqual([]);
  expect(validate(schema, { steps: [], more: 1 })).toEqual([
    "$ lacks title",
    "$ must not have more",
    "$.steps must have 1 or more",
  ]);
});

test("a schema keyword that the validator does not know is an error", () => {
  expect(() => validate({ pattern: "x" }, "x")).toThrow("not supported");
});
