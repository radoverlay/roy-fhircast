// Runner A: each scenario plays the subscriber on the raw wire against the stand-in hub.

import { expect, test } from "vitest";
import { ORIGIN } from "../hub/testing.ts";
import { scenariosFor } from "./load.ts";
import { playSubscriber } from "./play.ts";
import { startStandIn } from "./roy.ts";
import { run } from "./run.ts";

// Only the wait for "nothing more arrives" is sat through, so the scenarios run side by side.
const WAITS = { timeoutMs: 10_000, patienceMs: 10_000, quietMs: 150 };

test.concurrent.each(scenariosFor("hub"))(
  "$name: $title",
  { timeout: 60_000 },
  async (scenario) => {
    const bindings = { vars: {}, origin: ORIGIN, hub: "" };
    const { hub, roy } = await startStandIn(scenario, bindings, WAITS.timeoutMs);
    try {
      const wire = playSubscriber(hub, bindings, WAITS);
      expect(await run(scenario, { wire, roy })).toBeUndefined();
    } finally {
      await hub.close();
    }
  },
);
