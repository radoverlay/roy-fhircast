// Helpers for tests that run the client in Node against the stand-in hub.

import { EventEmitter } from "node:events";
import { afterEach, expect } from "vitest";
import { WebSocket } from "ws";
import type { Case } from "../fhir/build.ts";
import { type Hub, type HubOptions, startHub } from "../hub/hub.ts";
import { ORIGIN, watch } from "../hub/testing.ts";
import type { LogEntry } from "../protocol/log.ts";
import { memoryKeyStore } from "./keys.ts";
import { connect } from "./link.ts";
import type { Fetch } from "./loopback.ts";
import { fetchFrom, memoryStorage } from "./node.ts";
import type { ConnectOptions, LinkState } from "./types.ts";

type BrowserFetch = {
  fetch: Fetch;
  /** Each call so far, as a method and a path. */
  requests: string[];
  /** May answer a call in the hub's place. */
  intercept?: (line: string) => Response | Promise<Response> | undefined;
};

/** A `fetch` as a page at `origin` has it, with a view of its calls. */
export function browserFetch(origin = ORIGIN): BrowserFetch {
  const send = fetchFrom(origin);
  const browser: BrowserFetch = {
    requests: [],
    async fetch(url, init = {}) {
      const line = `${init.method ?? "GET"} ${new URL(url).pathname}`;
      browser.requests.push(line);
      return browser.intercept?.(line) ?? send(url, init);
    },
  };
  return browser;
}

/**
 * A `WebSocket` that sends the `Origin` header a browser would send, and a view of its frames.
 * With `holdCloses` the client is not told that a socket closed until `tellCloses` is called,
 * as a browser notices late that a connection was cut without a word.
 * The other way round, `keepOpen` and `lose` leave the hub with a socket that the client has
 * given up, until `endKept`, as a hub notices late too.
 */
function browserWebSocket(holdCloses: boolean, origin = ORIGIN) {
  const sockets: WebSocket[] = [];
  const sent: unknown[] = [];
  const held: (() => void)[] = [];
  const kept: (() => void)[] = [];
  let keeping = false;
  let closed = 0;
  return {
    /** Every frame the client sent, parsed. */
    sent,
    /** How many sockets have closed, whether or not the client has been told. */
    get closed() {
      return closed;
    },
    /** Tells the client of the closes that were held back. */
    tellCloses() {
      for (const tell of held.splice(0)) tell();
    },
    /** From now on a socket that the client closes stays open at the hub. */
    keepOpen() {
      keeping = true;
    },
    /** Tells the client that its latest socket closed, while the hub still holds it. */
    lose() {
      keeping = true;
      const socket = sockets.at(-1);
      if (socket) EventEmitter.prototype.emit.call(socket, "close", 1006, Buffer.alloc(0));
    },
    /** Closes the sockets that were kept open, so that the hub sees them go. */
    endKept() {
      keeping = false;
      for (const end of kept.splice(0)) end();
    },
    /** Hands the client a frame, as if the hub had sent it on the latest socket. */
    deliver(frame: unknown) {
      const data = typeof frame === "string" ? frame : JSON.stringify(frame);
      sockets.at(-1)?.emit("message", Buffer.from(data), false);
    },
    WebSocket: class extends WebSocket {
      constructor(url: string) {
        super(url, { origin });
        sockets.push(this);
        // Without a listener, a connection that breaks would throw.
        this.on("error", () => {});
      }

      override emit(name: string | symbol, ...args: unknown[]) {
        if (name !== "close") return super.emit(name, ...args);
        closed++;
        if (!holdCloses) return super.emit(name, ...args);
        held.push(() => super.emit(name, ...args));
        return true;
      }

      override close() {
        if (keeping) kept.push(() => super.close());
        else super.close();
      }

      override send(data: string) {
        sent.push(JSON.parse(data));
        super.send(data);
      }
    },
  };
}

export const CLIENT_APP = { name: "Example Worklist", version: "1.0.0" };
export const CLIENT_USER = { name: "Kim Example", email: "kim@example.org" };

type Status = LinkState["status"];

/**
 * Connects the real client to a hub, as a page at `ORIGIN` would.
 * The key store is in memory, and the client waits only milliseconds before it tries again.
 */
export async function connectClient(
  hub: { origin: string },
  overrides: Partial<ConnectOptions> = {},
  { holdCloses = false } = {},
) {
  const browser = browserFetch();
  const socket = browserWebSocket(holdCloses);
  const states: LinkState[] = [];
  const entries: LogEntry[] = [];
  const waiting: { status: Status; resolve: (state: LinkState) => void }[] = [];
  const keyStore = overrides.keyStore ?? memoryKeyStore();
  const link = await connect({
    app: CLIENT_APP,
    user: CLIENT_USER,
    hub: hub.origin,
    origin: ORIGIN,
    fetch: browser.fetch,
    WebSocket: socket.WebSocket,
    reconnect: { initialMs: 10, maxMs: 40, takenMs: 10 },
    storage: memoryStorage(),
    ...overrides,
    keyStore,
    log(entry) {
      entries.push(entry);
      overrides.log?.(entry);
    },
    onState(state) {
      states.push(state);
      overrides.onState?.(state);
      for (const waiter of waiting.splice(0)) {
        if (waiter.status === state.status) waiter.resolve(state);
        else waiting.push(waiter);
      }
    },
  });

  return {
    link,
    browser,
    socket,
    keyStore,
    /** Every state so far, in order. */
    states,
    statuses: () => states.map(({ status }) => status),
    /** How many events of this name have reached the client. */
    received: (name: string) =>
      entries.filter((entry) => entry.what === "event" && entry.name === name).length,
    /** Resolves with the next state of this status, or at once when it is the current one. */
    state: (status: Status) =>
      link.state.status === status
        ? Promise.resolve(link.state)
        : new Promise<LinkState>((resolve) => waiting.push({ status, resolve })),
  };
}

export type TestClient = Awaited<ReturnType<typeof connectClient>>;

/**
 * Gives a test file its hub and its clients, and ends them after each test.
 * The hub listens on a free port, and a pairing request times out within milliseconds.
 */
export function useHub() {
  let hub: Hub | undefined;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const { link, socket } of clients.splice(0)) {
      link.disconnect();
      // A socket that a test kept open would keep the hub from closing.
      socket.endKept();
    }
    await hub?.close();
  });

  /** Starts the hub of this test, after closing any earlier one. */
  async function start(options: HubOptions = {}) {
    await hub?.close();
    hub = await startHub({ port: 0, pairingTimeoutMs: 30, ...options });
    return hub;
  }

  /** Connects a client to the hub of this test. */
  async function client(overrides?: Partial<ConnectOptions>) {
    if (!hub) throw new Error("Start the hub first.");
    const connected = await connectClient(hub, overrides);
    clients.push(connected);
    return connected;
  }

  /** A hub, and a client that has `CASE` open as a report. */
  async function opened(options?: HubOptions) {
    const started = await start(options);
    const connected = await client();
    await openReport(connected, started);
    return { hub: started, ...connected };
  }

  return { start, client, opened };
}

/** A step in a handler that a test finishes by hand. */
export function gate() {
  const made = { passed: Promise.resolve(), open() {} };
  made.passed = new Promise<void>((resolve) => {
    made.open = resolve;
  });
  return made;
}

/** A synthetic case with one study. */
export const CASE: Case = {
  report: { id: "report-1" },
  patient: { id: "TEST-0001", name: "Test Patient", birthDate: "1970-01-01", sex: "other" },
  studies: [{ accession: "ACC-0001", modalities: ["CT"], description: "CT Thorax" }],
};

/** Opens a report, and waits until the hub has the client's answer to the broadcast. */
export async function openReport({ link }: TestClient, hub: Hub, facts: Case = CASE) {
  const observed = watch(hub);
  await link.openReport(facts);
  await observed.next("answer");
  observed.stop();
  expect(link.report?.versionId).toBe(hub.report?.versionId);
}
