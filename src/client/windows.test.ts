import { expect, test } from "vitest";
import { openReport, useHub } from "./testing.ts";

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
