import { EVENTS, type EventName } from "./constants.ts";
import type {
  AnswerFrame,
  App,
  ConfirmationFrame,
  ContextEntry,
  CurrentContext,
  DenialFrame,
  EventEnvelope,
  User,
} from "./messages.ts";

// These parsers check only the fields this link relies on.
// Unknown frames give undefined, and unknown fields are ignored.

export type Frame =
  | { kind: "confirmation"; frame: ConfirmationFrame }
  | { kind: "denial"; frame: DenialFrame }
  | { kind: "event"; frame: EventEnvelope }
  | { kind: "answer"; frame: AnswerFrame };

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isApp(value: unknown): value is App {
  return isObject(value) && typeof value.name === "string" && typeof value.version === "string";
}

export function isUser(value: unknown): value is User {
  return isObject(value) && typeof value.name === "string" && typeof value.email === "string";
}

function isContext(value: unknown): value is ContextEntry[] {
  return (
    Array.isArray(value) && value.every((entry) => isObject(entry) && typeof entry.key === "string")
  );
}

function isSubscriptionFrame<M extends string>(
  value: Record<string, unknown>,
  mode: M,
): value is {
  "hub.mode": M;
  "hub.topic": string;
  "hub.events": string;
  "hub.lease_seconds": number;
} {
  return value["hub.mode"] === mode;
}

function isEvent(value: Record<string, unknown>): value is EventEnvelope {
  return (
    typeof value.id === "string" &&
    isObject(value.event) &&
    typeof value.event["hub.event"] === "string" &&
    isContext(value.event.context)
  );
}

/** A status sent as a number or as a string of digits. */
export function parseStatus(value: unknown): number | undefined {
  const status = typeof value === "string" && /^\d{3}$/.test(value) ? Number(value) : value;
  return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Event names compare without regard to case. */
export function knownEvent(name: string): EventName | undefined {
  return Object.values(EVENTS).find((known) => known.toLowerCase() === name.toLowerCase());
}

/** Undefined for text that is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Classifies one WebSocket message, from either side. */
export function parseFrame(data: string): Frame | undefined {
  const value = parseJson(data);
  if (!isObject(value)) return undefined;
  if (isSubscriptionFrame(value, "subscribe")) return { kind: "confirmation", frame: value };
  if (isSubscriptionFrame(value, "denied")) return { kind: "denial", frame: value };
  if (isEvent(value)) return { kind: "event", frame: value };
  const status = parseStatus(value.status);
  if (typeof value.id !== "string" || status === undefined) return undefined;
  const message = typeof value.message === "string" ? value.message : undefined;
  return { kind: "answer", frame: { id: value.id, status, ...(message && { message }) } };
}

export function parseCurrentContext(value: unknown): CurrentContext | undefined {
  if (!isObject(value) || !isContext(value.context)) return undefined;
  const type = value["context.type"];
  const versionId = value["context.versionId"];
  return {
    "context.type": typeof type === "string" ? type : "",
    ...(typeof versionId === "string" && { "context.versionId": versionId }),
    context: value.context,
  };
}

export function contextEntries(context: ContextEntry[], key: string): ContextEntry[] {
  return context.filter((entry) => entry.key === key);
}
