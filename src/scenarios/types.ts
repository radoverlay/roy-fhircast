// The scenario format, as scenarios/README.md and scenarios/scenario.schema.json define it.

import type { Case } from "../fhir/build.ts";
import type { StatusAction } from "../protocol/status.ts";
import type { Pattern } from "./match.ts";

/** What a scenario can check: a hub, the client, or a developer's page. */
export type Consumer = "hub" | "client" | "page";

/** What the page does at a step, in its first window unless `window` says otherwise. */
export type Intent = { window?: "second" } & (
  | { do: "connect"; takeOver?: true }
  | { do: "close" | "succeed" | "stall" | "reload" | "lose-socket" }
  | { do: "open"; case: string }
  | { do: "fail" | "refuse"; message: string }
);

export type RequestSpec = {
  method: "GET" | "POST";
  /** May hold a variable in braces, as in `/hub/{topic}`. */
  path: string;
  bearer?: Pattern;
  /** The `Origin` of this one request, where it is not the subscriber's own. */
  origin?: string;
  json?: Pattern;
  form?: Pattern;
};

export type ResponseSpec = { status: number; json?: Pattern };

export type RoyAction =
  | "approve-pairing"
  | "deny-pairing"
  | "ignore-pairing"
  | "send-text"
  | StatusAction
  | "retry"
  | "drop-socket"
  | "drop-socket-after-next-event"
  | "forget-pairings"
  | "expire-tokens"
  | "restart"
  | "wrong-hub-proof"
  | "send-frame";

export type RoyStep = {
  actor: "roy";
  action: RoyAction;
  text?: string;
  frame?: Pattern;
  /** Roy cannot do this now, and nothing reaches the wire. */
  refused?: true;
};

export type SeesStep = {
  actor: "roy";
  sees: "confirmed" | "failed" | "unconfirmed";
  /** The id of the update that ended so. */
  event: Pattern;
  reason?: Pattern;
};

/** A step as a scenario file holds it. */
export type StepBody = { intent?: Intent } & (
  | { actor: "subscriber"; request: RequestSpec }
  | { actor: "hub"; response: ResponseSpec }
  | { actor: "subscriber"; socket: "open"; url: Pattern }
  | { actor: "hub" | "subscriber"; socket: "closed" }
  | { actor: "hub" | "subscriber"; frame: Pattern }
  | { actor: "subscriber"; intent: Intent }
  | RoyStep
  | SeesStep
);

export type Step = StepBody & {
  /** The file and the position the step comes from, for reports. */
  from: string;
  /** Whether the step comes from a `given` scenario. */
  given: boolean;
};

export type Scenario = {
  /** The file name without its extension. */
  name: string;
  title: string;
  consumers: Consumer[];
  /** The steps of the `given` scenarios, then its own. */
  steps: Step[];
};

export type Fixtures = {
  /** `facts` is what the page knows of the case. The rest is the case on the wire. */
  cases: Record<string, { facts: Case; report: unknown; patient: unknown; studies: unknown }>;
  texts: Record<string, string>;
};
