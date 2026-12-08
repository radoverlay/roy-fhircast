import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import * as client from "./index.ts";

const IMPORT = /^(?:import|export)\b[^;]*?\bfrom "([^"]+)";/gms;

/** Every file and package that the entry file reaches through its imports and exports. */
function reachable(entry: URL, found = new Set<string>()) {
  if (found.has(entry.href)) return found;
  found.add(entry.href);
  for (const [, specifier = ""] of readFileSync(entry, "utf8").matchAll(IMPORT)) {
    if (specifier.startsWith(".")) reachable(new URL(specifier, entry), found);
    else found.add(specifier);
  }
  return found;
}

test("the entry file exports what a subscriber's page needs", () => {
  expect(new Set(Object.keys(client))).toEqual(
    new Set([
      "ACTION_STATUS",
      "connect",
      "Failure",
      "Refusal",
      "HubError",
      "indexedDbKeyStore",
      "memoryKeyStore",
    ]),
  );
});

// A browser can then load the client once its types are stripped, with no bundler.
test("the client imports only its own files, by their full name, and nothing from Node", () => {
  const files = [...reachable(new URL("index.ts", import.meta.url))];
  expect(files.length).toBeGreaterThan(10);
  expect(
    files.filter((file) => !/\/src\/(client|fhir|protocol)\/[a-z0-9]+\.ts$/.test(file)),
  ).toEqual([]);
});
