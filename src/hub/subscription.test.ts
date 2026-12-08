import { afterEach, expect, test, vi } from "vitest";
import { EVENTS, PATHS } from "../protocol/constants.ts";
import type { SubscribeResponse } from "../protocol/messages.ts";
import { MAX_BODY_BYTES } from "./http.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import { answer, connect, openSocket, pair, request, startSession, subscribe } from "./testing.ts";
import type { HubEvent } from "./types.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, ...options });
  return hub;
}

afterEach(() => {
  vi.useRealTimers();
  return hub.close();
});

const ALL_EVENTS = Object.values(EVENTS).join(",");

function subscribeForm(topic = hub.topic) {
  return {
    "hub.channel.type": "websocket",
    "hub.mode": "subscribe",
    "hub.topic": topic,
    "hub.events": ALL_EVENTS,
  };
}

test("a subscription gives an unguessable socket address and is confirmed on it", async () => {
  await start();
  const subscriber = await connect(hub);
  const prefix = `ws://127.0.0.1:${hub.port}/hub/ws/`;
  expect(subscriber.endpoint.startsWith(prefix)).toBe(true);
  expect(subscriber.endpoint.slice(prefix.length)).toMatch(/^[0-9a-f-]{36}$/);
  expect(subscriber.confirmation).toEqual({
    "hub.mode": "subscribe",
    "hub.topic": hub.topic,
    "hub.events": ALL_EVENTS,
    "hub.lease_seconds": 86_400,
  });
});

const TAKEN = { "roy.reason": "taken", "hub.reason": "The topic already has a subscription." };

const REPLACED = {
  kind: "denial",
  frame: {
    "hub.mode": "denied",
    "hub.topic": expect.any(String),
    "hub.events": ALL_EVENTS,
    "hub.reason": "Another subscription replaced this one.",
    "roy.reason": "replaced",
  },
};

test("a topic has one subscription, and another request is refused with 409", async () => {
  await start();
  const first = await connect(hub);
  const { session } = first;
  const refused = (form: Record<string, string>) =>
    request(hub, hub.url, { token: session.access_token, form });
  const again = await refused(subscribeForm());
  expect(again.status).toBe(409);
  expect(await again.json()).toEqual(TAKEN);
  // Whichever website it comes from, and whatever window it names.
  const other = await startSession(hub, await pair(hub, { origin: "http://localhost:9999" }), {
    origin: "http://localhost:9999",
  });
  await expect(subscribe(hub, other, { origin: "http://localhost:9999" })).rejects.toThrow("409");
  expect((await refused({ ...subscribeForm(), "roy.window": "window-2" })).status).toBe(409);
  expect((await refused({ ...subscribeForm(), "roy.takeover": "false" })).status).toBe(409);
  // A request that the hub cannot read is answered 400 all the same.
  expect((await refused({ ...subscribeForm(), "hub.events": "" })).status).toBe(400);
  expect(first.frames).toEqual([]);

  await first.close();
  await expect.poll(() => hub.subscriber).toBeUndefined();
  expect((await subscribe(hub, session)).confirmation["hub.topic"]).toBe(hub.topic);
});

test("a takeover replaces the subscription, which gets a denial frame", async () => {
  await start();
  const first = await connect(hub, { client: { name: "Example Worklist", version: "1" } });
  const second = await connect(hub, {
    client: { name: "Example Viewer", version: "1" },
    takeOver: true,
  });
  expect(await first.next()).toEqual(REPLACED);
  await first.closed;
  expect(hub.subscriber?.name).toBe("Example Viewer");
  expect(second.frames).toEqual([]);
  // The replaced one is refused like any other, and can take the topic back.
  await expect(subscribe(hub, first.session)).rejects.toThrow("409");
  await subscribe(hub, first.session, { takeOver: true });
  expect(await second.next()).toEqual(REPLACED);
  expect(hub.subscriber?.name).toBe("Example Worklist");
});

test("a request that names the window of the subscription replaces it without a takeover", async () => {
  await start();
  const first = await connect(hub, { window: "window-1" });
  // As after a reload, before the hub has seen the socket of the page before it close.
  const again = await subscribe(hub, first.session, { window: "window-1" });
  expect(await first.next()).toEqual(REPLACED);
  await first.closed;
  expect(hub.subscriber).toBeDefined();
  await expect(subscribe(hub, first.session, { window: "window-2" })).rejects.toThrow("409");
  expect(again.frames).toEqual([]);
});

test("a subscription whose socket has not opened holds the topic, for 60 seconds", async () => {
  await start();
  const { access_token: token } = await startSession(hub, await pair(hub));
  const status = async (form: Record<string, string> = {}) =>
    (await request(hub, hub.url, { token, form: { ...subscribeForm(), ...form } })).status;
  expect(await status({ "roy.window": "window-1" })).toBe(202);
  expect(await status()).toBe(409);
  expect(await status({ "roy.window": "window-1" })).toBe(202);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(60_000);
  expect(await status()).toBe(202);
});

test("an address stops working once another subscription has taken the topic", async () => {
  await start();
  const { access_token: token } = await startSession(hub, await pair(hub));
  const endpoint = async () => {
    const form = { ...subscribeForm(), "roy.takeover": "true" };
    const response = await request(hub, hub.url, { token, form });
    return (await answer<SubscribeResponse>(response))["hub.channel.endpoint"];
  };
  const earlier = await endpoint();
  await openSocket(await endpoint()).opened;
  await expect(openSocket(earlier).opened).rejects.toThrow("404");
});

test("subscribing needs a valid token", async () => {
  await start();
  const status = async (token?: string) =>
    (await request(hub, hub.url, { token, form: subscribeForm() })).status;
  expect(await status()).toBe(401);
  expect(await status("not-a-token")).toBe(401);
  const session = await startSession(hub, await pair(hub));
  expect(await status(session.access_token)).toBe(202);
});

test("a subscribe request the hub cannot read, or for another topic, answers 400", async () => {
  await start();
  const { access_token: token } = await startSession(hub, await pair(hub));
  const status = async (form: Record<string, string>) =>
    (await request(hub, hub.url, { token, form })).status;
  expect(await status(subscribeForm("another-topic"))).toBe(400);
  expect(await status({ ...subscribeForm(), "hub.mode": "unsubscribe" })).toBe(400);
  expect(await status({ ...subscribeForm(), "hub.channel.type": "webhook" })).toBe(400);
  expect(await status({ ...subscribeForm(), "hub.events": "" })).toBe(400);
  const plain = await request(hub, hub.url, {
    token,
    method: "POST",
    headers: { "Content-Type": "text/plain" },
  });
  expect(plain.status).toBe(400);
});

test("a socket address works once, and only from an allowed origin", async () => {
  await start();
  const { access_token: token } = await startSession(hub, await pair(hub));
  const endpoint = async () => {
    const form = { ...subscribeForm(), "roy.window": "window-1" };
    const response = await request(hub, hub.url, { token, form });
    return (await answer<SubscribeResponse>(response))["hub.channel.endpoint"];
  };
  const refused = openSocket(await endpoint(), "https://other.example.org");
  await expect(refused.opened).rejects.toThrow("403");

  const address = await endpoint();
  const first = openSocket(address);
  await first.opened;
  await expect(openSocket(address).opened).rejects.toThrow("404");
  await expect(openSocket(`ws://127.0.0.1:${hub.port}/hub/ws/unknown`).opened).rejects.toThrow(
    "404",
  );
});

test("a token and a socket address work only from the origin that obtained them", async () => {
  await start();
  const other = "http://localhost:9999";
  const { access_token: token } = await startSession(hub, await pair(hub));
  const subscribed = (origin?: string) =>
    request(hub, hub.url, { origin, token, form: subscribeForm() });
  expect((await subscribed(other)).status).toBe(401);
  expect((await request(hub, `${hub.url}/${hub.topic}`, { origin: other, token })).status).toBe(
    401,
  );
  const { "hub.channel.endpoint": endpoint } = await answer<SubscribeResponse>(await subscribed());
  await expect(openSocket(endpoint, other).opened).rejects.toThrow("404");
});

test("a socket address that is not used in time stops working", async () => {
  await start();
  const { access_token: token } = await startSession(hub, await pair(hub));
  const response = await request(hub, hub.url, { token, form: subscribeForm() });
  const { "hub.channel.endpoint": endpoint } = await answer<SubscribeResponse>(response);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(60_000);
  await expect(openSocket(endpoint).opened).rejects.toThrow("404");
});

test("a socket path that is not a valid URL is refused, and the hub lives on", async () => {
  await start();
  await expect(openSocket(`ws://127.0.0.1:${hub.port}//`).opened).rejects.toThrow("404");
  expect((await request(hub, PATHS.configuration)).status).toBe(200);
});

test("a frame over 1 MiB closes the socket", async () => {
  await start();
  const subscriber = await connect(hub);
  subscriber.socket.send("x".repeat(MAX_BODY_BYTES + 1));
  await subscriber.closed;
  await expect.poll(() => hub.subscriber).toBeUndefined();
});

test("observers see subscribers connect and disconnect", async () => {
  await start();
  const seen: HubEvent[] = [];
  hub.observe((event) => seen.push(event));
  const user = { name: "Kim Example", email: "kim@example.org" };
  const subscriber = await connect(hub, { client: { name: "Example Viewer", version: "2" } });
  const info = { name: "Example Viewer", user };
  expect(hub.subscriber).toEqual(info);
  await subscriber.close();
  await expect
    .poll(() => seen)
    .toEqual([
      { type: "connect", subscriber: info },
      { type: "disconnect", subscriber: info },
    ]);
  expect(hub.subscriber).toBeUndefined();
});

test("closing the hub ends each subscription with a denial frame", async () => {
  await start();
  const subscriber = await connect(hub);
  await hub.close();
  expect(await subscriber.next()).toEqual({
    kind: "denial",
    frame: {
      "hub.mode": "denied",
      "hub.topic": hub.topic,
      "hub.events": ALL_EVENTS,
      "hub.reason": "The hub closed.",
    },
  });
  await subscriber.closed;
});
