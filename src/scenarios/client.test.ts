// Runner B: each scenario drives the real client against the stand-in hub, and what the client
// puts on the wire is checked against the scenario's subscriber steps.

import { expect, test } from "vitest";
import { Failure, Refusal } from "../client/reports.ts";
import { memoryKeyStore } from "../client/keys.ts";
import { memoryStorage } from "../client/node.ts";
import { connectClient, type TestClient } from "../client/testing.ts";
import type { Hub } from "../hub/hub.ts";
import { ORIGIN } from "../hub/testing.ts";
import { loadScenarios, scenariosFor } from "./load.ts";
import { startStandIn } from "./roy.ts";
import { createQueue, Divergence, run } from "./run.ts";
import type { Intent } from "./types.ts";
import { watchSubscriber } from "./watch.ts";

// Only the wait for "nothing more arrives" is sat through, so the scenarios run side by side.
const WAITS = { timeoutMs: 10_000, patienceMs: 10_000, quietMs: 150 };
const POLL = { interval: 5, timeout: WAITS.timeoutMs };
const TRYING = new Set(["connecting", "pairing", "reconnecting"]);
const { cases } = loadScenarios().fixtures;

/** A page that does with the client what each step intends. */
function clientPage(hub: Hub) {
  /** The handler calls that wait for a step to say how they end. */
  const calls = createQueue<{ resolve: () => void; reject: (error: Error) => void }>();
  const handle = () => new Promise<void>((resolve, reject) => calls.push({ resolve, reject }));
  let client: Promise<TestClient> | undefined;
  /** What a reload of the page keeps. */
  const kept = { keyStore: memoryKeyStore(), storage: memoryStorage() };

  function load() {
    client = connectClient(hub, kept).then((connected) => {
      connected.link.onReportText(handle);
      connected.link.onReportStatus(handle);
      return connected;
    });
  }

  async function link() {
    if (!client) throw new Divergence("the scenario has the page act before it connects");
    return (await client).link;
  }

  /** Ends a handler call as the step says. A call that stalls is left waiting for a later step. */
  async function answer(intent: Intent) {
    const call = await calls.take(WAITS.timeoutMs);
    if (!call) throw new Divergence("the client did not call the page's handler");
    if (intent.do === "stall") calls.items.unshift(call);
    else if (intent.do === "succeed") call.resolve();
    else if (intent.do === "fail") call.reject(new Failure(intent.message));
    else if (intent.do === "refuse") call.reject(new Refusal(intent.message));
  }

  async function perform(intent: Intent) {
    if (intent.do === "connect") {
      if (client) {
        // A link that waits for its user is asked to connect again, as from a click on the
        // button that the page shows once the link has stopped trying.
        const waiting = await link();
        await expect.poll(() => TRYING.has(waiting.state.status), POLL).toBe(false);
        void waiting.connect();
        return;
      }
      load();
    } else if (intent.do === "reload") {
      // The page goes away without a close, and comes back with nothing but its storage, once
      // the hub has seen its socket go.
      (await link()).disconnect();
      await expect.poll(() => hub.subscriber, POLL).toBeUndefined();
      load();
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

  return { perform, disconnect: async () => (await client)?.link.disconnect() };
}

test.concurrent.each(scenariosFor("client"))(
  "$name: $title",
  { timeout: 60_000 },
  async (scenario) => {
    const bindings = { vars: {}, origin: ORIGIN, hub: "" };
    const { hub, roy } = await startStandIn(scenario, bindings, WAITS.timeoutMs);
    const page = clientPage(hub);
    try {
      const wire = watchSubscriber(hub, bindings, WAITS);
      expect(await run(scenario, { wire, roy, page: page.perform })).toBeUndefined();
    } finally {
      await page.disconnect();
      await hub.close();
    }
  },
);
