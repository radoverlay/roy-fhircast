import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { base64UrlToBytes } from "../protocol/base64.ts";
import { createPairingStore } from "./pairings.ts";

const client = { name: "Example Worklist", version: "1.0.0" };
const origin = "https://subscriber.example.org";

test("a pairing has a fresh id and a 32 byte secret", () => {
  const store = createPairingStore();
  const first = store.add(origin, client);
  const second = store.add(origin, client);
  expect(base64UrlToBytes(first.secret)).toHaveLength(32);
  expect(second.pairingId).not.toBe(first.pairingId);
  expect(second.secret).not.toBe(first.secret);
  expect(store.get(first.pairingId)).toEqual({ ...first, origin, client });
});

test("forgetting drops one pairing or all of them", () => {
  const store = createPairingStore();
  const [first, second, third] = [1, 2, 3].map(() => store.add(origin, client));
  store.forget(first?.pairingId);
  expect(store.get(first?.pairingId ?? "")).toBeUndefined();
  expect(store.get(second?.pairingId ?? "")).toBeDefined();
  store.forget();
  expect(store.get(third?.pairingId ?? "")).toBeUndefined();
});

test("pairings in a file survive a restart", () => {
  const directory = mkdtempSync(join(tmpdir(), "roy-fhircast-"));
  const file = join(directory, "pairings.json");
  try {
    const pairing = createPairingStore(file).add(origin, client);
    const restarted = createPairingStore(file);
    expect(restarted.get(pairing.pairingId)).toEqual(pairing);
    restarted.forget(pairing.pairingId);
    expect(createPairingStore(file).get(pairing.pairingId)).toBeUndefined();
    // Each save replaces the file whole, and leaves nothing beside it.
    expect(readdirSync(directory)).toEqual(["pairings.json"]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});
