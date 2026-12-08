// Helpers for tests that speak raw HTTP and WebSocket to a hub, as a subscriber would.

import { WebSocket } from "ws";
import { EVENTS, PATHS, PROTOCOL_VERSION } from "../protocol/constants.ts";
import type {
  App,
  CurrentContext,
  EventEnvelope,
  PairRequest,
  PairResponse,
  SessionConfirmRequest,
  SessionConfirmResponse,
  SessionRequest,
  SessionResponse,
  SubscribeRequest,
  SubscribeResponse,
  User,
} from "../protocol/messages.ts";
import { type Frame, parseFrame } from "../protocol/parse.ts";
import type { HubEvent } from "./types.ts";
import { clientProof, importSecret, randomToken, verifyHubProof } from "../protocol/proof.ts";

/** The origin that requests carry unless a test names another. */
export const ORIGIN = "http://localhost:5173";

type RequestOptions = Omit<RequestInit, "body" | "headers"> & {
  origin?: string;
  token?: string;
  /** Sent as a JSON body. */
  json?: unknown;
  /** Sent as a form-encoded body. */
  form?: Record<string, string>;
  headers?: Record<string, string>;
};

type Target = { origin: string };

type PairOptions = { origin?: string; client?: App };

/** A request to the hub with an `Origin` header, as a browser would send it. */
export function request(
  hub: Target,
  path: string,
  { origin = ORIGIN, token, json, form, headers, ...init }: RequestOptions = {},
): Promise<Response> {
  const body = json === undefined ? form && new URLSearchParams(form) : JSON.stringify(json);
  return fetch(new URL(path, hub.origin), {
    method: body === undefined ? "GET" : "POST",
    ...init,
    headers: {
      Origin: origin,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(json !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body,
  });
}

/** The JSON body of a response, which must be a success. */
export async function answer<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`${response.url} answered ${response.status}.`);
  return response.json();
}

type PairingKey = Pick<PairResponse, "pairingId" | "secret">;

type SessionOptions = { origin?: string; user?: User };

export async function pair(
  hub: Target,
  { origin, client = { name: "Example Worklist", version: "1.0.0" } }: PairOptions = {},
): Promise<PairResponse> {
  const response = await request(hub, PATHS.pair, {
    origin,
    json: { client, protocolVersions: [PROTOCOL_VERSION] } satisfies PairRequest,
  });
  return answer(response);
}

/** Runs the session exchange, checking the hub's proof as the client would. */
export async function startSession(
  hub: Target,
  { pairingId, secret }: PairingKey,
  {
    origin = ORIGIN,
    user = { name: "Kim Example", email: "kim@example.org" },
  }: SessionOptions = {},
): Promise<SessionConfirmResponse> {
  const clientNonce = randomToken();
  const started = await request(hub, PATHS.session, {
    origin,
    json: { pairingId, clientNonce } satisfies SessionRequest,
  });
  const { hubNonce, hubProof } = await answer<SessionResponse>(started);

  const key = await importSecret(secret);
  const parts = { clientNonce, hubNonce, origin };
  if (!(await verifyHubProof(key, parts, hubProof))) throw new Error("The hub proof is wrong.");
  const confirmed = await request(hub, PATHS.sessionConfirm, {
    origin,
    json: {
      pairingId,
      hubNonce,
      clientProof: await clientProof(key, parts),
      user,
    } satisfies SessionConfirmRequest,
  });
  return answer(confirmed);
}

/** Opens a socket to the hub, and collects the frames that arrive on it. */
export function openSocket(endpoint: string, origin = ORIGIN) {
  const socket = new WebSocket(endpoint, { origin });
  const frames: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  socket.on("message", (data: Buffer) => {
    const frame = parseFrame(data.toString());
    if (!frame) return;
    const waiter = waiting.shift();
    if (waiter) waiter(frame);
    else frames.push(frame);
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.on("open", resolve);
    socket.on("error", reject);
  });
  const closed = new Promise<void>((resolve) => {
    socket.on("close", () => resolve());
  });

  /** The next frame, in order of arrival, waiting for it if need be. */
  function next(): Promise<Frame> {
    const frame = frames.shift();
    return frame ? Promise.resolve(frame) : new Promise((resolve) => waiting.push(resolve));
  }

  return {
    socket,
    /** Rejects when the hub refuses the socket. */
    opened,
    closed,
    next,
    /** Frames that arrived and were not taken with `next`. */
    frames,

    /** The next frame, which must be an event. */
    async event(): Promise<EventEnvelope> {
      const frame = await next();
      if (frame.kind !== "event") throw new Error(`Expected an event, not a ${frame.kind} frame.`);
      return frame.frame;
    },

    answer(id: string, status: number | string = 200, message?: string) {
      socket.send(JSON.stringify({ id, status, ...(message && { message }) }));
    },

    close() {
      socket.close();
      return closed;
    },
  };
}

type SubscribeOptions = {
  origin?: string;
  events?: string;
  /** The `roy.window` of the request. */
  window?: string;
  /** Replaces whatever subscription the topic has. */
  takeOver?: boolean;
};

/** Subscribes, opens the socket and takes the confirmation frame from it. */
export async function subscribe(
  hub: Target,
  session: Pick<SessionConfirmResponse, "hub.url" | "hub.topic" | "access_token">,
  { origin, events = Object.values(EVENTS).join(","), window, takeOver }: SubscribeOptions = {},
) {
  const response = await request(hub, session["hub.url"], {
    origin,
    token: session.access_token,
    form: {
      "hub.channel.type": "websocket",
      "hub.mode": "subscribe",
      "hub.topic": session["hub.topic"],
      "hub.events": events,
      ...(window && { "roy.window": window }),
      ...(takeOver && { "roy.takeover": "true" }),
    } satisfies SubscribeRequest,
  });
  const body = await answer<SubscribeResponse>(response);
  const socket = openSocket(body["hub.channel.endpoint"], origin);
  const confirmation = await socket.next();
  if (confirmation.kind !== "confirmation") throw new Error("The first frame must confirm.");
  return { ...socket, endpoint: body["hub.channel.endpoint"], confirmation: confirmation.frame };
}

/** Pairs, starts a session and subscribes: a connected subscriber. */
export async function connect(hub: Target, options: PairOptions & SubscribeOptions = {}) {
  const pairing = await pair(hub, options);
  const session = await startSession(hub, pairing, options);
  return { pairing, session, ...(await subscribe(hub, session, options)) };
}

export type TestSubscriber = Awaited<ReturnType<typeof connect>>;

/** Publishes an event as a subscriber, and gives the response. */
export function publish(
  hub: Target,
  session: Pick<SessionConfirmResponse, "hub.url" | "access_token">,
  event: EventEnvelope,
  origin?: string,
): Promise<Response> {
  return request(hub, session["hub.url"], { origin, token: session.access_token, json: event });
}

/** The current context, as a subscriber reads it after a reconnect. */
export async function currentContext(
  hub: Target,
  session: Pick<SessionConfirmResponse, "hub.url" | "hub.topic" | "access_token">,
): Promise<CurrentContext> {
  const response = await request(hub, `${session["hub.url"]}/${session["hub.topic"]}`, {
    token: session.access_token,
  });
  return answer(response);
}

type OfType<T extends HubEvent["type"]> = Extract<HubEvent, { type: T }>;

function isType<T extends HubEvent["type"]>(event: HubEvent, type: T): event is OfType<T> {
  return event.type === type;
}

/** Collects a hub's observer events, so a test can await the next one of a type. */
export function watch(hub: { observe(listener: (event: HubEvent) => void): () => void }) {
  const events: HubEvent[] = [];
  const waiting: { type: HubEvent["type"]; resolve: (event: HubEvent) => void }[] = [];
  const stop = hub.observe((event) => {
    const index = waiting.findIndex(({ type }) => type === event.type);
    if (index === -1) events.push(event);
    else waiting.splice(index, 1)[0]?.resolve(event);
  });

  return {
    /** Events that were observed and not taken with `next`. */
    events,
    stop,

    /** The next event of a type, in order, waiting for it if need be. */
    async next<T extends HubEvent["type"]>(type: T): Promise<OfType<T>> {
      const index = events.findIndex((event) => event.type === type);
      const event =
        index === -1
          ? await new Promise<HubEvent>((resolve) => waiting.push({ type, resolve }))
          : events.splice(index, 1)[0];
      if (!event || !isType(event, type)) throw new Error(`Expected a ${type} event.`);
      return event;
    },
  };
}
