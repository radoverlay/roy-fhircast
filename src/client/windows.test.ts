import { expect, test } from "vitest";
import { openReport, useHub } from "./testing.ts";

const { start, client } = useHub();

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
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(browser.requests).toEqual([]);
});
