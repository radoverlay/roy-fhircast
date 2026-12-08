import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, closeContext, openContext, syncErrorContext } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import { connect, publish, watch } from "./testing.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, ...options });
  return hub;
}

afterEach(() => hub.close());

const resources = buildCase({
  report: { id: "report-1" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }],
});

const openEvent = () => buildEvent(hub.topic, EVENTS.open, openContext(resources));
const closeEvent = () => buildEvent(hub.topic, EVENTS.close, closeContext(resources, "registered"));

const worklist = { client: { name: "Example Worklist", version: "1" } };

test("an answer counts with its status as a number or a string", async () => {
  await start();
  const subscriber = await connect(hub, worklist);
  const observed = watch(hub);
  const open = openEvent();
  await publish(hub, subscriber.session, open);
  subscriber.answer((await subscriber.event()).id, "202");
  expect(await observed.next("answer")).toEqual({
    type: "answer",
    eventId: open.id,
    eventName: EVENTS.open,
    status: 202,
    subscriber: hub.subscribers[0],
  });

  const close = closeEvent();
  await publish(hub, subscriber.session, close);
  subscriber.answer((await subscriber.event()).id, 500, "The case could not be closed.");
  expect(await observed.next("answer")).toMatchObject({
    eventId: close.id,
    status: 500,
    message: "The case could not be closed.",
  });
});

test("an answer to an unknown id, or a second answer, is ignored", async () => {
  await start();
  const subscriber = await connect(hub);
  const observed = watch(hub);
  await publish(hub, subscriber.session, openEvent());
  const { id } = await subscriber.event();
  subscriber.answer("unknown-id");
  subscriber.socket.send("not json");
  subscriber.answer(id);
  subscriber.answer(id, 500);
  await publish(hub, subscriber.session, closeEvent());
  subscriber.answer((await subscriber.event()).id);
  expect((await observed.next("answer")).eventId).toBe(id);
  expect((await observed.next("answer")).eventName).toBe(EVENTS.close);
});

test("an unanswered event is reported once, kept, and a late answer still counts", async () => {
  await start();
  const subscriber = await connect(hub);
  const observed = watch(hub);
  const open = openEvent();
  await publish(hub, subscriber.session, open);
  await subscriber.event();
  hub.fail.expireAnswers();
  hub.fail.expireAnswers();
  expect(await observed.next("unanswered")).toEqual({
    type: "unanswered",
    eventId: open.id,
    eventName: EVENTS.open,
    subscriber: hub.subscribers[0],
  });
  expect(hub.subscribers).toHaveLength(1);
  expect(subscriber.frames).toEqual([]);

  subscriber.answer(open.id);
  expect(await observed.next("answer")).toMatchObject({ eventId: open.id, status: 200 });
  expect(observed.events.filter(({ type }) => type === "unanswered")).toEqual([]);
  await publish(hub, subscriber.session, closeEvent());
  expect((await subscriber.event()).event["hub.event"]).toBe(EVENTS.close);
});

test("the hub sends no syncerror of its own for an answer, or for the lack of one", async () => {
  await start();
  const subscriber = await connect(hub, worklist);
  const observed = watch(hub);
  await publish(hub, subscriber.session, openEvent());
  subscriber.answer((await subscriber.event()).id, 409, "Another case is open.");
  await observed.next("answer");

  void hub.sendText("Befund");
  subscriber.answer((await subscriber.event()).id, 500);
  await observed.next("answer");

  await publish(hub, subscriber.session, closeEvent());
  await subscriber.event();
  hub.fail.expireAnswers();
  expect(await observed.next("unanswered")).toMatchObject({ eventName: EVENTS.close });
  expect(subscriber.frames).toEqual([]);
});

test("a reason longer than a short line is cut", async () => {
  await start();
  const subscriber = await connect(hub, worklist);
  await publish(hub, subscriber.session, openEvent());
  subscriber.answer((await subscriber.event()).id);
  const outcome = hub.sendText("Befund");
  subscriber.answer((await subscriber.event()).id, 500, "x".repeat(2000));
  expect(await outcome).toMatchObject({ result: "failed", reason: "x".repeat(500) });
});

test("a syncerror that a subscriber publishes is broadcast", async () => {
  await start();
  const sender = await connect(hub, worklist);
  const event = buildEvent(
    hub.topic,
    EVENTS.syncError,
    syncErrorContext({ diagnostics: "The report could not be stored.", eventId: "event-1" }),
  );
  expect((await publish(hub, sender.session, event)).status).toBe(202);
  expect(await sender.event()).toEqual(JSON.parse(JSON.stringify(event)));

  const empty = buildEvent(hub.topic, EVENTS.syncError, []);
  expect((await publish(hub, sender.session, empty)).status).toBe(400);
});
