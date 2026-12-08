import { expect, test } from "vitest";
import { clientProof, hubProof, importSecret, randomToken } from "../protocol/proof.ts";
import { type Bindings, fillPath, make, match, ScenarioError } from "./match.ts";

const bindings = (vars: Record<string, string> = {}): Bindings => ({
  vars,
  origin: "https://subscriber.example.org",
  hub: "http://127.0.0.1:1234",
});

test("a literal matches exactly, and fields the pattern does not name are ignored", () => {
  const pattern = { status: 200, nested: { flag: true, nothing: null } };
  expect(
    match(pattern, { status: 200, nested: { flag: true, nothing: null, more: 1 } }, bindings()),
  ).toEqual([]);
  expect(match(pattern, { status: "200", nested: { flag: false } }, bindings())).toEqual([
    "status: expected 200, got a value of type string",
    "nested.flag: expected true, got another boolean",
    "nested.nothing: expected null, got nothing",
  ]);
  expect(match({ a: 1 }, "text", bindings())).toEqual([
    "the message: expected an object, got a value of type string",
  ]);
});

test("an array matches entry by entry, at the same length", () => {
  expect(
    match([{ key: "a" }, { key: "b" }], [{ key: "a", x: 1 }, { key: "b" }], bindings()),
  ).toEqual([]);
  expect(match({ list: [1, 2] }, { list: [1] }, bindings())).toEqual([
    "list: expected 2 entries, got 1",
  ]);
  expect(match([1, 2], [1, 3], bindings())).toEqual(["[1]: expected 2, got another number"]);
});

test("a difference never shows the value that was found", () => {
  const problems = match({ name: "Expected" }, { name: "Synthetic Patient" }, bindings());
  expect(problems).toEqual(['name: expected "Expected", got another string']);
});

test("$like matches any value of the sample's type, and a sender sends the sample", () => {
  const pattern = { name: { $like: "Example Worklist" }, seconds: { $like: 3600 } };
  expect(match(pattern, { name: "Other", seconds: 60 }, bindings())).toEqual([]);
  expect(match(pattern, { name: 7 }, bindings())).toEqual([
    "name: expected a value of type string, got a value of type number",
    "seconds: expected a value of type number, got nothing",
  ]);
  expect(make(pattern, bindings())).toEqual({ name: "Example Worklist", seconds: 3600 });
});

test("$new captures a value that was not seen before, and $var expects it again", () => {
  const state = bindings();
  expect(match({ id: { $new: "eventId" } }, { id: "event-1" }, state)).toEqual([]);
  expect(state.vars).toEqual({ eventId: "event-1" });
  expect(match({ id: { $var: "eventId" } }, { id: "event-1" }, state)).toEqual([]);
  expect(match({ id: { $var: "eventId" } }, { id: "event-2" }, state)).toEqual([
    "id: expected the value of eventId, got another string",
  ]);
  expect(match({ id: { $new: "other" } }, { id: "event-1" }, state)).toEqual([
    "id: expected a new value, got one that was seen before",
  ]);
  expect(match({ id: { $new: "other" } }, { id: 5 }, state)).toEqual([
    "id: expected a new value, got a value of type number",
  ]);
});

test("$var sees what $new captures in the same message, wherever it stands", () => {
  const state = bindings({ id: "old" });
  const pattern = { again: { $var: "id" }, id: { $new: "id" } };
  expect(match(pattern, { again: "new", id: "new" }, state)).toEqual([]);
  expect(match(pattern, { again: "new", id: "newer" }, state)).toEqual([
    "again: expected the value of id, got another string",
  ]);
  expect(make(pattern, state)).toEqual({ again: state.vars.id, id: state.vars.id });
  expect(state.vars.id).not.toBe("new");
});

test("a message that differs captures nothing", () => {
  const state = bindings();
  expect(
    match({ id: { $new: "eventId" }, status: 200 }, { id: "event-1", status: 500 }, state),
  ).toHaveLength(1);
  expect(state.vars).toEqual({});
});

test("a sender makes a new value for $new, 32 random bytes as base64url", () => {
  const state = bindings();
  const made = make({ nonce: { $new: "clientNonce" } }, state);
  expect(made).toEqual({ nonce: state.vars.clientNonce });
  expect(Buffer.from(state.vars.clientNonce ?? "", "base64url")).toHaveLength(32);
});

test("$proof is the proof of the spec, over the captured nonces and the origin", async () => {
  const secret = randomToken();
  const state = bindings({ secret, clientNonce: randomToken(), hubNonce: randomToken() });
  const parts = {
    clientNonce: state.vars.clientNonce ?? "",
    hubNonce: state.vars.hubNonce ?? "",
    origin: state.origin,
  };
  const key = await importSecret(secret);
  expect(make({ $proof: "hub" }, state)).toBe(await hubProof(key, parts));
  expect(match({ $proof: "client" }, await clientProof(key, parts), state)).toEqual([]);
  expect(match({ $proof: "client" }, await hubProof(key, parts), state)).toEqual([
    "the message: expected the client proof, got another string",
  ]);
});

test("$base64 is the text as UTF-8 in base64", () => {
  expect(make({ data: { $base64: "Grüße" } }, bindings())).toEqual({ data: "R3LDvMOfZQ==" });
  expect(match({ $base64: "Grüße" }, "R3LDvMOfZQ==", bindings())).toEqual([]);
});

test("$hub is a path at the address of the hub under test", () => {
  expect(make({ $hub: "/hub" }, bindings())).toBe("http://127.0.0.1:1234/hub");
  expect(match({ $hub: "/hub" }, "http://127.0.0.1:1234/hub", bindings())).toEqual([]);
  expect(match({ $hub: "/hub" }, "http://127.0.0.1:44769/hub", bindings())).toEqual([
    "the message: expected the hub's address with /hub, got another string",
  ]);
});

test("$absent expects no value, and a sender leaves the field out", () => {
  const pattern = { id: "a", text: { $absent: true } };
  expect(match(pattern, { id: "a" }, bindings())).toEqual([]);
  expect(match(pattern, { id: "a", text: "x" }, bindings())).toEqual([
    "text: expected nothing, got a value of type string",
  ]);
  expect(make(pattern, bindings())).toEqual({ id: "a" });
});

test("a variable that nothing has set is an error in the scenario", () => {
  expect(() => match({ $var: "missing" }, "x", bindings())).toThrow(ScenarioError);
  expect(() => make({ $proof: "hub" }, bindings())).toThrow(ScenarioError);
});

test("a path takes variables in braces", () => {
  expect(fillPath("/hub/{topic}", bindings({ topic: "topic-1" }))).toBe("/hub/topic-1");
  expect(fillPath("/pair", bindings())).toBe("/pair");
});
