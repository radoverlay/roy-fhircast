import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext } from "../fhir/events.ts";
import { EVENTS, PATHS } from "../protocol/constants.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import {
  connect,
  currentContext,
  ORIGIN,
  pair,
  publish,
  request,
  startSession,
  subscribe,
  type TestSubscriber,
  watch,
} from "./testing.ts";
import type { WireMessage } from "./types.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, ...options });
  return hub;
}

afterEach(() => hub.close());

const resources = buildCase({
  report: { id: "report-1", text: "Vorbefund" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }],
});

/** Opens a report as the subscriber, and gives the broadcast open event. */
async function open(subscriber: TestSubscriber) {
  const observed = watch(hub);
  await publish(
    hub,
    subscriber.session,
    buildEvent(hub.topic, EVENTS.open, openContext(resources)),
  );
  const event = await subscriber.event();
  subscriber.answer(event.id);
  await observed.next("answer");
  observed.stop();
  return event;
}

test("a dropped socket can be replaced under a new session, on the same topic", async () => {
  await start();
  const subscriber = await connect(hub);
  const opened = await open(subscriber);
  const observed = watch(hub);
  hub.fail.dropSockets();
  await subscriber.closed;
  await observed.next("disconnect");
  expect(hub.subscriber).toBeUndefined();

  const session = await startSession(hub, subscriber.pairing);
  expect(session["hub.topic"]).toBe(subscriber.session["hub.topic"]);
  const again = await subscribe(hub, session);
  expect(await again.event()).toEqual(opened);
  expect((await currentContext(hub, session))["context.versionId"]).toBe(hub.report?.versionId);
});

test("a socket dropped on the next event leaves it unanswered, for Roy to retry", async () => {
  await start();
  const subscriber = await connect(hub);
  const opened = await open(subscriber);
  hub.fail.dropOnNextEvent();
  const outcome = hub.setStatus("sign", "Befund");
  const event = await subscriber.event();
  await subscriber.closed;
  hub.fail.expireAnswers();
  expect(await outcome).toEqual({ eventId: event.id, result: "unconfirmed" });

  const again = await subscribe(hub, await startSession(hub, subscriber.pairing));
  expect(await again.event()).toEqual(opened);
  again.answer(opened.id);
  const retried = hub.retry();
  expect(await again.event()).toEqual(event);
  again.answer(event.id);
  expect(await retried).toMatchObject({ eventId: event.id, result: "confirmed" });
  expect(hub.subscriber).toBeDefined();
});

test("an offline hub refuses connections, and comes back on the same port and topic", async () => {
  await start();
  const subscriber = await connect(hub);
  await hub.fail.offline(true);
  await subscriber.closed;
  await expect(request(hub, PATHS.configuration)).rejects.toThrow("fetch failed");
  await hub.fail.offline(true);

  await hub.fail.offline(false);
  expect((await request(hub, PATHS.configuration)).status).toBe(200);
  const session = await startSession(hub, subscriber.pairing);
  expect(session["hub.url"]).toBe(subscriber.session["hub.url"]);
  expect(session["hub.topic"]).toBe(subscriber.session["hub.topic"]);
  await hub.fail.offline(true);
});

test("a wrong hub proof is caught by the client's check", async () => {
  await start();
  const pairing = await pair(hub);
  hub.fail.wrongHubProof(true);
  await expect(startSession(hub, pairing)).rejects.toThrow("The hub proof is wrong.");
  hub.fail.wrongHubProof(false);
  expect((await startSession(hub, pairing))["hub.topic"]).toBe(hub.topic);
});

test("a forgotten pairing answers 401 until the subscriber pairs again", async () => {
  await start();
  const keptPairing = await pair(hub);
  const kept = { session: await startSession(hub, keptPairing) };
  const forgotten = await connect(hub);
  // A subscription that was made under another pairing stays.
  hub.fail.forgetPairing((await pair(hub)).pairingId);
  expect(hub.subscriber).toBeDefined();
  hub.fail.forgetPairing(forgotten.pairing.pairingId);
  // The socket under the forgotten pairing ends, so that the website receives nothing more.
  expect(await forgotten.next()).toMatchObject({
    kind: "denial",
    frame: { "hub.reason": "The pairing was forgotten." },
  });
  await forgotten.closed;
  expect(hub.subscriber).toBeUndefined();
  expect((await currentContext(hub, kept.session)).context).toEqual([]);
  await expect(currentContext(hub, forgotten.session)).rejects.toThrow("401");
  await expect(startSession(hub, forgotten.pairing)).rejects.toThrow("401");
  await startSession(hub, await pair(hub));

  hub.fail.forgetPairing();
  await expect(startSession(hub, keptPairing)).rejects.toThrow("401");
});

test("expired tokens answer 401, the socket stays, and a new session needs no pairing", async () => {
  await start();
  const subscriber = await connect(hub);
  await open(subscriber);
  hub.fail.expireTokens();
  await expect(currentContext(hub, subscriber.session)).rejects.toThrow("401");

  const outcome = hub.sendText("Befund");
  subscriber.answer((await subscriber.event()).id);
  expect((await outcome).result).toBe("confirmed");
  const session = await startSession(hub, subscriber.pairing);
  expect(session["hub.topic"]).toBe(hub.topic);
  expect((await currentContext(hub, session))["context.versionId"]).toBe(hub.report?.versionId);
});

test("a restart ends the subscriptions and gives a new, empty topic", async () => {
  await start();
  const subscriber = await connect(hub);
  await open(subscriber);
  const before = hub.topic;
  const pending = hub.setStatus("sign");
  const sign = await subscriber.event();
  const observed = watch(hub);
  hub.fail.restart();
  expect(await pending).toEqual({ eventId: sign.id, result: "unconfirmed" });
  expect(await subscriber.next()).toEqual({
    kind: "denial",
    frame: {
      "hub.mode": "denied",
      "hub.topic": before,
      "hub.events": subscriber.confirmation["hub.events"],
      "hub.reason": "The Roy session ended.",
    },
  });
  await subscriber.closed;
  expect(observed.events).toContainEqual({ type: "report", report: undefined });
  expect(hub.report).toBeUndefined();
  await expect(currentContext(hub, subscriber.session)).rejects.toThrow("401");

  const session = await startSession(hub, subscriber.pairing);
  expect(session["hub.topic"]).toBe(hub.topic);
  expect(session["hub.topic"]).not.toBe(before);
  expect(await currentContext(hub, session)).toEqual({ "context.type": "", context: [] });
  await expect(hub.retry()).rejects.toThrow("There is no status change to retry.");
});

// The file system takes seconds on a machine that is busy.
test("pairings kept in a file survive a restart of the stand-in", { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "roy-fhircast-"));
  const pairingsFile = join(directory, "pairings.json");
  try {
    await start({ pairingsFile });
    const pairing = await pair(hub);
    await hub.close();
    await start({ pairingsFile, pairing: "deny" });
    expect((await startSession(hub, pairing))["hub.topic"]).toBe(hub.topic);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("a tap sees each request with its answer, and each frame in both directions", async () => {
  await start();
  const messages: WireMessage[] = [];
  hub.tap((message) => messages.push(message));
  const subscriber = await connect(hub);

  const requests = messages.flatMap((message) => (message.kind === "request" ? [message] : []));
  expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "POST /pair",
    "POST /session",
    "POST /session/confirm",
    "POST /hub",
  ]);
  const subscribed = requests[3];
  expect(subscribed).toMatchObject({ origin: ORIGIN, token: subscriber.session.access_token });
  expect(new URLSearchParams(subscribed?.body).get("hub.topic")).toBe(hub.topic);
  expect(await subscribed?.reply).toMatchObject({ status: 202 });

  hub.fail.sendFrame({ example: "a frame of no known kind" });
  subscriber.socket.send("not a frame");
  await expect
    .poll(() => messages.flatMap((message) => (message.kind === "frame" ? [message] : [])))
    .toEqual([
      { kind: "frame", from: "hub", data: JSON.stringify(subscriber.confirmation) },
      { kind: "frame", from: "hub", data: '{"example":"a frame of no known kind"}' },
      { kind: "frame", from: "subscriber", data: "not a frame" },
    ]);
});
