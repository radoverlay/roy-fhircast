import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext } from "../fhir/events.ts";
import type { Hub } from "../hub/hub.ts";
import { pair, publish, startSession, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { memoryKeyStore } from "./keys.ts";
import { memoryStorage } from "./node.ts";
import { CASE, openReport, type TestClient, useHub } from "./testing.ts";
import type { Link } from "./types.ts";

const { start, client } = useHub();

/** A tab with `CASE` open, and what a reload of it keeps: the pairing and the tab's storage. */
async function tab() {
  const hub = await start();
  const kept = { keyStore: memoryKeyStore(), storage: memoryStorage() };
  const first = await client(kept);
  await openReport(first, hub);
  first.link.onReportText(() => {});
  await hub.sendText("Befund");
  return { hub, kept, first };
}

/** The page goes away without a close, as on a reload, and the hub sees its socket go. */
async function leave(hub: Hub, { link }: TestClient) {
  link.disconnect();
  await expect.poll(() => hub.subscriber).toBeUndefined();
}

const eventsOf = (hub: Hub) => {
  const observed = watch(hub);
  return () => observed.events.flatMap((seen) => (seen.type === "event" ? [seen.event] : []));
};

test("after a reload the page finds the report that it had open", async () => {
  const { hub, kept, first } = await tab();
  await leave(hub, first);
  const published = eventsOf(hub);

  const reports: Link["report"][] = [];
  const { link } = await client({ ...kept, onReport: (report) => void reports.push(report) });
  await expect
    .poll(() => link.report)
    .toEqual({ id: "report-1", status: "registered", versionId: hub.report?.versionId });
  expect(reports.map((report) => report?.id)).toEqual(["report-1"]);
  expect(published()).toEqual([]);

  const texts: string[] = [];
  link.onReportText((text) => void texts.push(text));
  expect(await hub.sendText("Befund zwei")).toMatchObject({ result: "confirmed", status: 200 });
  expect(texts).toEqual(["Befund zwei"]);

  await link.closeReport();
  expect(hub.report).toBeUndefined();
  expect(reports.at(-1)).toBeUndefined();
  expect(published().map((event) => event.event["hub.event"])).toEqual([EVENTS.close]);
});

test.each(["draft", "sign"] as const)(
  "a %s that arrives before the open of the reloaded page is handled",
  async (action) => {
    const { hub, kept, first } = await tab();
    await leave(hub, first);
    // Roy sends the update as soon as the page is back, before the open that the page publishes.
    const outcome = new Promise((resolve) => {
      const stop = hub.observe((event) => {
        if (event.type !== "connect") return;
        stop();
        setImmediate(() =>
          resolve(action === "draft" ? hub.sendText("Befund drei") : hub.setStatus("sign")),
        );
      });
    });

    const { link } = await client({
      ...kept,
      interactive: false,
      permission: async () => "prompt",
    });
    const handled: string[] = [];
    link.onReportText((_, meta) => void handled.push(meta.reportId));
    link.onReportStatus((_, meta) => void handled.push(meta.reportId));
    // The page opens the case on screen at every load.
    void link.openReport(CASE);
    await link.connect();

    expect(await outcome).toMatchObject({ result: "confirmed", status: 200 });
    expect(handled).toEqual(["report-1"]);
    // A draft leaves the report open, and a sign ends with the close.
    const left = action === "draft" ? "report-1" : undefined;
    await expect.poll(() => [link.report?.id, hub.report?.id]).toEqual([left, left]);
  },
);

test("a tab never takes a report that it did not open itself", async () => {
  const { hub, kept, first } = await tab();
  await leave(hub, first);
  const published = eventsOf(hub);
  const observed = watch(hub);

  // Another tab of the same browser shares the pairing, and has a storage of its own.
  const { link } = await client({ keyStore: kept.keyStore });
  expect(await observed.next("answer")).toMatchObject({ eventName: EVENTS.open, status: 202 });
  expect(link.report).toBeUndefined();
  expect(hub.report?.id).toBe("report-1");
  expect(published()).toEqual([]);
});

test("a link never takes a report that another link of its tab opened", async () => {
  const hub = await start();
  // Same-origin frames of one tab share the pairing and the tab's storage, and each is a
  // window of its own to the hub.
  const kept = { keyStore: memoryKeyStore(), storage: memoryStorage() };
  const idle = await client(kept);
  const other = await client({ ...kept, takeOver: true });
  await idle.state("stopped");
  await openReport(other, hub);

  const observed = watch(hub);
  await idle.link.connect({ takeOver: true });
  expect(await observed.next("answer")).toMatchObject({ eventName: EVENTS.open, status: 202 });
  expect(idle.link.report).toBeUndefined();
  expect(await other.state("stopped")).toEqual({ status: "stopped", reason: "replaced" });
});

test("a report that the page closed is not found again after a reload", async () => {
  const { hub, kept, first } = await tab();
  await first.link.closeReport();
  await leave(hub, first);
  // Another window publishes an open under no id that this tab knows.
  const other = { session: await startSession(hub, await pair(hub)) };
  await publish(
    hub,
    other.session,
    buildEvent(hub.topic, EVENTS.open, openContext(buildCase(CASE))),
  );

  const observed = watch(hub);
  const { link } = await client(kept);
  expect(await observed.next("answer")).toMatchObject({ status: 202 });
  expect(link.report).toBeUndefined();
});

test("a page reloaded between its 200 and its close gets no draft over the signed report", async () => {
  const { hub, kept, first } = await tab();
  first.link.onReportStatus(() => {});
  // The page goes away while its close is on the way, and the close never arrives.
  first.browser.intercept = (line) => (line === "POST /hub" ? new Promise(() => {}) : undefined);
  expect(await hub.setStatus("sign")).toMatchObject({ result: "confirmed" });
  await leave(hub, first);

  // The reloaded page has forgotten the sign, and would store a draft as it did before.
  const { link } = await client(kept);
  const texts: string[] = [];
  link.onReportText((text) => void texts.push(text));
  await expect.poll(() => link.report?.id).toBe("report-1");
  await expect(hub.sendText("Befund drei")).rejects.toThrow("Roy publishes nothing more");
  expect(texts).toEqual([]);
});

test("the next page in the tab learns of the report that the page before it had open", async () => {
  const { hub, kept, first } = await tab();
  await leave(hub, first);
  // A navigation keeps the tab's storage, and the new page shows another case.
  const reports: (string | undefined)[] = [];
  const { link } = await client({ ...kept, onReport: (report) => void reports.push(report?.id) });
  await expect.poll(() => reports).toEqual(["report-1"]);

  await link.closeReport();
  await link.openReport({ ...CASE, report: { id: "report-2" } });
  expect(reports).toEqual(["report-1", undefined, "report-2"]);
  expect(hub.report?.id).toBe("report-2");
});
