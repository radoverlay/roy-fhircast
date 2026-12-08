import { request as httpRequest } from "node:http";
import { afterEach, expect, test } from "vitest";
import { PATHS } from "../protocol/constants.ts";
import { MAX_BODY_BYTES } from "./http.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import type { LogEntry } from "../protocol/log.ts";
import { ORIGIN, request } from "./testing.ts";

let hub: Hub;

async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, ...options });
  return hub;
}

afterEach(() => hub.close());

/** The status of a GET with exactly these headers, which fetch would not let through. */
function rawStatus(headers: Record<string, string>) {
  return new Promise((resolve) => {
    httpRequest({ port: hub.port, host: "127.0.0.1", path: PATHS.configuration, headers }, (res) =>
      resolve(res.statusCode),
    ).end();
  });
}

test("the hub serves its configuration without a token", async () => {
  await start();
  const response = await request(hub, PATHS.configuration);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  expect(await response.json()).toMatchObject({
    eventsSupported: [
      "DiagnosticReport-open",
      "DiagnosticReport-update",
      "DiagnosticReport-close",
      "syncerror",
    ],
    websocketSupport: true,
    getCurrentSupport: true,
  });
});

test("the Host header must name the bound address", async () => {
  await start();
  const good = { Origin: ORIGIN, Host: `127.0.0.1:${hub.port}` };
  expect(await rawStatus(good)).toBe(200);
  expect(await rawStatus({ ...good, Host: `localhost:${hub.port}` })).toBe(403);
  expect(await rawStatus({ ...good, Host: "127.0.0.1:44769" })).toBe(403);
  expect(await rawStatus({ ...good, Host: "rebound.example.org" })).toBe(403);
});

test("the Origin header must be local or listed", async () => {
  await start({ allowedOrigins: ["https://subscriber.example.org"] });
  const status = async (origin: string) =>
    (await request(hub, PATHS.configuration, { origin })).status;
  expect(await status("http://localhost:8080")).toBe(200);
  expect(await status("http://127.0.0.1:3000")).toBe(200);
  expect(await status("https://subscriber.example.org")).toBe(200);
  expect(await status("https://other.example.org")).toBe(403);
  expect(await status("http://localhost.example.org")).toBe(403);
  expect(await rawStatus({ Host: `127.0.0.1:${hub.port}` })).toBe(403);
});

test("a preflight is answered with the exact origin", async () => {
  await start();
  const response = await request(hub, PATHS.pair, { method: "OPTIONS" });
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST");
  expect(response.headers.get("access-control-allow-headers")).toBe("authorization, content-type");
  const refused = await request(hub, PATHS.pair, {
    method: "OPTIONS",
    origin: "https://other.example.org",
  });
  expect(refused.status).toBe(403);
  expect(refused.headers.get("access-control-allow-origin")).toBeNull();
});

/** The status of a pair request whose body has this many bytes. */
async function bodyStatus(length: number) {
  const form = { padding: "x".repeat(length - "padding=".length) };
  const headers = { "Content-Type": "application/json" };
  return (await request(hub, PATHS.pair, { headers, form })).status;
}

test("a body over 1 MiB is refused, and one at the limit is read", async () => {
  await start();
  expect(await bodyStatus(MAX_BODY_BYTES)).toBe(400);
  expect(await bodyStatus(MAX_BODY_BYTES + 1)).toBe(413);
});

test("an unknown path is not found, and requests are logged without contents", async () => {
  const entries: LogEntry[] = [];
  await start({ log: (entry) => entries.push(entry) });
  expect((await request(hub, "/nowhere")).status).toBe(404);
  expect(entries).toEqual([{ what: "request", name: "GET /nowhere", status: 404 }]);
});

test("the log names the header that a refused request failed on, and not what it held", async () => {
  const entries: LogEntry[] = [];
  await start({ log: (entry) => entries.push(entry) });
  const host = `127.0.0.1:${hub.port}`;
  await rawStatus({ Origin: ORIGIN, Host: `localhost:${hub.port}` });
  await rawStatus({ Host: host });
  await rawStatus({ Origin: "https://other.example.org", Host: host });
  const refused = { what: "request", name: `GET ${PATHS.configuration}`, status: 403 };
  expect(entries).toEqual([
    { what: "refused", name: `the Host header is not ${host}` },
    refused,
    { what: "refused", name: "the Origin header is missing" },
    refused,
    { what: "refused", name: "the Origin header is not allowed" },
    refused,
  ]);
});
