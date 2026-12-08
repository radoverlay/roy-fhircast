import type { EventEnvelope, User } from "../protocol/messages.ts";
import type { Action } from "../protocol/status.ts";

/** What the hub logs: names, ids and statuses, never message contents. */
export type LogEntry = {
  what: string;
  /** An event name or a request line. */
  name?: string;
  id?: string;
  status?: number;
};

/** A connected subscriber, by the `client.name` it paired with, and who is signed in there. */
export type SubscriberInfo = { name: string; user: User };

export type StatusAction = Exclude<Action, "draft">;

/** How an update from Roy ended, as in the spec's "Confirming a status change". */
export type Outcome = { eventId: string } & (
  | { result: "confirmed"; by: "answer"; status: number }
  | { result: "confirmed"; by: "close" }
  | { result: "failed"; reason: string; status?: number }
  | { result: "unconfirmed" }
);

export type StatusChange = {
  eventId: string;
  action: StatusAction;
  result: "pending" | Outcome["result"];
  reason?: string;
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
  /** The open report changed, or closed. */
  | { type: "report"; report: ReportState | undefined };
