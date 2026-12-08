import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext } from "../fhir/events.ts";
import type { Hub } from "../hub/hub.ts";
import { connect as connectRaw, publish, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { CASE, gate, useHub } from "./testing.ts";
import type { UpdateMeta } from "./types.ts";

const { opened } = useHub();

const contextRequest = (hub: Hub) => `GET /hub/${hub.topic}`;

/** Publishes an open as another subscriber on the same topic would. */
async function openElsewhere(hub: Hub, reportId: string) {
  const other = await connectRaw(hub, { client: { name: "Other Viewer", version: "1.0.0" } });
  const resources = buildCase({ ...CASE, report: { id: reportId } });
  await publish(hub, other.session, buildEvent(hub.topic, EVENTS.open, openContext(resources)));
  await other.close();
}

test("after a reconnect the client takes the current version from the hub", async () => {
  const { hub, link, browser, state } = await opened();
  const metas: UpdateMeta[] = [];
  link.onReportText((_, meta) => void metas.push(meta));
  const atOpen = link.report?.versionId;

  // Roy publishes a draft that the client misses.
  await hub.fail.offline(true);
  await state("reconnecting");
  void hub.sendText("verpasst");
  const missed = hub.report?.versionId;
  expect(missed).not.toBe(atOpen);
  browser.requests.length = 0;
  await hub.fail.offline(false);
  await state("connected");
  await expect.poll(() => link.report?.versionId, { interval: 2 }).toBe(missed);
  expect(browser.requests.filter((line) => line === contextRequest(hub))).toHaveLength(1);

  browser.requests.length = 0;
  expect(await hub.sendText("Befund")).toMatchObject({ result: "confirmed", status: 200 });
  expect(metas).toMatchObject([{ priorVersionId: missed, versionId: hub.report?.versionId }]);
  expect(browser.requests).toEqual([]);
});

test("an update that follows a version the client does not hold is recovered", async () => {
  const { hub, link, browser } = await opened();
  const texts: string[] = [];
  link.onReportText((text) => void texts.push(text));
  const held = link.report?.versionId;
  // The same report is opened again from elsewhere, which gives it a new version.
  await openElsewhere(hub, "report-1");
  expect(hub.report?.versionId).not.toBe(held);
  expect(link.report?.versionId).toBe(held);

  browser.requests.length = 0;
  expect(await hub.sendText("Befund")).toMatchObject({ result: "confirmed", status: 200 });
  expect(browser.requests).toEqual([contextRequest(hub)]);
  expect(texts).toEqual(["Befund"]);
  expect(link.report?.versionId).toBe(hub.report?.versionId);

  browser.requests.length = 0;
  await hub.sendText("Befund zwei");
  expect(browser.requests).toEqual([]);
});

test("a report that was replaced while the client was away is let go", async () => {
  const { hub, link } = await opened();
  link.disconnect();
  await openElsewhere(hub, "report-2");
  const observed = watch(hub);
  await link.connect();
  await expect.poll(() => link.report).toBeUndefined();
  expect(hub.report?.id).toBe("report-2");
  expect(observed.events.filter(({ type }) => type === "event")).toEqual([]);
});

test("a draft in flight when the socket drops is not answered on the new socket", async () => {
  const { hub, link, state } = await opened({ answerTimeoutMs: 60 });
  const storing = gate();
  const texts: string[] = [];
  link.onReportText(async (text) => {
    texts.push(text);
    if (text === "eins") await storing.passed;
  });
  const observed = watch(hub);
  hub.fail.dropOnNextEvent();
  const first = hub.sendText("eins");
  await state("reconnecting");
  await state("connected");
  storing.open();
  expect(await first).toMatchObject({ result: "unconfirmed" });

  // The draft behind it is handled in order, and it alone is answered.
  const second = await hub.sendText("zwei");
  expect(second).toMatchObject({ result: "confirmed", status: 200 });
  expect(texts).toEqual(["eins", "zwei"]);
  const answered = observed.events.flatMap((event) =>
    event.type === "answer" && event.eventName === EVENTS.update ? [event.eventId] : [],
  );
  expect(answered).toEqual([second.eventId]);
});

test("a sign in flight when the socket drops is confirmed by the close", async () => {
  const { hub, link, state } = await opened();
  const signing = gate();
  let runs = 0;
  link.onReportStatus(async () => {
    runs++;
    await signing.passed;
  });
  hub.fail.dropOnNextEvent();
  const outcome = hub.setStatus("sign", "Befund");
  await state("reconnecting");
  await state("connected");
  expect(hub.report?.statusChange?.result).toBe("pending");

  signing.open();
  expect(await outcome).toMatchObject({ result: "confirmed", by: "close" });
  expect(runs).toBe(1);
  expect(hub.report).toBeUndefined();
  await expect.poll(() => link.report).toBeUndefined();
});

test("after a restart of Roy the open report is published again, as it is stored", async () => {
  const { hub, link, browser, state } = await opened();
  link.onReportText(() => {});
  await hub.sendText("Befund");
  const before = hub.topic;

  hub.fail.restart();
  expect(hub.report).toBeUndefined();
  await state("reconnecting");
  await state("connected");
  await expect
    .poll(() => hub.report, { interval: 2 })
    .toMatchObject({
      id: "report-1",
      status: "partial",
      text: "Befund",
    });
  expect(hub.topic).not.toBe(before);
  await expect.poll(() => link.report?.versionId, { interval: 2 }).toBe(hub.report?.versionId);
  // The new topic held nothing to recover.
  expect(browser.requests).not.toContain(contextRequest(hub));

  expect(await hub.sendText("Befund zwei")).toMatchObject({ result: "confirmed", status: 200 });
});

test("a report closed before Roy restarted is not published again", async () => {
  const { hub, link, state } = await opened();
  await link.closeReport();
  hub.fail.restart();
  await state("reconnecting");
  await state("connected");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(hub.report).toBeUndefined();
});
