import { afterEach, expect, test } from "vitest";
import { type Hub, type HubOptions, startHub } from "../hub/hub.ts";
import { ORIGIN } from "../hub/testing.ts";
import { HubError, pair, startSession } from "./session.ts";
import { browserFetch } from "./testing.ts";

let hub: Hub;

afterEach(() => hub.close());

const client = { name: "Example Worklist", version: "1.0.0" };
const user = { name: "Kim Example", email: "kim@example.org" };

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, pairingTimeoutMs: 30, ...options });
  const browser = browserFetch();
  return { browser, target: { request: browser.fetch, hub: hub.origin } };
}

async function paired(options?: HubOptions) {
  const started = await start(options);
  const pairing = await pair(started.target, client);
  if (typeof pairing === "string") throw new Error(`The pairing was refused: ${pairing}.`);
  return { ...started, pairing };
}

test("a pairing gives a key, and a session under it says who is signed in to Roy", async () => {
  const roy = { name: "Robin Example", email: "robin@example.org" };
  const app = { name: "Roy stand-in", version: "1.2.3" };
  const { target, pairing } = await paired({ user: roy, app });
  expect(pairing.key.extractable).toBe(false);

  const session = await startSession(target, pairing, user, ORIGIN);
  expect(session).toEqual({
    url: hub.url,
    topic: hub.topic,
    token: expect.any(String),
    user: roy,
    app,
    protocolVersion: 0,
  });
});

test("a pairing that Roy's user denies or leaves undecided is refused", async () => {
  const denied = await start({ pairing: "deny" });
  expect(await pair(denied.target, client)).toBe("pairing-denied");
  await hub.close();
  const undecided = await start({ pairing: "timeout" });
  expect(await pair(undecided.target, client)).toBe("pairing-timed-out");
});

test("a hub that shares no protocol version refuses the pairing or the session", async () => {
  const { browser, target, pairing } = await paired();
  browser.intercept = (line) =>
    line === "POST /session/confirm" ? Response.json({ protocolVersion: 1 }) : undefined;
  expect(await startSession(target, pairing, user, ORIGIN)).toBe("no-shared-version");
  browser.intercept = () => new Response(null, { status: 400 });
  expect(await pair(target, client)).toBe("no-shared-version");
});

test("a pairing the hub forgot is unknown", async () => {
  const { target, pairing } = await paired();
  hub.fail.forgetPairing();
  expect(await startSession(target, pairing, user, ORIGIN)).toBe("unknown-pairing");
});

test("a wrong hub proof ends the exchange before the client proves itself", async () => {
  const { browser, target, pairing } = await paired();
  hub.fail.wrongHubProof(true);
  expect(await startSession(target, pairing, user, ORIGIN)).toBe("wrong-hub-proof");
  expect(browser.requests).toEqual(["POST /pair", "POST /session"]);
});

test("a confirm the hub refuses is tried once more from the start", async () => {
  const { browser, target, pairing } = await paired();
  browser.requests.length = 0;
  let refusals = 1;
  browser.intercept = (line) =>
    line === "POST /session/confirm" && refusals-- > 0
      ? new Response(null, { status: 401 })
      : undefined;
  expect(await startSession(target, pairing, user, ORIGIN)).toMatchObject({ topic: hub.topic });
  const exchange = ["POST /session", "POST /session/confirm"];
  expect(browser.requests).toEqual([...exchange, ...exchange]);

  refusals = 2;
  expect(await startSession(target, pairing, user, ORIGIN)).toBe("unknown-pairing");
  expect(browser.requests).toHaveLength(8);
});

test("a proof over another origin than the page's does not verify", async () => {
  const { target, pairing } = await paired();
  const other = await startSession(target, pairing, user, "https://other.example.org");
  expect(other).toBe("wrong-hub-proof");
});

test("an answer the client has no rule for is an error", async () => {
  const { browser, target, pairing } = await paired();
  browser.intercept = () => new Response(null, { status: 500 });
  await expect(pair(target, client)).rejects.toThrow(HubError);
  await expect(startSession(target, pairing, user, ORIGIN)).rejects.toThrow(
    "The hub answered 500 to the session request.",
  );
});
