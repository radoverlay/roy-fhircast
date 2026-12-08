import type { EventEnvelope, User } from "../protocol/messages.ts";
import type { StatusAction } from "../protocol/status.ts";
import type { Reply } from "./http.ts";

/** A connected subscriber, by the `client.name` it paired with, and who is signed in there. */
export type SubscriberInfo = { name: string; user: User };

/** How an update from Roy ended, as in the spec's "Confirming a status change". */
export type Outcome = { eventId: string } & (
  | { result: "confirmed"; by: "answer"; status: number }
  | { result: "confirmed"; by: "close" }
  | { result: "failed"; reason: string; status?: number }
  /** `closed` when the report closed without the change, so that no retry is possible. */
  | { result: "unconfirmed"; closed?: true }
);

export type StatusChange = {
  eventId: string;
  action: StatusAction;
  result: "pending" | Outcome["result"];
  reason?: string;
  /** It may have been performed, so Roy publishes nothing else for the report but a retry. */
  unresolved?: true;
};

export type ReportState = {
  id: string;
  versionId: string;
  /** The `DiagnosticReport.status` of the open event or of the latest update. */
  status: string;
  text?: string;
  /** The latest sign, preliminary, addendum or discard, until the report closes. */
  statusChange?: StatusChange;
};

export type HubEvent =
  | { type: "connect" | "disconnect"; subscriber: SubscriberInfo }
  /** A subscriber published an event, and the hub answered with `status`. */
  | { type: "event"; event: EventEnvelope; status: number; subscriber: SubscriberInfo }
  | {
      type: "answer";
      eventId: string;
      eventName: string;
      status: number;
      message?: string;
      subscriber: SubscriberInfo;
    }
  | { type: "unanswered"; eventId: string; eventName: string; subscriber: SubscriberInfo }
  /** An update from Roy ended. A status change may end again, as when a late 200 confirms it. */
  | { type: "outcome"; outcome: Outcome }
  /** The open report changed, or closed. */
  | { type: "report"; report: ReportState | undefined };

/**
 * One message on the wire, as the hub saw it, for tools that check what a subscriber sends.
 * It holds message contents, so it is never logged.
 */
export type WireMessage =
  /** A request that passed the Host and Origin checks. `reply` settles with the hub's answer. */
  | {
      kind: "request";
      method: string;
      path: string;
      origin: string;
      token?: string;
      body: string;
      reply: Promise<Reply>;
    }
  /** A subscriber opened a socket at this address, which the hub accepted. */
  | { kind: "socket"; url: string }
  | { kind: "frame"; from: "hub" | "subscriber"; data: string };
