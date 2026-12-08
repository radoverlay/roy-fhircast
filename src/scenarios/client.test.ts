// Runner B: each scenario drives the real client against the stand-in hub, and what the client
// puts on the wire is checked against the scenario's subscriber steps.

import { expect, test } from "vitest";
import { Failure, Refusal } from "../client/reports.ts";
import { type KeyStore, memoryKeyStore } from "../client/keys.ts";
import type { Fetch } from "../client/loopback.ts";
import { fetchFrom, memoryStorage } from "../client/node.ts";
import { connectClient, type TestClient } from "../client/testing.ts";
import type { Hub } from "../hub/hub.ts";
import { ORIGIN } from "../hub/testing.ts";
import { loadScenarios, scenariosFor } from "./load.ts";
import { startStandIn } from "./roy.ts";
import { createQueue, Divergence, run, sleep, type Wire } from "./run.ts";
import type { Intent, Step } from "./types.ts";
import { watchSubscriber } from "./watch.ts";

// Only the wait for "nothing more arrives" is sat through, so the scenarios run side by side.
const WAITS = { timeoutMs: 10_000, patienceMs: 10_000, quietMs: 150 };
const TRYING = new Set(["connecting", "pairing", "reconnecting"]);
const { cases } = loadScenarios().fixtures;

// Not `expect.poll`, which finds no test to belong to once another of the concurrent tests
// has ended.
async function until(
  holds: () => boolean,
  otherwise: string,
  end = Date.now() + WAITS.timeoutMs,
): Promise<void> {
  if (holds()) return;
  if (Date.now() > end) throw new Divergence(otherwise);
  await sleep(5);
  await until(holds, otherwise, end);
}

/** Lets one caller pass for each time that it is opened, in the order they came. */
function turnstile() {
  const waiting: (() => void)[] = [];
  let open = 0;
  return {
    waiting,
    async pass() {
      if (open > 0) open--;
      else await new Promise<void>((resolve) => waiting.push(resolve));
    },
    admit() {
      const next = waiting.shift();
      if (next) next();
      else open++;
    },
  };
}

/** A window with a page that does with the client what each step intends. */
function clientWindow(hub: Hub, keyStore: KeyStore, fetch: Fetch) {
  /** The handler calls that wait for a step to say how they end. */
  const calls = createQueue<{ resolve: () => void; reject: (error: Error) => void }>();
  const handle = () => new Promise<void>((resolve, reject) => calls.push({ resolve, reject }));
  let client: Promise<TestClient> | undefined;
  /** The sockets of every page that the window has loaded: one from before a reload still closes. */
  const sockets: TestClient["socket"][] = [];
  /** What a reload of the page keeps. */
  const kept = { keyStore, storage: memoryStorage() };

  function load(takeOver?: boolean) {
    const options = { ...kept, fetch, takeOver };
    client = connectClient(hub, options, { holdCloses: true }).then((connected) => {
      sockets.push(connected.socket);
      connected.link.onReportText(handle);
      connected.link.onReportStatus(handle);
      return connected;
    });
  }

  async function page() {
    if (!client) throw new Divergence("the scenario has the page act before it connects");
    return client;
  }

  const link = async () => (await page()).link;

  /** Ends a handler call as the step says. A call that stalls is left waiting for a later step. */
  async function answer(intent: Intent) {
    const call = await calls.take(WAITS.timeoutMs);
    if (!call) throw new Divergence("the client did not call the page's handler");
    if (intent.do === "stall") calls.items.unshift(call);
    else if (intent.do === "succeed") call.resolve();
    else if (intent.do === "fail") call.reject(new Failure(intent.message));
    else if (intent.do === "refuse") call.reject(new Refusal(intent.message));
  }

  async function perform(intent: Intent, step: Step) {
    if (intent.do === "connect") {
      if (client) {
        // A link that waits for its user is asked to connect again, as from a click on the
        // button that the page shows once the link has stopped trying.
        const waiting = await link();
        await until(() => !TRYING.has(waiting.state.status), "the client went on trying");
        void waiting.connect({ takeOver: intent.takeOver });
        return;
      }
      load(intent.takeOver);
    } else if (intent.do === "reload") {
      // The page goes away without a close, and comes back with nothing but its storage.
      const gone = await page();
      // Where the step is not the one that closes the socket, the page is back before the hub
      // has seen its socket go, which a later step has.
      if (!("socket" in step)) gone.socket.keepOpen();
      gone.link.disconnect();
      if ("socket" in step) {
        await until(() => !hub.subscriber, "the hub did not see the page's socket close");
      }
      load();
    } else if (intent.do === "lose-socket") {
      (await page()).socket.lose();
    } else if (intent.do === "open") {
      const opened = (await link()).openReport(cases[intent.case]?.facts ?? Object());
      // The wire shows what became of it.
      opened.catch(() => {});
    } else if (intent.do === "close") {
      void (await link()).closeReport();
    } else {
      await answer(intent);
    }
  }

  return { perform, sockets, disconnect: async () => (await client)?.link.disconnect() };
}

test.concurrent.each(scenariosFor("client"))(
  "$name: $title",
  { timeout: 60_000 },
  async (scenario) => {
    const bindings = { vars: {}, origin: ORIGIN, hub: "" };
    const { hub, roy } = await startStandIn(scenario, bindings, WAITS.timeoutMs);
    // The windows of one browser share its key store, and each has a storage of its own.
    const keyStore = memoryKeyStore();
    // A subscribe request of the client waits for the step that has it. The client pauses
    // before it asks a second time, and what the scenario has between the two requests has
    // then happened when the second is sent, however long the pause or slow the machine.
    const subscribes = turnstile();
    const send = fetchFrom(ORIGIN);
    const fetch: Fetch = async (url, init = {}) => {
      const type = new Headers(init.headers).get("Content-Type");
      if (type === "application/x-www-form-urlencoded") await subscribes.pass();
      return send(url, init);
    };
    const windows = {
      first: clientWindow(hub, keyStore, fetch),
      second: clientWindow(hub, keyStore, fetch),
    };
    let disconnects = 0;
    hub.observe(({ type }) => {
      if (type === "disconnect") disconnects++;
    });
    const sockets = () => Object.values(windows).flatMap((window) => window.sockets);
    const closed = () => sockets().reduce((sum, socket) => sum + socket.closed, 0);
    try {
      const watched = watchSubscriber(hub, bindings, WAITS);
      const wire: Wire = {
        ...watched,
        async request(spec, lenient) {
          if (spec.form !== undefined) subscribes.admit();
          return watched.request(spec, lenient);
        },
        // The client learns that its socket closed at the step that has it, and not before. So
        // a page that acts at an earlier step has a client that takes the socket for open, and
        // one that acts at a later step has a client that knows.
        async socketCloses(by) {
          // A socket that its page gave up while the hub still held it ends at this step too.
          if (by === "subscriber") for (const socket of sockets()) socket.endKept();
          await watched.socketCloses();
          await until(() => closed() >= disconnects, "the client's socket did not close");
          for (const socket of sockets()) socket.tellCloses();
        },
        async finish() {
          await watched.finish();
          if (subscribes.waiting.length) {
            throw new Divergence(
              "the subscriber sent a subscribe request that the scenario does not have",
            );
          }
        },
      };
      const page = (intent: Intent, step: Step) =>
        windows[intent.window ?? "first"].perform(intent, step);
      expect(await run(scenario, { wire, roy, page })).toBeUndefined();
    } finally {
      // A page whose request still waits could not end otherwise.
      for (const pass of subscribes.waiting.splice(0)) pass();
      await Promise.all(Object.values(windows).map((window) => window.disconnect()));
      for (const socket of sockets()) socket.endKept();
      await hub.close();
    }
  },
);
