import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext } from "../fhir/events.ts";
import type { Hub } from "../hub/hub.ts";
import { connect as connectRaw, publish, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { memoryKeyStore } from "./keys.ts";
import { memoryStorage } from "./node.ts";
import { CASE, openReport, useHub } from "./testing.ts";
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

const eventsOf = (hub: Hub) => {
  const observed = watch(hub);
  return () => observed.events.flatMap((seen) => (seen.type === "event" ? [seen.event] : []));
};

test("after a reload the page finds the report that it had open", async () => {
  const { hub, kept, first } = await tab();
  // A reload ends the page without a close.
  first.link.disconnect();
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

test("a tab never takes a report that it did not open itself", async () => {
  const { hub, kept, first } = await tab();
  first.link.disconnect();
  const published = eventsOf(hub);
  const observed = watch(hub);

  // Another tab of the same browser shares the pairing, and has a storage of its own.
  const { link } = await client({ keyStore: kept.keyStore });
  expect(await observed.next("answer")).toMatchObject({ eventName: EVENTS.open, status: 202 });
  expect(link.report).toBeUndefined();
  expect(hub.report?.id).toBe("report-1");
  expect(published()).toEqual([]);
});

test("a report that the page closed is not found again after a reload", async () => {
  const { hub, kept, first } = await tab();
  await first.link.closeReport();
  first.link.disconnect();
  // Another subscriber publishes an open under no id that this tab knows.
  const other = await connectRaw(hub, { client: { name: "Other Viewer", version: "1.0.0" } });
  await publish(
    hub,
    other.session,
    buildEvent(hub.topic, EVENTS.open, openContext(buildCase(CASE))),
  );
  await other.close();

  const observed = watch(hub);
  const { link } = await client(kept);
  expect(await observed.next("answer")).toMatchObject({ status: 202 });
  expect(link.report).toBeUndefined();
});
