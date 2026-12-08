import type { OperationOutcome, Reference, Resource } from "../fhir/types.ts";

/** What a person would recognize, with no internal identifiers. */
export type User = { name: string; email: string };

export type App = { name: string; version: string };

export type PairRequest = { client: App; protocolVersions: number[] };

/** `secret` is 32 random bytes as base64url. */
export type PairResponse = { pairingId: string; secret: string };

export type SessionRequest = { pairingId: string; clientNonce: string };

export type SessionResponse = { hubNonce: string; hubProof: string };

export type SessionConfirmRequest = {
  pairingId: string;
  hubNonce: string;
  clientProof: string;
  user: User;
};

export type SessionConfirmResponse = {
  "hub.url": string;
  "hub.topic": string;
  access_token: string;
  /** Seconds. */
  expires_in: number;
  protocolVersion: number;
  user: User;
  app: App;
};

export type Configuration = {
  eventsSupported: string[];
  websocketSupport: boolean;
  fhircastVersion?: string;
  fhirVersion?: string;
  getCurrentSupport?: boolean;
  capabilities?: { supportsGetCurrentContext?: boolean };
};

/**
 * Sent form-encoded. `hub.events` is the event names joined by commas.
 * The `roy.` fields are this link's own.
 */
export type SubscribeRequest = {
  "hub.channel.type": "websocket";
  "hub.mode": "subscribe";
  "hub.topic": string;
  "hub.events": string;
  /** Identifies the window that subscribes, which may replace its own earlier subscription. */
  "roy.window"?: string;
  /** Replaces whatever subscription the topic has. */
  "roy.takeover"?: "true";
};

export type SubscribeResponse = { "hub.channel.endpoint": string };

/** The body of the 409 to a subscribe request, while the topic has another subscription. */
export type SubscribeRefusal = { "roy.reason": "taken"; "hub.reason"?: string };

export type ConfirmationFrame = {
  "hub.mode": "subscribe";
  "hub.topic": string;
  "hub.events": string;
  "hub.lease_seconds": number;
};

export type DenialFrame = {
  "hub.mode": "denied";
  "hub.topic": string;
  "hub.events": string;
  "hub.reason"?: string;
  /** Another subscription replaced this one, so the client must not connect again on its own. */
  "roy.reason"?: "replaced";
};

export type ContextEntry<R extends Resource = Resource> = {
  key: string;
  resource?: R;
  reference?: Reference;
};

export type EventBody = {
  "hub.topic": string;
  "hub.event": string;
  "context.versionId"?: string;
  "context.priorVersionId"?: string;
  context: ContextEntry[];
};

export type EventEnvelope = { timestamp: string; id: string; event: EventBody };

/** `message` is a short reason for a person, sent with a failure status. */
export type AnswerFrame = { id: string; status: number; message?: string };

/** With no report open, `context.type` is empty and `context` has no entries. */
export type CurrentContext = {
  "context.type": string;
  "context.versionId"?: string;
  context: ContextEntry[];
};

/** The one context entry of a `syncerror` event. */
export type SyncErrorEntry = { key: "operationoutcome"; resource: OperationOutcome };
