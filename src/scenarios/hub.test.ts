// Runner A: each scenario plays the subscriber on the raw wire against the stand-in hub.

import { expect, test } from "vitest";
import { ORIGIN } from "../hub/testing.ts";
import { scenariosFor } from "./load.ts";
import { playSubscriber } from "./play.ts";
import { startStandIn } from "./roy.ts";
import { run } from "./run.ts";

const WAITS = { timeoutMs: 5000, patienceMs: 5000, quietMs: 25 };

test.each(scenariosFor("hub"))("$name: $title", { timeout: 30_000 }, async (scenario) => {
  const bindings = { vars: {}, origin: ORIGIN };
  const { hub, roy } = await startStandIn(scenario, bindings, WAITS.timeoutMs);
  try {
    const wire = playSubscriber(hub, bindings, WAITS);
    expect(await run(scenario, { wire, roy })).toBeUndefined();
  } finally {
    await hub.close();
  }
});
