import type { Hub } from "../hub/hub.ts";
import { scenariosFor } from "./load.ts";
import { type pairingDesk, standInRoy } from "./roy.ts";
import { run, type Waits } from "./run.ts";
import type { Intent } from "./types.ts";
import { watchSubscriber } from "./watch.ts";

/** What a step asks of the person at the page. */
function asked(intent: Intent) {
  const where = intent.window ? ", in a second window" : "";
  return `${action(intent)}${where}`;
}

function action(intent: Intent) {
  if (intent.do === "open") return `open the case ${intent.case} of scenarios/fixtures.json`;
  if (intent.do === "fail" || intent.do === "refuse") {
    return `${intent.do} what Roy sent, with the message "${intent.message}"`;
  }
  if (intent.do === "connect" && intent.takeOver) return "connect to Roy and take the link over";
  return {
    connect: "connect to Roy",
    close: "close the report",
    succeed: "do what Roy sent, and answer that it is done",
    stall: "leave what Roy sent unanswered",
    reload: "reload",
    "lose-socket": "lose its socket where the hub does not see it",
  }[intent.do];
}

/**
 * Replays a scenario against whatever subscriber connects to the stand-in hub, such as a
 * developer's page: it performs Roy's steps, watches the wire, and prints where the subscriber
 * diverged, in plain words and without message contents.
 * The hub's pairing policy must be the desk's while a replay runs.
 * Gives whether the subscriber followed the scenario.
 */
export async function replay(
  hub: Hub,
  desk: ReturnType<typeof pairingDesk>,
  name: string,
  print: (line: string) => void,
  waits: Waits,
): Promise<boolean> {
  const scenario = scenariosFor("page").find((candidate) => candidate.name === name);
  if (!scenario) {
    print(`there is no scenario ${name} for a page, try scenarios`);
    return false;
  }
  // Every replay starts from a hub that knows no pairing and holds no report.
  hub.fail.forgetPairing();
  hub.fail.restart();
  print(`scenario ${name}: ${scenario.title}`);
  const bindings = { vars: {}, origin: "", hub: hub.origin };
  const roy = standInRoy(hub, desk, bindings, waits.timeoutMs);
  const wire = watchSubscriber(hub, bindings, waits);
  try {
    const divergence = await run(scenario, {
      wire,
      roy,
      page: (intent) => print(`${name}: the page should now ${asked(intent)}`),
      lenientGiven: true,
    });
    print(
      divergence
        ? `scenario ${name}: the page diverged at ${divergence}`
        : `scenario ${name}: the page followed it`,
    );
    return divergence === undefined;
  } finally {
    wire.stop();
    roy.reset();
  }
}
