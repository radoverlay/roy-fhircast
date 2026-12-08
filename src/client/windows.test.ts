import { expect, test } from "vitest";
import { watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { memoryKeyStore } from "./keys.ts";
import { memoryStorage } from "./node.ts";
import { CASE, openReport, useHub } from "./testing.ts";

const { start, client } = useHub();

/** Long enough for a link that tried again on its own to show it. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 100));

test("a subscription that another replaced stops the link, which lets go of its report", async () => {
  const hub = await start();
  const reports: (string | undefined)[] = [];
  const mine = await client({ onReport: (report) => void reports.push(report?.id) });
  await openReport(mine, hub);
  const { link, socket, browser } = mine;
  browser.requests.length = 0;
  socket.deliver({
    "hub.mode": "denied",
    "hub.topic": hub.topic,
    "hub.events": "",
    "roy.reason": "replaced",
  });
  expect(link.state).toEqual({ status: "stopped", reason: "replaced" });
  expect(link.report).toBeUndefined();
  expect(reports).toEqual(["report-1", undefined]);
  // It never connects again on its own, or two windows would take the link from each other.
  await quiet();
  expect(browser.requests).toEqual([]);
});

/** Two windows of one browser: they share the pairing, and each has a storage of its own. */
async function twoWindows() {
  const hub = await start();
  const first = await client();
  await openReport(first, hub);
  const second = await client({ keyStore: first.keyStore });
  return { hub, first, second };
}

test("a second window is told that Roy is linked elsewhere, and does not try again", async () => {
  const { hub, first, second } = await twoWindows();
  expect(second.statuses()).toEqual(["connecting", "linked-elsewhere"]);
  expect(first.link.state.status).toBe("connected");
  second.browser.requests.length = 0;
  await quiet();
  expect(second.browser.requests).toEqual([]);

  // Asking again changes nothing while the first window is there.
  expect(await second.link.connect()).toEqual({ status: "linked-elsewhere" });
  expect(first.link.report?.id).toBe("report-1");
  first.link.disconnect();
  await expect.poll(() => hub.subscriber).toBeUndefined();
  expect(await second.link.connect()).toMatchObject({ status: "connected" });
});

test("a window that was away finds the link taken, and lets go of its report", async () => {
  const { hub, first, second } = await twoWindows();
  first.browser.intercept = () => Promise.reject(new TypeError("fetch failed"));
  hub.fail.dropSockets();
  await first.state("reconnecting");
  expect(await second.link.connect()).toMatchObject({ status: "connected" });

  first.browser.intercept = undefined;
  await first.state("linked-elsewhere");
  expect(first.link.report).toBeUndefined();
  expect(hub.report?.id).toBe("report-1");
  first.browser.requests.length = 0;
  await quiet();
  expect(first.browser.requests).toEqual([]);
});

test("a window takes the link over when its page asks, and the other one stops", async () => {
  const { hub, first, second } = await twoWindows();
  const published = watch(hub);
  expect(await second.link.connect({ takeOver: true })).toMatchObject({ status: "connected" });
  expect(await first.state("stopped")).toEqual({ status: "stopped", reason: "replaced" });
  expect(first.link.report).toBeUndefined();
  // The report stays open at Roy, and the window that took over does not have it.
  expect(await published.next("answer")).toMatchObject({ eventName: EVENTS.open, status: 202 });
  expect(second.link.report).toBeUndefined();
  expect(hub.report?.id).toBe("report-1");
  expect(published.events.filter(({ type }) => type === "event")).toEqual([]);

  first.browser.requests.length = 0;
  await quiet();
  expect(first.browser.requests).toEqual([]);
  expect(second.link.state.status).toBe("connected");
});

test("the replaced window takes the link back, and its report is published again", async () => {
  const { hub, first, second } = await twoWindows();
  await second.link.connect({ takeOver: true });
  await first.state("stopped");
  // Without a takeover it is refused like any other window.
  expect(await first.link.connect()).toEqual({ status: "linked-elsewhere" });

  const before = hub.report?.versionId;
  expect(await first.link.connect({ takeOver: true })).toMatchObject({ status: "connected" });
  expect(await second.state("stopped")).toEqual({ status: "stopped", reason: "replaced" });
  await expect.poll(() => first.link.report?.id).toBe("report-1");
  await expect.poll(() => first.link.report?.versionId).toBe(hub.report?.versionId);
  expect(hub.report?.versionId).not.toBe(before);
});

test("a window that takes over on load opens its own case over the report it found", async () => {
  const { hub, first } = await twoWindows();
  const second = await client({ keyStore: first.keyStore, takeOver: true });
  expect(second.statuses()).toEqual(["connecting", "connected"]);
  await first.state("stopped");
  await second.link.openReport({ ...CASE, report: { id: "report-2" } });
  expect(hub.report?.id).toBe("report-2");
});

test("a page that loads again before its old socket is gone keeps the link and its report", async () => {
  const hub = await start();
  const kept = { keyStore: memoryKeyStore(), storage: memoryStorage() };
  const before = await client(kept);
  await openReport(before, hub);
  // The page before the reload is gone, though the hub still holds its socket.
  const reloaded = await client(kept);
  expect(reloaded.statuses()).toEqual(["connecting", "connected"]);
  await expect.poll(() => reloaded.link.report?.id).toBe("report-1");
  expect(hub.report?.id).toBe("report-1");
  // "Duplicate tab" copies the storage too, and the original then finds itself replaced.
  expect(await before.state("stopped")).toEqual({ status: "stopped", reason: "replaced" });
});
