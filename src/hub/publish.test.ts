import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, closeContext, openContext, updateContext } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import type { EventEnvelope } from "../protocol/messages.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import {
  connect,
  currentContext,
  pair,
  publish,
  request,
  startSession,
  subscribe,
  type TestSubscriber,
} from "./testing.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { HubEvent } from "./types.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, answerTimeoutMs: 1000, ...options });
  return hub;
}

afterEach(() => hub.close());

function resources(reportId = "report-1") {
  return buildCase({
    report: { id: reportId, text: "Vorbefund" },
    patient: { id: "TEST-0001", name: "Test Patient" },
    studies: [{ accession: "ACC-0001" }],
  });
}

const openEvent = (reportId?: string) =>
  buildEvent(hub.topic, EVENTS.open, openContext(resources(reportId)));

const closeEvent = (reportId?: string) =>
  buildEvent(hub.topic, EVENTS.close, closeContext(resources(reportId), "partial"));

function updateEvent(versionId: string | undefined, text = "Befund", reportId = "report-1") {
  const context = updateContext({ reportId, patientId: "patient-1", action: "draft", text });
  return buildEvent(hub.topic, EVENTS.update, context, { versionId });
}

/** Publishes an accepted event, and takes its broadcast from the publisher's own socket. */
async function accepted(subscriber: TestSubscriber, event: EventEnvelope) {
  expect((await publish(hub, subscriber.session, event)).status).toBe(202);
  const broadcast = await subscriber.event();
  subscriber.answer(broadcast.id);
  return broadcast;
}

/** Roy publishes a draft, and the subscriber takes its broadcast and answers it. */
async function drafted(subscriber: TestSubscriber, text = "Befund") {
  const outcome = hub.sendText(text);
  const broadcast = await subscriber.event();
  subscriber.answer(broadcast.id);
  await outcome;
  return broadcast;
}

test("an open is broadcast to every subscriber, the sender included, with a version", async () => {
  await start();
  const sender = await connect(hub);
  const other = await connect(hub, { client: { name: "Example Viewer", version: "1" } });
  const event = openEvent();
  expect((await publish(hub, sender.session, event)).status).toBe(202);
  const broadcast = await sender.event();
  expect(await other.event()).toEqual(broadcast);
  expect(broadcast).toMatchObject({ id: event.id, timestamp: event.timestamp });
  expect(broadcast.event.context).toEqual(JSON.parse(JSON.stringify(event.event.context)));
  expect(broadcast.event["context.versionId"]).toBe(hub.report?.versionId);
  expect(hub.report).toMatchObject({ id: "report-1", status: "registered", text: "Vorbefund" });
});

test("publishing needs a valid token and the token's topic", async () => {
  await start({ tokenLifetimeSeconds: 0 });
  const expired = await startSession(hub, await pair(hub));
  expect(expired.expires_in).toBe(0);
  expect((await publish(hub, expired, openEvent())).status).toBe(401);
  await hub.close();

  await start();
  const { session } = await connect(hub);
  const post = async (json: unknown, token?: string) =>
    (await request(hub, hub.url, { token, json })).status;
  expect(await post(openEvent())).toBe(401);
  expect(await post(openEvent(), "not-a-token")).toBe(401);
  const elsewhere = openEvent();
  elsewhere.event["hub.topic"] = "another-topic";
  expect(await post(elsewhere, session.access_token)).toBe(400);
  expect(await post({ id: "event-1" }, session.access_token)).toBe(400);
  expect(await post("not an event", session.access_token)).toBe(400);
  expect(hub.report).toBeUndefined();
});

test("an event that lacks a context key answers 400 and is not broadcast", async () => {
  await start();
  const subscriber = await connect(hub);
  const event = openEvent();
  event.event.context = event.event.context.filter((entry) => entry.key !== "patient");
  expect((await publish(hub, subscriber.session, event)).status).toBe(400);
  await accepted(subscriber, openEvent());
  expect(subscriber.frames).toEqual([]);
});

test("a close for another report answers 409 and is not broadcast", async () => {
  await start();
  const subscriber = await connect(hub);
  expect((await publish(hub, subscriber.session, closeEvent())).status).toBe(409);
  await accepted(subscriber, openEvent());
  expect((await publish(hub, subscriber.session, closeEvent("report-2"))).status).toBe(409);
  await accepted(subscriber, closeEvent());
  expect(subscriber.frames).toEqual([]);
});

test("an update from a subscriber answers 403, whatever it holds", async () => {
  await start();
  const subscriber = await connect(hub);
  const open = await accepted(subscriber, openEvent());
  const opened = open.event["context.versionId"];
  const status = async (event: EventEnvelope) =>
    (await publish(hub, subscriber.session, event)).status;
  expect(await status(updateEvent(opened))).toBe(403);
  expect(await status(updateEvent(undefined))).toBe(403);
  expect(await status(updateEvent(opened, "Befund", "report-2"))).toBe(403);
  expect(hub.report).toMatchObject({ status: "registered", versionId: opened });
  expect(subscriber.frames).toEqual([]);
});

test("each update from Roy is broadcast with a new version and the one before it", async () => {
  await start();
  const subscriber = await connect(hub);
  const open = await accepted(subscriber, openEvent());
  const opened = open.event["context.versionId"];
  const update = await drafted(subscriber);
  expect(update.event["context.priorVersionId"]).toBe(opened);
  expect(update.event["context.versionId"]).not.toBe(opened);
  expect(hub.report).toMatchObject({ status: "partial", text: "Befund" });
  const next = await drafted(subscriber, "Befund 2");
  expect(next.event["context.priorVersionId"]).toBe(update.event["context.versionId"]);
  expect(subscriber.frames).toEqual([]);
});

test("get current context follows the open, the updates and the close", async () => {
  await start();
  const subscriber = await connect(hub);
  const { session } = subscriber;
  expect(await currentContext(hub, session)).toEqual({ "context.type": "", context: [] });

  const open = await accepted(subscriber, openEvent());
  const opened = await currentContext(hub, session);
  expect(opened["context.type"]).toBe("DiagnosticReport");
  expect(opened["context.versionId"]).toBe(open.event["context.versionId"]);
  expect(opened.context.slice(0, -1)).toEqual(open.event.context);
  expect(opened.context.at(-1)).toEqual({
    key: "content",
    resource: { resourceType: "Bundle", type: "collection" },
  });

  const update = await drafted(subscriber);
  const updated = await currentContext(hub, session);
  expect(updated["context.versionId"]).toBe(update.event["context.versionId"]);
  expect(updated.context.at(-1)?.resource).toMatchObject({
    entry: [{ resource: { resourceType: "DiagnosticReport", id: "report-1", status: "partial" } }],
  });

  await accepted(subscriber, closeEvent());
  expect(await currentContext(hub, session)).toEqual({ "context.type": "", context: [] });
  expect(hub.report).toBeUndefined();
});

test("get current context needs a token and the token's topic", async () => {
  await start();
  const { session } = await connect(hub);
  const token = session.access_token;
  expect((await request(hub, `${hub.url}/${hub.topic}`)).status).toBe(401);
  expect((await request(hub, `${hub.url}/another-topic`, { token })).status).toBe(400);
});

test("a new subscription is sent the current open event", async () => {
  await start();
  const first = await connect(hub);
  const open = await accepted(first, openEvent());
  await drafted(first);
  const second = await subscribe(hub, first.session);
  expect(await second.event()).toEqual(open);
  await accepted(first, closeEvent());
  second.frames.length = 0;
  const third = await subscribe(hub, first.session);
  await accepted(first, openEvent("report-2"));
  expect((await third.event()).event.context[0]?.resource?.id).toBe("report-2");
});

test("a subscriber receives only the events it subscribed to", async () => {
  await start();
  const all = await connect(hub);
  const some = await subscribe(hub, all.session, { events: "diagnosticreport-CLOSE" });
  await accepted(all, openEvent());
  const close = await accepted(all, closeEvent());
  expect(await some.event()).toEqual(close);
});

test("event names compare without regard to case, and unknown ones are ignored", async () => {
  await start();
  const subscriber = await connect(hub);
  const open = openEvent();
  open.event["hub.event"] = "DIAGNOSTICREPORT-open";
  await accepted(subscriber, open);
  expect(hub.report?.id).toBe("report-1");
  const unknown = openEvent();
  unknown.event["hub.event"] = "Example-unknown";
  expect((await publish(hub, subscriber.session, unknown)).status).toBe(202);
  await accepted(subscriber, closeEvent());
  expect(subscriber.frames).toEqual([]);
});

test("observers see each published event and the report, and the log holds no contents", async () => {
  const entries: LogEntry[] = [];
  await start({ log: (entry) => entries.push(entry) });
  const subscriber = await connect(hub);
  const seen: HubEvent[] = [];
  hub.observe((event) => seen.push(event));
  const open = await accepted(subscriber, openEvent());
  const refused = closeEvent("report-2");
  await publish(hub, subscriber.session, refused);
  await accepted(subscriber, closeEvent());

  const info = hub.subscribers[0];
  expect(seen.filter(({ type }) => type !== "answer")).toMatchObject([
    { type: "event", event: open, status: 202, subscriber: info },
    { type: "report", report: { id: "report-1", versionId: open.event["context.versionId"] } },
    { type: "event", event: { id: refused.id }, status: 409 },
    { type: "event", status: 202 },
    { type: "report", report: undefined },
  ]);
  expect(entries).toContainEqual({
    what: "published",
    name: EVENTS.open,
    id: open.id,
    status: 202,
  });
  expect(entries).toContainEqual({ what: "sent", name: EVENTS.open, id: open.id });
  expect(entries).toContainEqual({ what: "answer", name: EVENTS.open, id: open.id, status: 200 });
  const logged = JSON.stringify(entries);
  for (const content of ["Vorbefund", "TEST-0001", "Test Patient", "ACC-0001", "Kim Example"]) {
    expect(logged).not.toContain(content);
  }
});
