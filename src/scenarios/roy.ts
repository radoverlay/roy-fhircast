import { type Hub, type HubOptions, startHub } from "../hub/hub.ts";
import type { Outcome } from "../hub/types.ts";
import { type Bindings, make, match } from "./match.ts";
import { createQueue, Divergence, type Roy } from "./run.ts";
import type { RoyStep, Scenario } from "./types.ts";

/** Where pairing requests wait for Roy's steps to decide them. */
export function pairingDesk() {
  const requests = createQueue<(approved: boolean) => void>();
  return {
    requests,
    /** The hub's pairing policy. */
    policy: () => new Promise<boolean>((resolve) => requests.push(resolve)),
  };
}

type Desk = ReturnType<typeof pairingDesk>;

/** Maps Roy's steps to the controls of the stand-in hub. */
export function standInRoy(hub: Hub, desk: Desk, bindings: Bindings, timeoutMs: number) {
  const outcomes = createQueue<Outcome>();

  /** Follows an update that Roy publishes, or finds that Roy cannot publish it. */
  async function publish({ action, refused }: RoyStep, outcome: Promise<Outcome>) {
    const refusal = outcome.then(
      (ended) => {
        outcomes.push(ended);
        return false;
      },
      () => true,
    );
    // The stand-in refuses at once, while an outcome takes at least a trip to the subscriber.
    const wasRefused = await Promise.race([
      refusal,
      new Promise<boolean>((resolve) => setImmediate(resolve, false)),
    ]);
    if (wasRefused !== Boolean(refused)) {
      throw new Divergence(
        refused
          ? `Roy could ${action}, where the scenario has it refused`
          : `Roy could not ${action}`,
      );
    }
  }

  return {
    async act(step) {
      const { action } = step;
      switch (action) {
        case "approve-pairing":
        case "deny-pairing":
        case "ignore-pairing": {
          const decide = await desk.requests.take(timeoutMs);
          if (!decide) throw new Divergence("no pairing request reached Roy");
          // A request that is ignored stays undecided, and the hub times it out.
          if (action !== "ignore-pairing") decide(action === "approve-pairing");
          return undefined;
        }
        case "send-text":
          return publish(step, hub.sendText(step.text ?? ""));
        case "sign":
        case "preliminary":
        case "addendum":
        case "discard":
          return publish(step, hub.setStatus(action, step.text));
        case "retry":
          return publish(step, hub.retry());
        case "drop-socket":
          return hub.fail.dropSockets();
        case "drop-socket-after-next-event":
          return hub.fail.dropOnNextEvent();
        case "forget-pairings":
          return hub.fail.forgetPairing();
        case "wrong-hub-proof":
          return hub.fail.wrongHubProof(true);
        case "send-frame":
          return hub.fail.sendFrame(make(step.frame, bindings));
      }
    },

    async sees({ sees, event, reason }) {
      const eventId = make(event, bindings);
      const outcome = await outcomes.take(timeoutMs, (ended) => ended.eventId === eventId);
      if (!outcome) throw new Divergence("Roy did not learn how the update ended");
      if (outcome.result !== sees) {
        throw new Divergence(
          `Roy saw the update ${outcome.result}, where the scenario has ${sees}`,
        );
      }
      const given = outcome.result === "failed" ? outcome.reason : undefined;
      if (reason !== undefined && match(reason, given, bindings).length) {
        throw new Divergence("Roy saw another reason than the scenario has");
      }
    },

    /** Undoes what a step may have left switched on. */
    reset: () => hub.fail.wrongHubProof(false),
  } satisfies Roy & { reset(): void };
}

/**
 * Starts a stand-in hub for one scenario, with Roy's steps mapped to it.
 * A timeout that the scenario sits through is short, and every other one keeps its default.
 */
export async function startStandIn(
  scenario: Scenario,
  bindings: Bindings,
  timeoutMs: number,
  options: HubOptions = {},
) {
  const has = (key: "action" | "sees", value: string) =>
    scenario.steps.some((step: Record<string, unknown>) => step[key] === value);
  const desk = pairingDesk();
  const hub = await startHub({
    port: 0,
    pairing: desk.policy,
    ...(has("action", "ignore-pairing") && { pairingTimeoutMs: 50 }),
    ...(has("sees", "unconfirmed") && { answerTimeoutMs: 100 }),
    ...options,
  });
  return { hub, roy: standInRoy(hub, desk, bindings, timeoutMs) };
}
