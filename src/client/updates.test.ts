import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import {
  buildEvent,
  closeContext,
  openContext,
  statusEventOf,
  updateContext,
} from "../fhir/events.ts";
import type { Hub } from "../hub/hub.ts";
import { connect as connectRaw, publish, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { ACTION_STATUS, type StatusAction } from "../protocol/status.ts";
import { Failure, Refusal } from "./reports.ts";
import { CASE, CLIENT_APP, gate, openReport, useHub } from "./testing.ts";
import type { StatusMeta, UpdateMeta } from "./types.ts";

const { start, client, opened } = useHub();

/** The versions of the latest update, as a handler should receive them. */
const versions = (hub: Hub, priorVersionId: string | undefined) => ({
  reportId: "report-1",
  versionId: hub.report?.versionId,
  priorVersionId,
});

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
  const { hub, link } = await opened();
  // A handler that was removed, and one that a later handler replaced, are both gone.
  const first = link.onReportText(() => {});
  const removeText = link.onReportText(() => {});
  first();
  expect(await hub.sendText("Befund")).toMatchObject({ result: "confirmed", status: 200 });
  removeText();
  link.onReportStatus(() => {})();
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
    throw new Failure("The report could not be stored.");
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

test("the message of any other error stays in the page", async () => {
  const { hub, link, socket } = await opened();
  link.onReportText(() => {
    throw new Error("Could not save the report of Test Patient.");
  });
  link.onReportStatus(() => Promise.reject(new TypeError("TEST-0001 is not a function")));
  const generic = { result: "failed", status: 500, reason: "The subscriber failed." };
  expect(await hub.sendText("Befund")).toMatchObject(generic);
  expect(await hub.setStatus("sign")).toMatchObject(generic);
  expect(JSON.stringify(socket.sent)).not.toMatch(/Test Patient|TEST-0001/);
});

test("two drafts in quick succession are stored one after the other", async () => {
  const { hub, link, received } = await opened();
  const first = gate();
  const steps: string[] = [];
  link.onReportText(async (text) => {
    steps.push(`start ${text}`);
    if (text === "eins") await first.passed;
    steps.push(`end ${text}`);
  });
  const observed = watch(hub);
  const outcomes = [hub.sendText("eins"), hub.sendText("zwei")];
  // Both drafts have arrived, and the second waits for the first.
  await expect.poll(() => received(EVENTS.update), { interval: 2 }).toBe(2);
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
      context: closeContext(buildCase(CASE), ACTION_STATUS[action], outcome.eventId),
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
    if (!working) throw new Failure("The signing service is not available.");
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
  const hub = await start();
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
  const sign = hub.setStatus("sign", "Befund");
  await expect.poll(() => connected.received(EVENTS.update), { interval: 2 }).toBe(1);
  hub.fail.expireAnswers();
  const { eventId, result } = await sign;
  expect(result).toBe("unconfirmed");
  void hub.retry();
  await expect.poll(() => connected.received(EVENTS.update), { interval: 2 }).toBe(2);
  expect(runs).toBe(1);

  // The sign and its retry are each answered, and the report is closed once.
  connected.socket.sent.length = 0;
  signing.open();
  const answer = { id: eventId, status: 200 };
  await expect
    .poll(() => connected.socket.sent.slice(0, 2), { interval: 2 })
    .toEqual([answer, answer]);
  await expect.poll(() => connected.link.report).toBeUndefined();
  expect(runs).toBe(1);
  expect(observed.events.filter(({ type }) => type === "event")).toHaveLength(1);
});

/** The status event that each close names, for the closes that the hub accepted. */
function namedByCloses(hub: Hub) {
  const observed = watch(hub);
  return () =>
    observed.events.flatMap((seen) =>
      seen.type === "event" && seen.event.event["hub.event"] === EVENTS.close
        ? [statusEventOf(seen.event.event.context[0]?.resource ?? {})]
        : [],
    );
}

test("a close during a status change waits for it, and names it when it succeeded", async () => {
  const { hub, link, browser } = await opened();
  const step = gate();
  let running = false;
  link.onReportStatus(() => {
    running = true;
    return step.passed;
  });
  const closed = namedByCloses(hub);
  const sign = hub.setStatus("sign", "Befund");
  await expect.poll(() => running).toBe(true);
  const sent = browser.requests.length;

  // The case leaves the screen while the backend signs.
  const left = link.closeReport();
  await new Promise(setImmediate);
  expect(browser.requests).toHaveLength(sent);
  expect(link.report?.id).toBe("report-1");

  step.open();
  expect(await sign).toMatchObject({ result: "confirmed", by: "answer" });
  await left;
  expect(hub.report).toBeUndefined();
  expect(closed()).toEqual([(await sign).eventId]);
});

test("a close during a status change that fails follows as a plain close", async () => {
  const { hub, link } = await opened();
  const step = gate();
  let running = false;
  link.onReportStatus(async () => {
    running = true;
    await step.passed;
    throw new Refusal("The report is locked.");
  });
  const closed = namedByCloses(hub);
  const sign = hub.setStatus("sign");
  await expect.poll(() => running).toBe(true);
  const left = link.closeReport();
  step.open();
  expect(await sign).toMatchObject({ result: "failed", reason: "The report is locked." });
  await left;
  expect(hub.report).toBeUndefined();
  expect(closed()).toEqual([undefined]);
});

test("an update that arrives once the page asked for the close is only received", async () => {
  const { hub, link, browser } = await opened();
  const texts: string[] = [];
  link.onReportText((text) => void texts.push(text));
  // The close is on its way when Roy sends the draft.
  browser.intercept = (line) => (line === "POST /hub" ? new Promise(() => {}) : undefined);
  void link.closeReport();
  expect(await hub.sendText("Befund")).toMatchObject({ result: "confirmed", status: 202 });
  expect(await hub.setStatus("sign")).toMatchObject({ result: "failed" });
  expect(texts).toEqual([]);
});

test("once a status change succeeded, the report takes no later update", async () => {
  const { hub, link, socket, received } = await opened();
  const signing = gate();
  const texts: string[] = [];
  let signs = 0;
  link.onReportText((text) => void texts.push(text));
  link.onReportStatus(async () => {
    signs++;
    await signing.passed;
  });
  const sign = hub.setStatus("sign", "Befund");
  await expect.poll(() => received(EVENTS.update), { interval: 2 }).toBe(1);

  // A draft and a second sign that were already on their way arrive behind the sign.
  const late = (["draft", "sign"] as const).map((action, index) => {
    const facts = { reportId: "report-1", patientId: "patient-1", action, text: "zu spät" };
    const made = { versionId: `late-${index + 1}`, priorVersionId: `late-${index}` };
    return buildEvent(hub.topic, EVENTS.update, updateContext(facts), made);
  });
  if (late[0]) late[0].event["context.priorVersionId"] = hub.report?.versionId;
  for (const event of late) socket.deliver(event);
  signing.open();

  expect(await sign).toMatchObject({ result: "confirmed" });
  const refusals = late.map(({ id }) => ({ id, status: 409 }));
  await expect
    .poll(() => socket.sent.filter((frame) => late.some(({ id }) => Object(frame).id === id)))
    .toMatchObject(refusals);
  expect(texts).toEqual([]);
  expect(signs).toBe(1);
  await expect.poll(() => link.report).toBeUndefined();
});

test("a report opened again while it is signed is still closed with the new status", async () => {
  const { hub, link } = await opened();
  const signing = gate();
  link.onReportStatus(() => signing.passed);
  const observed = watch(hub);
  const sign = hub.setStatus("sign", "Befund");
  await observed.next("report");
  await link.openReport(CASE);
  signing.open();

  expect(await sign).toMatchObject({ result: "confirmed" });
  await expect.poll(() => hub.report).toBeUndefined();
  const closes = observed.events.flatMap((event) =>
    event.type === "event" && event.event.event["hub.event"] === EVENTS.close ? [event.event] : [],
  );
  expect(closes).toMatchObject([
    { event: { context: [{ key: "report", resource: { status: "final" } }, {}, {}] } },
  ]);
});

test("an update for a report that this link does not have open is only received", async () => {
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

  // The other subscriber may have the report open, so this one does not fail the update.
  const answers: unknown[] = [];
  hub.observe((event) => {
    if (event.type === "answer" && event.eventName === EVENTS.update) answers.push(event);
  });
  void hub.sendText("Befund");
  await expect
    .poll(() => answers, { interval: 2 })
    .toMatchObject([{ status: 202, subscriber: { name: CLIENT_APP.name } }]);
  expect(drafts).toBe(0);
  await other.close();
});
