import { expect, test } from "vitest";
import { HUB_ORIGIN, HUB_URL, PATHS } from "./constants.ts";

test("hub addresses use the loopback literal", () => {
  expect(HUB_URL).toBe("http://127.0.0.1:44769/hub");
  expect(new URL(PATHS.configuration, HUB_ORIGIN).href).toBe(
    `${HUB_URL}/.well-known/fhircast-configuration`,
  );
});
