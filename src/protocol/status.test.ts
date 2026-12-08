import { expect, test } from "vitest";
import { ACTION_STATUS, actionForStatus, statusForAction } from "./status.ts";

test("each action maps to its status and back", () => {
  expect(ACTION_STATUS).toEqual({
    draft: "partial",
    preliminary: "preliminary",
    sign: "final",
    addendum: "amended",
    discard: "cancelled",
  });
  expect(statusForAction("sign")).toBe("final");
  for (const [action, status] of Object.entries(ACTION_STATUS)) {
    expect(actionForStatus(status)).toBe(action);
  }
});

test("appended is accepted as an addendum", () => {
  expect(actionForStatus("appended")).toBe("addendum");
});

test("other statuses carry no action", () => {
  expect(actionForStatus("registered")).toBeUndefined();
  expect(actionForStatus("corrected")).toBeUndefined();
});
