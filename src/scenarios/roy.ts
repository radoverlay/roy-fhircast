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

/** Finds whether Roy can publish an update. How it ends is observed. */
async function publish({ action, refused }: RoyStep, outcome: Promise<Outcome>) {
  const refusal = outcome.then(
    () => false,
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

/** Maps Roy's steps to the controls of the stand-in hub. */
export function standInRoy(hub: Hub, desk: Desk, bindings: Bindings, timeoutMs: number) {
  // One update may end more than once, as when a late answer confirms it after all.
  const outcomes = createQueue<Outcome>();
  const stop = hub.observe((event) => {
    if (event.type === "outcome") outcomes.push(event.outcome);
  });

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
        case "expire-tokens":
          return hub.fail.expireTokens();
        case "restart":
          return hub.fail.restart();
        case "wrong-hub-proof":
          return hub.fail.wrongHubProof(true);
        case "send-frame":
          return hub.fail.sendFrame(make(step.frame, bindings));
      }
    },

    async sees({ sees, event, reason }) {
      const eventId = make(event, bindings);
      const mine = (ended: Outcome) => ended.eventId === eventId;
      // Rather than sit through the time for an answer, the stand-in ends it at this step.
      if (sees === "unconfirmed" && !outcomes.items.some(mine)) hub.fail.expireAnswers();
      const outcome = await outcomes.take(timeoutMs, mine);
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
    reset() {
      stop();
      hub.fail.wrongHubProof(false);
    },
  } satisfies Roy & { reset(): void };
}

/**
 * Starts a stand-in hub for one scenario, with Roy's steps mapped to it.
 * The time for a pairing decision is short where the scenario sits through it, and every other
 * timeout keeps its default.
 */
export async function startStandIn(
  scenario: Scenario,
  bindings: Bindings,
  timeoutMs: number,
  options: HubOptions = {},
) {
  const ignores = scenario.steps.some(
    (step) => "action" in step && step.action === "ignore-pairing",
  );
  const desk = pairingDesk();
  const hub = await startHub({
    port: 0,
    pairing: desk.policy,
    ...(ignores && { pairingTimeoutMs: 50 }),
    ...options,
  });
  bindings.hub = hub.origin;
  return { hub, roy: standInRoy(hub, desk, bindings, timeoutMs) };
}
