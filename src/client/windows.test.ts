import { expect, test } from "vitest";
import type { Hub } from "../hub/hub.ts";
import { watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { memoryKeyStore } from "./keys.ts";
import type { Fetch } from "./loopback.ts";
import { memoryStorage } from "./node.ts";
import { browserFetch, CASE, openReport, type TestClient, useHub } from "./testing.ts";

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

test("a second window asks twice, is told that Roy is linked elsewhere, and stops", async () => {
  const { hub, first, second } = await twoWindows();
  expect(second.statuses()).toEqual(["connecting", "linked-elsewhere"]);
  expect(second.browser.requests.filter((line) => line === "POST /hub")).toHaveLength(2);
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

/**
 * A `fetch` that calls `refused` when the hub has refused a subscribe request, before the
 * client learns of it. `answers` has the status of each subscribe request.
 */
function subscribing(refused: () => Promise<void>) {
  const browser = browserFetch();
  const answers: number[] = [];
  const fetch: Fetch = async (url, init) => {
    const response = await browser.fetch(url, init);
    const type = new Headers(init?.headers).get("Content-Type");
    if (type !== "application/x-www-form-urlencoded") return response;
    answers.push(response.status);
    if (response.status === 409) await refused();
    return response;
  };
  return { fetch, answers };
}

/** The hub sees the socket go that a page has given up. */
async function ends(hub: Hub, { socket }: TestClient) {
  socket.endKept();
  await expect.poll(() => hub.subscriber).toBeUndefined();
}

test("a page that loads again before its old socket is gone asks once more, and keeps its report", async () => {
  const hub = await start();
  const kept = { keyStore: memoryKeyStore(), storage: memoryStorage() };
  const before = await client(kept);
  await openReport(before, hub);
  // The page before the reload is gone, while the hub still holds its socket.
  before.socket.keepOpen();
  before.link.disconnect();

  const page = subscribing(() => ends(hub, before));
  const reloaded = await client({ ...kept, fetch: page.fetch });
  expect(page.answers).toEqual([409, 202]);
  expect(reloaded.statuses()).toEqual(["connecting", "connected"]);
  await expect.poll(() => reloaded.link.report?.id).toBe("report-1");
  expect(hub.report?.id).toBe("report-1");
});

test("a link that lost its socket before the hub did asks once more, and keeps its report", async () => {
  const hub = await start();
  const page = subscribing(() => ends(hub, mine));
  const mine = await client({ fetch: page.fetch });
  await openReport(mine, hub);
  mine.socket.lose();
  expect(mine.link.state.status).toBe("reconnecting");
  await mine.state("connected");
  expect(page.answers).toEqual([202, 409, 202]);
  expect(mine.link.report).toMatchObject({ id: "report-1", versionId: hub.report?.versionId });
});

test("a link whose lost socket the hub goes on holding stops at linked elsewhere", async () => {
  const hub = await start();
  const mine = await client();
  await openReport(mine, hub);
  const subscribes = mine.browser.requests.filter((line) => line === "POST /hub").length;
  mine.socket.lose();
  await mine.state("linked-elsewhere");
  expect(mine.link.report).toBeUndefined();
  // It asked twice.
  expect(mine.browser.requests.filter((line) => line === "POST /hub")).toHaveLength(subscribes + 2);
  // The page asks again once the hub has seen the socket go.
  await ends(hub, mine);
  expect(await mine.link.connect()).toMatchObject({ status: "connected" });
});

/**
 * A tab with a report open, and what "Duplicate tab" gives the new tab: the pairing, and a copy
 * of the tab's storage. A window that the page opens gets the same.
 */
async function duplicated() {
  const hub = await start();
  const storage = memoryStorage();
  const original = await client({ storage });
  await openReport(original, hub);
  const key = `roy-fhircast.open:${hub.origin}`;
  const copy = memoryStorage();
  copy.setItem(key, storage.getItem(key) ?? "");
  const reports: (string | undefined)[] = [];
  const onReport = (report?: { id: string }) => void reports.push(report?.id);
  return {
    hub,
    original,
    reports,
    options: { keyStore: original.keyStore, storage: copy, onReport },
  };
}

test("a copy of the tab is refused, and takes no report when its page then takes over", async () => {
  const { hub, original, reports, options } = await duplicated();
  const copy = await client(options);
  expect(copy.link.state).toEqual({ status: "linked-elsewhere" });
  expect(original.link.state.status).toBe("connected");

  const observed = watch(hub);
  expect(await copy.link.connect({ takeOver: true })).toMatchObject({ status: "connected" });
  expect(await observed.next("answer")).toMatchObject({ eventName: EVENTS.open, status: 202 });
  expect(copy.link.report).toBeUndefined();
  expect(reports).toEqual([]);
});

test("a copy of the tab that takes over on load takes the original's report", async () => {
  const { hub, original, reports, options } = await duplicated();
  const copy = await client({ ...options, takeOver: true });
  await expect.poll(() => copy.link.report?.id).toBe("report-1");
  expect(reports).toEqual(["report-1"]);
  expect(hub.report?.id).toBe("report-1");
  expect(await original.state("stopped")).toEqual({ status: "stopped", reason: "replaced" });
});
