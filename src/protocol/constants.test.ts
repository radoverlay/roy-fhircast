import { expect, test } from "vitest";
import { HUB_ORIGIN, PATHS } from "./constants.ts";

test("hub addresses use the loopback literal", () => {
  expect(new URL(PATHS.configuration, HUB_ORIGIN).href).toBe(
    "http://127.0.0.1:44769/hub/.well-known/fhircast-configuration",
  );
});
