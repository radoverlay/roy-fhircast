import { afterEach, expect, test, vi } from "vitest";
import { EVENTS, PATHS } from "../protocol/constants.ts";
import type { SubscribeResponse } from "../protocol/messages.ts";
import { MAX_BODY_BYTES } from "./http.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import { answer, connect, openSocket, pair, request, startSession, subscribe } from "./testing.ts";
import type { HubEvent } from "./types.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, answerTimeoutMs: 40, ...options });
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
  const second = await subscribe(hub, subscriber.session);
  expect(second.endpoint).not.toBe(subscriber.endpoint);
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
    const response = await request(hub, hub.url, { token, form: subscribeForm() });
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
  await expect.poll(() => hub.subscribers).toEqual([]);
});

test("observers see subscribers connect and disconnect", async () => {
  await start();
  const seen: HubEvent[] = [];
  hub.observe((event) => seen.push(event));
  const user = { name: "Kim Example", email: "kim@example.org" };
  const subscriber = await connect(hub, { client: { name: "Example Viewer", version: "2" } });
  const info = { name: "Example Viewer", user };
  expect(hub.subscribers).toEqual([info]);
  await subscriber.close();
  await expect
    .poll(() => seen)
    .toEqual([
      { type: "connect", subscriber: info },
      { type: "disconnect", subscriber: info },
    ]);
  expect(hub.subscribers).toEqual([]);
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
