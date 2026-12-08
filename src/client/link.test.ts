import { expect, test } from "vitest";
import { watch } from "../hub/testing.ts";
import { memoryStorage } from "./node.ts";
import { CLIENT_APP, CLIENT_USER, useHub } from "./testing.ts";

const { start, client } = useHub();

const granted = async () => "granted" as const;

const SESSION = ["POST /session", "POST /session/confirm"];
const CONFIGURATION = "GET /hub/.well-known/fhircast-configuration";

test("the first connection pairs, starts a session and subscribes", async () => {
  const roy = { name: "Robin Example", email: "robin@example.org" };
  const app = { name: "Roy stand-in", version: "1.2.3" };
  const hub = await start({ user: roy, app });
  const { link, browser, keyStore, states } = await client();
  expect(states).toEqual([
    { status: "connecting" },
    { status: "pairing" },
    { status: "connecting" },
    { status: "connected", user: roy, app, protocolVersion: 0 },
  ]);
  expect(link.state).toBe(states.at(-1));
  expect(browser.requests).toEqual([CONFIGURATION, "POST /pair", ...SESSION, "POST /hub"]);
  expect(hub.subscriber).toEqual({ name: CLIENT_APP.name, user: CLIENT_USER });
  expect((await keyStore.get(hub.origin))?.key.extractable).toBe(false);
});

test("connect rejects when it is not told the application or the user", async () => {
  const hub = await start();
  await client();
  const message = /connect needs `app` .* and `user`/;
  await expect(client({ user: Object({ name: "Kim Example" }) })).rejects.toThrow(message);
  await expect(client({ app: Object({ name: "Example Worklist" }) })).rejects.toThrow(message);
  await expect(client({ user: undefined })).rejects.toThrow(TypeError);
  expect(hub.subscriber).toBeDefined();
});

test("a pairing that is denied or not decided stops the link", async () => {
  let hub = await start({ pairing: "deny" });
  const denied = await client();
  expect(denied.states.at(-1)).toEqual({ status: "stopped", reason: "pairing-denied" });
  expect(await denied.keyStore.get(hub.origin)).toBeUndefined();

  hub = await start({ pairing: "timeout" });
  const undecided = await client();
  expect(undecided.statuses()).toEqual(["connecting", "pairing", "stopped"]);
  expect(undecided.link.state).toEqual({ status: "stopped", reason: "pairing-timed-out" });
});

test("a stored pairing is used again without a prompt", async () => {
  const hub = await start();
  // The same tab, loaded again.
  const storage = memoryStorage();
  const first = await client({ storage });
  first.link.disconnect();
  await expect.poll(() => hub.subscriber).toBeUndefined();
  const second = await client({
    keyStore: first.keyStore,
    storage,
    interactive: false,
    permission: granted,
  });
  expect(second.statuses()).toEqual(["connecting", "connected"]);
  expect(second.browser.requests).toEqual([CONFIGURATION, ...SESSION, "POST /hub"]);
});

test("a pairing the hub does not know is kept, and only a second request pairs again", async () => {
  const hub = await start();
  const first = await client();
  const forgotten = await first.keyStore.get(hub.origin);
  first.link.disconnect();
  hub.fail.forgetPairing();

  // Even a connection that comes from a click does not pair at once.
  const { link, browser, keyStore, states } = await client({
    keyStore: first.keyStore,
    permission: granted,
  });
  const waiting = { status: "pairing-needed", reason: "not-recognized" };
  expect(states).toEqual([{ status: "connecting" }, waiting]);
  expect(browser.requests).toEqual([CONFIGURATION, "POST /session"]);
  expect(await keyStore.get(hub.origin)).toBe(forgotten);

  // On page load, or on its own, the client never pairs.
  browser.requests.length = 0;
  expect(await link.connect({ interactive: false })).toEqual(waiting);
  expect(browser.requests).toEqual([CONFIGURATION, "POST /session"]);

  browser.requests.length = 0;
  expect(await link.connect()).toMatchObject({ status: "connected" });
  expect(browser.requests).toEqual([
    CONFIGURATION,
    "POST /session",
    "POST /pair",
    ...SESSION,
    "POST /hub",
  ]);
  expect((await keyStore.get(hub.origin))?.pairingId).not.toBe(forgotten?.pairingId);
});

test("a session that Roy recognized makes the next 401 wait with the notice again", async () => {
  await start();
  const { link, browser } = await client();
  const waiting = { status: "pairing-needed", reason: "not-recognized" };
  const refuseOnce = () => {
    browser.intercept = (line) => {
      if (line !== "POST /session") return undefined;
      browser.intercept = undefined;
      return new Response(null, { status: 401 });
    };
  };
  link.disconnect();
  refuseOnce();
  expect(await link.connect()).toEqual(waiting);
  // Roy knows the pairing after all, so the click that follows makes no new one.
  expect(await link.connect()).toMatchObject({ status: "connected" });

  link.disconnect();
  refuseOnce();
  browser.requests.length = 0;
  expect(await link.connect()).toEqual(waiting);
  expect(browser.requests).toEqual([CONFIGURATION, "POST /session"]);
});

test("a pairing that is not approved leaves the stored key in place", async () => {
  let decision = true;
  const hub = await start({ pairing: () => decision });
  const first = await client();
  const stored = await first.keyStore.get(hub.origin);
  first.link.disconnect();
  hub.fail.forgetPairing();
  decision = false;

  const { link, keyStore } = await client({ keyStore: first.keyStore });
  expect(await link.connect()).toEqual({ status: "stopped", reason: "pairing-denied" });
  expect(await keyStore.get(hub.origin)).toBe(stored);
});

test("on page load the client waits for a click before it pairs", async () => {
  await start();
  const { link, browser, states } = await client({ interactive: false, permission: granted });
  expect(states).toEqual([
    { status: "connecting" },
    { status: "pairing-needed", reason: "not-paired" },
  ]);
  expect(browser.requests).toEqual([CONFIGURATION]);

  expect(await link.connect()).toMatchObject({ status: "connected" });
  expect(await link.connect()).toBe(link.state);
  expect(browser.requests.filter((line) => line === "POST /pair")).toHaveLength(1);
});

test("on page load the client waits for a click before the browser asks permission", async () => {
  await start();
  const { link, browser, states } = await client({ interactive: false });
  expect(states).toEqual([{ status: "connecting" }, { status: "permission-needed" }]);
  expect(browser.requests).toEqual([]);
  expect(await link.connect()).toMatchObject({ status: "connected" });
});

test("forgetting the pairing disconnects, and the next connection pairs again", async () => {
  const hub = await start();
  const observed = watch(hub);
  const { link, browser, keyStore } = await client();
  await link.forgetPairing();
  expect(link.state).toEqual({ status: "pairing-needed", reason: "not-paired" });
  expect(await keyStore.get(hub.origin)).toBeUndefined();
  await observed.next("disconnect");

  await link.connect();
  expect(link.state.status).toBe("connected");
  expect(browser.requests.filter((line) => line === "POST /pair")).toHaveLength(2);
});

test("a wrong hub proof stops the link, and the pairing is kept", async () => {
  const hub = await start();
  const first = await client();
  first.link.disconnect();
  hub.fail.wrongHubProof(true);

  const { link, browser, keyStore } = await client({ keyStore: first.keyStore });
  expect(link.state).toEqual({ status: "stopped", reason: "wrong-hub-proof" });
  expect(browser.requests).toEqual([CONFIGURATION, "POST /session"]);
  expect(await keyStore.get(hub.origin)).toBeDefined();
});

test("a hub that does not answer is told apart by the browser's permission", async () => {
  const hub = await start();
  await hub.fail.offline(true);
  const unknown = await client();
  expect(unknown.states).toEqual([
    { status: "connecting" },
    { status: "unreachable", permission: "prompt" },
  ]);
  const running = await client({ permission: granted });
  expect(running.link.state).toEqual({ status: "unreachable", permission: "granted" });
  const denied = await client({ permission: async () => "denied" });
  expect(denied.link.state).toEqual({ status: "permission-denied" });

  await hub.fail.offline(false);
  expect(await running.link.connect()).toMatchObject({ status: "connected" });
});

test.each([
  [CONFIGURATION, 200, { eventsSupported: [], websocketSupport: false }, "hub-error"],
  ["POST /hub", 500, {}, "hub-error"],
  ["POST /session/confirm", 200, { protocolVersion: 1 }, "no-shared-version"],
])(
  "an answer to %s that the client cannot work with stops the link",
  async (line, status, body, reason) => {
    await start();
    const { link, browser } = await client();
    link.disconnect();
    browser.intercept = (requested) =>
      requested === line ? Response.json(body, { status }) : undefined;
    expect(await link.connect()).toEqual({ status: "stopped", reason });
  },
);

test("disconnect closes the socket, and connect opens a new one", async () => {
  const hub = await start();
  const observed = watch(hub);
  const { link, statuses } = await client();
  link.disconnect();
  expect(link.state).toEqual({ status: "stopped", reason: "disconnected" });
  await observed.next("disconnect");
  expect(hub.subscriber).toBeUndefined();

  await link.connect();
  expect(hub.subscriber).toBeDefined();
  expect(statuses()).toEqual([
    "connecting",
    "pairing",
    "connecting",
    "connected",
    "stopped",
    "connecting",
    "connected",
  ]);
});

test("a lost socket is replaced under a new session", async () => {
  const hub = await start();
  const { browser, state, statuses } = await client();
  const { topic } = hub;
  browser.requests.length = 0;
  hub.fail.dropSockets();
  await state("reconnecting");
  await state("connected");
  expect(browser.requests).toEqual([CONFIGURATION, ...SESSION, "POST /hub"]);
  expect(hub.subscriber).toBeDefined();
  expect(hub.topic).toBe(topic);
  expect(statuses().slice(-3)).toEqual(["connected", "reconnecting", "connected"]);
});

test("while Roy is not running the client keeps trying, until it is back", async () => {
  const hub = await start();
  const { browser, state, states } = await client();
  await hub.fail.offline(true);
  await state("reconnecting");
  browser.requests.length = 0;
  await expect.poll(() => browser.requests.length, { interval: 5 }).toBeGreaterThan(3);
  expect(states.at(-1)).toEqual({ status: "reconnecting" });
  expect(states.filter(({ status }) => status === "reconnecting")).toHaveLength(1);

  await hub.fail.offline(false);
  await state("connected");
  expect(hub.subscriber).toBeDefined();
});

test("disconnect ends the attempts to reconnect", async () => {
  const hub = await start();
  const { link, browser, state } = await client();
  await hub.fail.offline(true);
  await state("reconnecting");
  link.disconnect();
  await hub.fail.offline(false);
  browser.requests.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(browser.requests).toEqual([]);
  expect(link.state).toEqual({ status: "stopped", reason: "disconnected" });
});

test("when Roy restarts the client follows it to the new topic", async () => {
  const hub = await start();
  const { state } = await client();
  const { topic } = hub;
  hub.fail.restart();
  await state("reconnecting");
  await state("connected");
  expect(hub.topic).not.toBe(topic);
  expect(hub.subscriber).toBeDefined();
});

test("a subscription that ends right behind its confirmation is a lost connection", async () => {
  const hub = await start();
  const stop = hub.observe(({ type }) => {
    if (type !== "connect") return;
    stop();
    hub.fail.restart();
  });
  const { link, state } = await client();
  await state("connected");
  await expect.poll(() => hub.subscriber).toBeDefined();
  expect(link.state.status).toBe("connected");
});

test("a pairing the hub forgot while connected waits for a click", async () => {
  const hub = await start();
  const { link, state } = await client();
  hub.fail.forgetPairing();
  expect(await state("pairing-needed")).toEqual({
    status: "pairing-needed",
    reason: "not-recognized",
  });
  expect(await link.connect()).toMatchObject({ status: "connected" });
});

test("a wrong hub proof on a reconnect stops the link", async () => {
  const hub = await start();
  const { state } = await client();
  hub.fail.wrongHubProof(true);
  hub.fail.dropSockets();
  expect(await state("stopped")).toEqual({ status: "stopped", reason: "wrong-hub-proof" });
});
