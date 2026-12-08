import { afterEach, expect, test, vi } from "vitest";
import { base64UrlToBytes } from "../protocol/base64.ts";
import { PATHS } from "../protocol/constants.ts";
import type { SessionResponse } from "../protocol/messages.ts";
import { clientProof, importSecret, randomToken } from "../protocol/proof.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import type { PairingRequest } from "./sessions.ts";
import { answer, ORIGIN, pair, request, startSession } from "./testing.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, pairingTimeoutMs: 30, ...options });
  return hub;
}

afterEach(() => {
  vi.useRealTimers();
  return hub.close();
});

const client = { name: "Example Worklist", version: "1.0.0" };
const user = { name: "Kim Example", email: "kim@example.org" };

const pairStatus = async (json: unknown = { client, protocolVersions: [0] }) =>
  (await request(hub, PATHS.pair, { json })).status;

/** Runs the first step of a session, and gives what the second step needs. */
async function begin(pairing: { pairingId: string; secret: string }) {
  const clientNonce = randomToken();
  const started = await request(hub, PATHS.session, {
    json: { pairingId: pairing.pairingId, clientNonce },
  });
  const { hubNonce } = await answer<SessionResponse>(started);
  const key = await importSecret(pairing.secret);
  const proof = await clientProof(key, { clientNonce, hubNonce, origin: ORIGIN });
  return { pairingId: pairing.pairingId, hubNonce, clientProof: proof, user };
}

const confirmStatus = async (json: unknown) =>
  (await request(hub, PATHS.sessionConfirm, { json })).status;

test("an approved pairing gives an id and a 32 byte secret", async () => {
  await start();
  const { pairingId, secret } = await pair(hub);
  expect(pairingId).toBeTruthy();
  expect(base64UrlToBytes(secret)).toHaveLength(32);
  expect(secret).not.toMatch(/[+/=]/);
});

test("a denied pairing answers 403, and an undecided one 408", async () => {
  await start({ pairing: "deny" });
  expect(await pairStatus()).toBe(403);
  await hub.close();
  await start({ pairing: "timeout" });
  expect(await pairStatus()).toBe(408);
});

test("a pairing callback decides, knowing the website", async () => {
  const asked: PairingRequest[] = [];
  let decision: boolean | Promise<boolean> = true;
  await start({
    pairing: (pairing) => {
      asked.push(pairing);
      return decision;
    },
  });
  expect(await pairStatus()).toBe(200);
  expect(asked).toMatchObject([{ origin: ORIGIN, client }]);
  decision = Promise.resolve(false);
  expect(await pairStatus()).toBe(403);
  decision = new Promise(() => {});
  expect(await pairStatus()).toBe(408);
  expect(asked.at(-1)?.signal.aborted).toBe(true);
});

test("the time for a pairing decision can be ended by hand", async () => {
  const asked: PairingRequest[] = [];
  await start({
    pairingTimeoutMs: 60_000,
    pairing(pairing) {
      asked.push(pairing);
      return new Promise(() => {});
    },
  });
  const status = pairStatus();
  await expect.poll(() => asked).toHaveLength(1);
  hub.fail.expirePairingRequests();
  expect(await status).toBe(408);
  expect(asked[0]?.signal.aborted).toBe(true);
});

test("a pair request the hub cannot read answers 400", async () => {
  await start();
  expect(await pairStatus({ client, protocolVersions: [1] })).toBe(400);
  expect(await pairStatus({ client: { name: "Example" }, protocolVersions: [0] })).toBe(400);
  expect(await pairStatus("not an object")).toBe(400);
  const notJson = await request(hub, PATHS.pair, { method: "POST" });
  expect(notJson.status).toBe(400);
});

test("a session gives the hub address, the topic, a token and who is signed in", async () => {
  const roy = { name: "Robin Example", email: "robin@example.org" };
  const app = { name: "Roy stand-in", version: "1.2.3" };
  await start({ user: roy, app, tokenLifetimeSeconds: 120 });
  const pairing = await pair(hub);
  const session = await startSession(hub, pairing);
  expect(session).toEqual({
    "hub.url": `http://127.0.0.1:${hub.port}/hub`,
    "hub.topic": hub.topic,
    access_token: session.access_token,
    expires_in: 120,
    protocolVersion: 0,
    user: roy,
    app,
  });
  expect(base64UrlToBytes(session.access_token)).toHaveLength(32);

  const again = await startSession(hub, pairing);
  expect(again["hub.topic"]).toBe(session["hub.topic"]);
  expect(again.access_token).not.toBe(session.access_token);
});

test("an unknown pairing, or one from another origin, answers 401", async () => {
  await start();
  const { pairingId } = await pair(hub);
  const status = async (id: string, origin?: string) =>
    (
      await request(hub, PATHS.session, {
        origin,
        json: { pairingId: id, clientNonce: randomToken() },
      })
    ).status;
  expect(await status(pairingId)).toBe(200);
  expect(await status("unknown")).toBe(401);
  expect(await status(pairingId, "http://localhost:9999")).toBe(401);
  expect((await request(hub, PATHS.session, { json: { pairingId } })).status).toBe(400);
});

test("a client proof that does not verify answers 401 and spends the nonce", async () => {
  await start();
  const pairing = await pair(hub);
  const confirm = await begin(pairing);
  const other = await begin(await pair(hub));
  expect(await confirmStatus({ ...confirm, clientProof: other.clientProof })).toBe(401);
  expect(await confirmStatus(confirm)).toBe(401);
});

test("a hub nonce works once, and only if the hub issued it", async () => {
  await start();
  const pairing = await pair(hub);
  const confirm = await begin(pairing);
  expect(await confirmStatus(confirm)).toBe(200);
  expect(await confirmStatus(confirm)).toBe(401);
  expect(await confirmStatus({ ...(await begin(pairing)), hubNonce: randomToken() })).toBe(401);
});

test("a client nonce must be 32 bytes as base64url", async () => {
  await start();
  const { pairingId } = await pair(hub);
  const status = async (clientNonce: string) =>
    (await request(hub, PATHS.session, { json: { pairingId, clientNonce } })).status;
  expect(await status("nonce")).toBe(400);
  expect(await status(`${randomToken().slice(0, 41)}\n\n`)).toBe(400);
  expect(await status(randomToken())).toBe(200);
});

test("a hub nonce that is not confirmed in time stops working", async () => {
  await start();
  const confirm = await begin(await pair(hub));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(60_000);
  expect(await confirmStatus(confirm)).toBe(401);
});

test("a confirm must name the pairing its nonce was issued to", async () => {
  await start();
  const [first, second] = [await pair(hub), await pair(hub)];
  const confirm = await begin(first);
  expect(await confirmStatus({ ...confirm, pairingId: second.pairingId })).toBe(401);
  expect(await confirmStatus({ ...(await begin(first)), user: { name: "Kim" } })).toBe(400);
});

test("a second pairing of an origin leaves the first one valid", async () => {
  await start();
  // Two browsers, or two profiles, each pair the same website.
  const first = await pair(hub);
  const second = await pair(hub);
  expect(second.pairingId).not.toBe(first.pairingId);
  expect((await startSession(hub, first))["hub.topic"]).toBe(hub.topic);
  expect((await startSession(hub, second))["hub.topic"]).toBe(hub.topic);
});
