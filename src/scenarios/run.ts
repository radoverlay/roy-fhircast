// Walks the steps of a scenario. What each step means on the wire is up to the `Wire` given:
// one plays the subscriber against a hub, another watches a subscriber at the stand-in hub.

import type { Pattern } from "./match.ts";
import type {
  Intent,
  RequestSpec,
  ResponseSpec,
  RoyStep,
  Scenario,
  SeesStep,
  Step,
} from "./types.ts";

/**
 * What happened differs from the scenario.
 * The message is in plain words and holds no message contents.
 */
export class Divergence extends Error {}

/** The subscriber's and the hub's steps, as one side of the wire performs or checks them. */
export type Wire = {
  /** Turns to the connection of the first subscriber, or of the second. */
  use?(connection: "first" | "second"): void;
  /** `lenient` passes over what does not fit, where the scenario only sets the scene. */
  request(request: RequestSpec, lenient: boolean): Promise<void>;
  /** The hub's answer to the latest request. */
  response(response: ResponseSpec): Promise<void>;
  socketOpens(url: Pattern, lenient: boolean): Promise<void>;
  /** The hub ends the socket, or the subscriber does, as when its page goes away. */
  socketCloses(by: "hub" | "subscriber"): Promise<void>;
  frame(actor: "hub" | "subscriber", frame: Pattern, lenient: boolean): Promise<void>;
  /** After the last step: nothing may be left that the scenario does not have. */
  finish(): Promise<void>;
};

/** Roy's steps, mapped to the controls of the hub at hand. */
export type Roy = {
  act(step: RoyStep): void | Promise<void>;
  sees(step: SeesStep): Promise<void>;
};

type Run = {
  wire: Wire;
  roy: Roy;
  /** Makes the page do what a step intends. Left out when the runner itself is the subscriber. */
  page?: (intent: Intent) => void | Promise<void>;
  /** Whether the steps of `given` scenarios are held to loosely. */
  lenientGiven?: boolean;
};

/** Runs a scenario, and gives where it diverged, or undefined when it did not. */
export function run(scenario: Scenario, { wire, roy, page, lenientGiven = false }: Run) {
  async function perform(step: Step) {
    const lenient = lenientGiven && step.given;
    wire.use?.(step.connection ?? "first");
    if (step.intent) await page?.(step.intent);
    if ("action" in step) return roy.act(step);
    if ("sees" in step) return roy.sees(step);
    if ("request" in step) return wire.request(step.request, lenient);
    if ("response" in step) return wire.response(step.response);
    if ("frame" in step) return wire.frame(step.actor, step.frame, lenient);
    if ("socket" in step) {
      return step.socket === "open"
        ? wire.socketOpens(step.url, lenient)
        : wire.socketCloses(step.actor);
    }
    return undefined;
  }

  async function from(index: number): Promise<string | undefined> {
    const step = scenario.steps[index];
    try {
      if (step) await perform(step);
      else await wire.finish();
    } catch (error) {
      if (!(error instanceof Divergence)) throw error;
      return `${step?.from ?? `the end of ${scenario.name}`}: ${error.message}`;
    }
    return step && from(index + 1);
  }

  return from(0);
}

/** A line of things that arrive, from which a step takes the next. */
export function createQueue<T>() {
  const items: T[] = [];
  let wake: (() => void) | undefined;

  /** Removes and gives the first item that fits, waiting for it. Undefined when none comes in time. */
  async function take(
    timeoutMs: number,
    fits: (item: T) => boolean = () => true,
  ): Promise<T | undefined> {
    const index = items.findIndex(fits);
    if (index !== -1) return items.splice(index, 1)[0];
    if (timeoutMs <= 0) return undefined;
    const started = Date.now();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    return take(timeoutMs - (Date.now() - started), fits);
  }

  return {
    items,
    take,
    push(item: T) {
      items.push(item);
      wake?.();
    },
  };
}

/** The value of a promise, or undefined when it does not settle in time. */
export async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a runner waits, in milliseconds. */
export type Waits = {
  /** For the hub and for Roy. It must outlast the hub's own timeouts. */
  timeoutMs: number;
  /** For the subscriber, which is a person at a page when a scenario is replayed. */
  patienceMs: number;
  /** After the last step, for anything the scenario does not have. */
  quietMs: number;
};
