import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, closeContext, openContext } from "../fhir/events.ts";
import type { Hub } from "../hub/hub.ts";
import { connect as connectRaw, publish, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { ACTION_STATUS, type StatusAction } from "../protocol/status.ts";
import { Refusal } from "./reports.ts";
import { CASE, openReport, useHub } from "./testing.ts";
import type { StatusMeta, UpdateMeta } from "./types.ts";

const { start, client } = useHub();

/** A hub and a client that has a report open. */
async function opened() {
  const hub = await start();
  const connected = await client();
  await openReport(connected, hub);
  return { hub, ...connected };
}

/** The versions of the latest update, as a handler should receive them. */
const versions = (hub: Hub, priorVersionId: string | undefined) => ({
  reportId: "report-1",
  versionId: hub.report?.versionId,
  priorVersionId,
});

/** A handler step that a test finishes by hand. */
function gate() {
  const made = { passed: Promise.resolve(), open() {} };
  made.passed = new Promise<void>((resolve) => {
    made.open = resolve;
  });
  return made;
}

test("a draft goes to the handler, and Roy learns that it is stored", async () => {
  const { hub, link } = await opened();
  const drafts: [string, UpdateMeta][] = [];
  link.onReportText(async (text, meta) => void drafts.push([text, meta]));
  const before = hub.report?.versionId;

  const outcome = await hub.sendText("Befund\nZeile zwei");
  expect(outcome).toEqual({
    eventId: outcome.eventId,
    result: "confirmed",
    by: "answer",
    status: 200,
  });
  expect(drafts).toEqual([
    ["Befund\nZeile zwei", { eventId: outcome.eventId, ...versions(hub, before) }],
  ]);
  expect(link.report).toEqual({
    id: "report-1",
    status: "partial",
    versionId: hub.report?.versionId,
  });
});

test("without a handler a draft is only received, and a status change fails", async () => {
  const { hub } = await opened();
  expect(await hub.sendText("Befund")).toMatchObject({ result: "confirmed", status: 202 });
  expect(await hub.setStatus("sign")).toMatchObject({
    result: "failed",
    status: 501,
    reason: "The subscriber does not handle status changes.",
  });
  expect(hub.report?.id).toBe("report-1");
});

test("a draft handler that throws fails or refuses the draft, with its message", async () => {
  const { hub, link } = await opened();
  link.onReportText(() => {
    throw new Error("The report could not be stored.");
  });
  expect(await hub.sendText("Befund")).toMatchObject({
    result: "failed",
    status: 500,
    reason: "The report could not be stored.",
  });
  link.onReportText(async () => {
    throw new Refusal("The report is locked by another user.");
  });
  expect(await hub.sendText("Befund")).toMatchObject({
    result: "failed",
    status: 409,
    reason: "The report is locked by another user.",
  });
  expect(link.report?.status).toBe("registered");
});

test("two drafts in quick succession are stored one after the other", async () => {
  const { hub, link } = await opened();
  const first = gate();
  const steps: string[] = [];
  link.onReportText(async (text) => {
    steps.push(`start ${text}`);
    if (text === "eins") await first.passed;
    steps.push(`end ${text}`);
  });
  const observed = watch(hub);
  const outcomes = [hub.sendText("eins"), hub.sendText("zwei")];
  await expect.poll(() => steps, { interval: 2 }).toEqual(["start eins"]);
  // Both drafts have arrived, and the second waits for the first.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(steps).toEqual(["start eins"]);
  expect(observed.events.filter(({ type }) => type === "answer")).toEqual([]);

  first.open();
  const [one, two] = await Promise.all(outcomes);
  expect(steps).toEqual(["start eins", "end eins", "start zwei", "end zwei"]);
  expect([one, two]).toMatchObject([
    { result: "confirmed", status: 200 },
    { result: "confirmed", status: 200 },
  ]);
  const answers = [await observed.next("answer"), await observed.next("answer")];
  expect(answers.map(({ eventId }) => eventId)).toEqual([one?.eventId, two?.eventId]);
  expect(link.report?.versionId).toBe(hub.report?.versionId);
});

test.each<StatusAction>(["sign", "preliminary", "addendum", "discard"])(
  "a %s is performed, confirmed and followed by a close",
  async (action) => {
    const { hub, link } = await opened();
    link.onReportText(() => {});
    await hub.sendText("Befund");
    const changes: [StatusAction, StatusMeta][] = [];
    link.onReportStatus(async (performed, meta) => void changes.push([performed, meta]));
    const before = hub.report?.versionId;
    const observed = watch(hub);

    const outcome = await hub.setStatus(action);
    expect(outcome).toMatchObject({ result: "confirmed", by: "answer", status: 200 });
    const text = action === "discard" ? {} : { text: "Befund" };
    expect(changes).toEqual([
      [action, { eventId: outcome.eventId, ...versions(hub, before), ...text }],
    ]);

    const close = await observed.next("event");
    expect(close.status).toBe(202);
    expect(close.event.event).toMatchObject({
      "hub.event": EVENTS.close,
      context: closeContext(buildCase(CASE), ACTION_STATUS[action]),
    });
    expect(hub.report).toBeUndefined();
    await expect.poll(() => link.report).toBeUndefined();
  },
);

test("a status change that fails keeps the case open, and a retry runs it again", async () => {
  const { hub, link } = await opened();
  const ids: string[] = [];
  let working = false;
  link.onReportStatus(async (_, { eventId }) => {
    ids.push(eventId);
    if (!working) throw new Error("The signing service is not available.");
  });
  const observed = watch(hub);
  const failed = await hub.setStatus("sign", "Befund");
  expect(failed).toMatchObject({
    result: "failed",
    status: 500,
    reason: "The signing service is not available.",
  });
  expect(hub.report?.statusChange).toMatchObject({ action: "sign", result: "failed" });
  expect(link.report).toMatchObject({ id: "report-1", status: "registered" });
  expect(observed.events.filter(({ type }) => type === "event")).toEqual([]);

  working = true;
  expect(await hub.retry()).toMatchObject({ eventId: failed.eventId, result: "confirmed" });
  expect(ids).toEqual([failed.eventId, failed.eventId]);
  expect((await observed.next("event")).event.event["hub.event"]).toBe(EVENTS.close);
});

test("a status handler may refuse", async () => {
  const { hub, link } = await opened();
  link.onReportStatus(() => {
    throw new Refusal("The report was already signed elsewhere.");
  });
  expect(await hub.setStatus("sign", "Befund")).toMatchObject({
    result: "failed",
    status: 409,
    reason: "The report was already signed elsewhere.",
  });
});

test("a retry does not run a handler that is still running, or one that succeeded", async () => {
  const hub = await start({ answerTimeoutMs: 40 });
  const connected = await client();
  await openReport(connected, hub);
  const signing = gate();
  let runs = 0;
  connected.link.onReportStatus(async () => {
    runs++;
    await signing.passed;
  });
  const observed = watch(hub);

  // Roy gives up waiting and retries while the subscriber is still signing.
  const unconfirmed = await hub.setStatus("sign", "Befund");
  expect(unconfirmed).toEqual({ eventId: unconfirmed.eventId, result: "unconfirmed" });
  const retried = hub.retry();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runs).toBe(1);

  signing.open();
  expect(await retried).toMatchObject({ eventId: unconfirmed.eventId, result: "confirmed" });
  // The sign and its retry are each answered, and the report is closed once.
  await expect.poll(() => connected.link.report).toBeUndefined();
  await observed.next("answer");
  await observed.next("answer");
  expect(runs).toBe(1);
  expect(observed.events.filter(({ type }) => type === "event")).toHaveLength(1);
});

test("an update for a report that this link does not have open is refused", async () => {
  const { hub, link } = await opened();
  let drafts = 0;
  link.onReportText(() => {
    drafts++;
  });
  // Another subscriber opens a different report on the same topic.
  const other = await connectRaw(hub, { client: { name: "Other Viewer", version: "1.0.0" } });
  const resources = buildCase({ ...CASE, report: { id: "report-2" } });
  await publish(hub, other.session, buildEvent(hub.topic, EVENTS.open, openContext(resources)));
  expect(hub.report?.id).toBe("report-2");

  expect(await hub.sendText("Befund")).toMatchObject({
    result: "failed",
    status: 409,
    reason: "The report is not open here.",
  });
  expect(drafts).toBe(0);
  await other.close();
});
