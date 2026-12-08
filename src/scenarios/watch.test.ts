import { afterEach, expect, test } from "vitest";
import { type Hub, startHub } from "../hub/hub.ts";
import { connect, ORIGIN } from "../hub/testing.ts";
import { Divergence } from "./run.ts";
import { watchSubscriber } from "./watch.ts";

let hub: Hub;

afterEach(() => hub.close());

const WAITS = { timeoutMs: 1000, patienceMs: 1000, quietMs: 0 };

test("a socket opened at another address than the scenario has is a divergence", async () => {
  hub = await startHub({ port: 0 });
  const bindings = { vars: {}, origin: ORIGIN, hub: hub.origin };
  const wire = watchSubscriber(hub, bindings, WAITS);
  await connect(hub);
  const second = await connect(hub, { takeOver: true });
  bindings.vars = { endpoint: second.endpoint };

  const url = { $var: "endpoint" };
  await expect(wire.socketOpens(url, false)).rejects.toThrow(Divergence);
  await wire.socketOpens(url, false);
  // The steps of a given scenario only set the scene.
  await connect(hub, { takeOver: true });
  await wire.socketOpens(url, true);
  wire.stop();
});
