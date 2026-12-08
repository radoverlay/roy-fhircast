import { afterEach, expect, test, vi } from "vitest";
import { createExpiring } from "./expiring.ts";

afterEach(() => vi.useRealTimers());

test("an entry lasts its lifetime, and no longer", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const entries = createExpiring<string>(1000);
  entries.set("a", "first");
  vi.advanceTimersByTime(999);
  expect(entries.get("a")).toBe("first");
  vi.advanceTimersByTime(1);
  expect(entries.get("a")).toBeUndefined();
  expect(entries.size).toBe(0);
});

test("an entry that is taken works once", () => {
  const entries = createExpiring<string>(1000);
  entries.set("a", "first");
  expect(entries.take("a")).toBe("first");
  expect(entries.take("a")).toBeUndefined();
});

test("past the bound the oldest entry goes", () => {
  const entries = createExpiring<number>(1000, 2);
  for (const [index, key] of ["a", "b", "c"].entries()) entries.set(key, index);
  expect(entries.size).toBe(2);
  expect(entries.get("a")).toBeUndefined();
  expect(entries.get("c")).toBe(2);
});

test("clearing removes the entries that fit, or all of them", () => {
  const entries = createExpiring<number>(1000);
  for (const [index, key] of ["a", "b", "c"].entries()) entries.set(key, index);
  entries.clear((value) => value === 1);
  expect(entries.get("b")).toBeUndefined();
  expect(entries.size).toBe(2);
  entries.clear();
  expect(entries.size).toBe(0);
});
