import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import { ANSWER_TIMEOUT_MS, EVENTS, PATHS } from "../protocol/constants.ts";
import type {
  App,
  Configuration,
  EventEnvelope,
  SubscribeRefusal,
  User,
} from "../protocol/messages.ts";
import { knownEvent, parseFrame, parseJson } from "../protocol/parse.ts";
import { MAX_BODY_BYTES, originAllowed, readBody, type Reply, send } from "./http.ts";
import { createPairingStore } from "./pairings.ts";
import { createRoy } from "./roy.ts";
import { bearerOf, createSessions, type PairingPolicy, type Session } from "./sessions.ts";
import { createSubscription } from "./subscription.ts";
import { createTopic } from "./topic.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { HubEvent, SubscriberInfo, WireMessage } from "./types.ts";

export type HubOptions = {
  /** Defaults to 44769. Pass 0 for any free port. */
  port?: number;
  /** Origins allowed beside any `http://localhost` and `http://127.0.0.1` origin. */
  allowedOrigins?: string[];
  /** Defaults to `approve`. */
  pairing?: PairingPolicy;
  /** How long a pair request waits for a decision. Defaults to 60 seconds. */
  pairingTimeoutMs?: number;
  /** A JSON file that keeps the pairings across restarts. */
  pairingsFile?: string;
  /** Who is signed in on the Roy side. */
  user?: User;
  app?: App;
  /** How long the hub waits for the answer to an event. Defaults to 10 seconds. */
  answerTimeoutMs?: number;
  /** Defaults to one hour. */
  tokenLifetimeSeconds?: number;

  /** Receives event names, ids and statuses, never message contents. */
  log?: (entry: LogEntry) => void;
};

export type Hub = Awaited<ReturnType<typeof startHub>>;

const DEFAULT_PORT = 44769;
const HUB_PATH = "/hub";
const SOCKET_PATH = `${HUB_PATH}/ws/`;
/** How long a hub nonce waits for its confirmation. */
const NONCE_LIFETIME_MS = 60_000;
/**
 * How long a socket address waits for its socket. It holds the topic meanwhile, and a client
 * opens it at once, so the time is short.
 */
const ADDRESS_LIFETIME_MS = 5000;

const CONFIGURATION: Configuration = {
  eventsSupported: Object.values(EVENTS),
  websocketSupport: true,
  fhircastVersion: "3.0.0",
  fhirVersion: "R4",
  getCurrentSupport: true,
  capabilities: { supportsGetCurrentContext: true },
};

const TAKEN: SubscribeRefusal = {
  "roy.reason": "taken",
  "hub.reason": "The topic already has a subscription.",
};

// Taken as text, since a URL parser throws on a path such as `//`.
const pathOf = (request: IncomingMessage) => (request.url ?? "/").split("?")[0] ?? "/";

const infoOf = ({ client, user }: Session): SubscriberInfo => ({ name: client.name, user });

/** Starts a stand-in for Roy Desktop: the hub, and the controls of the report editor. */
export async function startHub(options: HubOptions = {}) {
  const {
    allowedOrigins = [],
    answerTimeoutMs = ANSWER_TIMEOUT_MS,
    user = { name: "Robin Example", email: "robin@example.org" },
    app = { name: "Roy stand-in hub", version: "0.0.0" },
    log = () => {},
  } = options;
  let port = options.port ?? DEFAULT_PORT;
  const origin = () => `http://127.0.0.1:${port}`;

  const listeners = new Set<(event: HubEvent) => void>();
  const emit = (event: HubEvent) => {
    for (const listener of listeners) listener(event);
  };

  const taps = new Set<(message: WireMessage) => void>();
  const tap = (message: WireMessage) => {
    for (const listener of taps) listener(message);
  };

  const topic = createTopic();
  const sessions = createSessions({
    pairings: createPairingStore(options.pairingsFile),
    policy: options.pairing ?? "approve",
    pairingTimeoutMs: options.pairingTimeoutMs ?? 60_000,
    tokenLifetimeSeconds: options.tokenLifetimeSeconds ?? 3600,
    pendingLifetimeMs: NONCE_LIFETIME_MS,
    describe: () => ({ "hub.url": origin() + HUB_PATH, "hub.topic": topic.id, user, app }),
  });

  const subscription = createSubscription({
    answerTimeoutMs,
    pendingLifetimeMs: ADDRESS_LIFETIME_MS,
    topicId: () => topic.id,
    log,
    emit,
    tap,
    onAnswer: (answer) => roy.answered(answer),
  });
  const roy = createRoy({ topic, broadcast: subscription.broadcast, answerTimeoutMs, emit });

  function subscribe(session: Session, form: URLSearchParams): Reply {
    const events = form.get("hub.events");
    if (
      form.get("hub.channel.type") !== "websocket" ||
      form.get("hub.mode") !== "subscribe" ||
      form.get("hub.topic") !== topic.id ||
      !events
    ) {
      return { status: 400 };
    }
    const { origin: from, pairingId } = session;
    const id = subscription.reserve(
      { info: infoOf(session), events, origin: from, pairingId },
      form.get("roy.takeover") === "true",
    );
    if (!id) return { status: 409, body: TAKEN };
    const endpoint = `ws://127.0.0.1:${port}${SOCKET_PATH}${id}`;
    return { status: 202, body: { "hub.channel.endpoint": endpoint } };
  }

  function publish(session: Session, body: string): Reply {
    const frame = parseFrame(body);
    if (frame?.kind !== "event" || frame.frame.event["hub.topic"] !== topic.id) {
      return { status: 400 };
    }
    const event = frame.frame;
    // In this version only Roy publishes updates.
    const refused = knownEvent(event.event["hub.event"]) === EVENTS.update;
    const { status, broadcast }: { status: number; broadcast?: EventEnvelope } = refused
      ? { status: 403 }
      : topic.accept(event);
    log({ what: "published", name: event.event["hub.event"], id: event.id, status });
    return {
      status,
      // The publisher has its answer before the broadcast.
      after() {
        emit({ type: "event", event: broadcast ?? event, status, subscriber: infoOf(session) });
        if (!broadcast) return;
        subscription.broadcast(broadcast);
        roy.received(broadcast);
      },
    };
  }

  /** The requests under `hub.url` that carry a token. */
  function routeHub(request: IncomingMessage, path: string, from: string, body: string): Reply {
    const session = sessions.authorize(request.headers.authorization, from);
    if (!session) return { status: 401 };
    const contentType = request.headers["content-type"] ?? "";
    if (request.method === "POST" && path === HUB_PATH) {
      if (contentType.startsWith("application/x-www-form-urlencoded")) {
        return subscribe(session, new URLSearchParams(body));
      }
      if (contentType.startsWith("application/json")) return publish(session, body);
      return { status: 400 };
    }
    if (request.method === "GET" && path.startsWith(`${HUB_PATH}/`)) {
      return path === `${HUB_PATH}/${topic.id}`
        ? { status: 200, body: topic.current() }
        : { status: 400 };
    }
    return { status: 404 };
  }

  async function route(
    request: IncomingMessage,
    path: string,
    from: string,
    body: string,
  ): Promise<Reply> {
    switch (`${request.method} ${path}`) {
      case `GET ${PATHS.configuration}`:
        return { status: 200, body: CONFIGURATION };
      case `POST ${PATHS.pair}`:
        return sessions.pair(from, parseJson(body));
      case `POST ${PATHS.session}`:
        return sessions.start(from, parseJson(body));
      case `POST ${PATHS.sessionConfirm}`:
        return sessions.confirm(from, parseJson(body));
      default:
        return path === HUB_PATH || path.startsWith(`${HUB_PATH}/`)
          ? routeHub(request, path, from, body)
          : { status: 404 };
    }
  }

  /**
   * The origin of a request that may go on, or undefined for one that is answered 403.
   * The Host check stops DNS rebinding, and the Origin check stops other websites.
   * The log names the header at fault and never what it held, since a bare 403 says little to
   * a developer who typed `localhost` or forgot to allow an origin.
   */
  function allowedOrigin({ headers }: IncomingMessage) {
    const from = headers.origin;
    let fault;
    if (headers.host !== `127.0.0.1:${port}`) fault = `the Host header is not 127.0.0.1:${port}`;
    else if (from === undefined) fault = "the Origin header is missing";
    else if (!originAllowed(from, allowedOrigins)) fault = "the Origin header is not allowed";
    if (fault) log({ what: "refused", name: fault });
    return fault ? undefined : from;
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const pathname = pathOf(request);
    const finish = (reply: Reply) => {
      log({ what: "request", name: `${request.method} ${pathname}`, status: reply.status });
      send(response, reply);
      reply.after?.();
    };
    const from = allowedOrigin(request);
    if (!from) return finish({ status: 403 });
    response.setHeader("Access-Control-Allow-Origin", from);
    response.setHeader("Vary", "Origin");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET, POST");
      response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      return finish({ status: 204 });
    }
    const body = await readBody(request);
    if (body === undefined) return finish({ status: 413 });
    const reply = route(request, pathname, from, body);
    const token = bearerOf(request.headers.authorization);
    const method = request.method ?? "";
    tap({ kind: "request", method, path: pathname, origin: from, token, body, reply });
    return finish(await reply);
  }

  const server = createServer((request, response) => {
    // A request that breaks off mid-body must not take the hub down.
    handle(request, response).catch(() => response.destroy());
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  server.on("upgrade", (request, socket, head) => {
    const pathname = pathOf(request);
    const from = allowedOrigin(request);
    const claimed =
      from && pathname.startsWith(SOCKET_PATH)
        ? subscription.claim(pathname.slice(SOCKET_PATH.length), from)
        : undefined;
    if (!claimed) {
      socket.end(`HTTP/1.1 ${from ? "404 Not Found" : "403 Forbidden"}\r\n\r\n`);
      return;
    }
    tap({ kind: "socket", url: `ws://127.0.0.1:${port}${pathname}` });
    sockets.handleUpgrade(request, socket, head, (webSocket) =>
      subscription.attach(webSocket, claimed, topic.report?.open),
    );
  });

  async function listen() {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address && typeof address !== "string") ({ port } = address);
  }

  async function unlisten() {
    if (!server.listening) return;
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }

  await listen();

  return {
    port,
    /** `http://127.0.0.1` with the bound port. */
    origin: origin(),
    /** The `hub.url` that sessions are given. */
    url: origin() + HUB_PATH,
    get topic() {
      return topic.id;
    },
    /** The open report as Roy sees it, or undefined when none is open. */
    get report() {
      return roy.report();
    },
    /** The subscriber whose socket is open, if there is one. */
    get subscriber() {
      return subscription.current();
    },

    /** Roy publishes a draft of the report text. A 200 or a 202 confirms it. */
    sendText: roy.sendText,
    /**
     * Roy publishes a sign, preliminary sign, addendum or discard, with the given text or else
     * the current one. The outcome follows the spec's "Confirming a status change".
     */
    setStatus: roy.setStatus,
    /** Roy publishes the failed or unconfirmed status change again, under the same event id. */
    retry: roy.retry,

    /** Calls the listener with each observer event, until the returned function is called. */
    observe(listener: (event: HubEvent) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /**
     * Calls the listener with each message on the wire, until the returned function is called.
     * The messages hold contents, so a listener must not log them.
     */
    tap(listener: (message: WireMessage) => void) {
      taps.add(listener);
      return () => void taps.delete(listener);
    },

    /** Failures to inject, for testing how a subscriber recovers. */
    fail: {
      /** Cuts the socket now, as a lost connection would. */
      dropSockets: () => subscription.drop(),
      /** Cuts the socket that receives the next event, right after it is sent and unanswered. */
      dropOnNextEvent: () => subscription.dropOnNextEvent(),
      /** While offline the hub refuses connections, as when Roy is not running. */
      offline: async (on: boolean) => {
        if (!on) return server.listening ? undefined : listen();
        subscription.drop();
        return unlisten();
      },
      /** While set, the session answer carries a `hubProof` that does not verify. */
      wrongHubProof: (on: boolean) => sessions.setWrongHubProof(on),
      /**
       * Forgets one pairing, or all of them: a subscription under it ends, and the next
       * session answers 401.
       */
      forgetPairing: (pairingId?: string) => {
        sessions.forget(pairingId);
        subscription.end("The pairing was forgotten.", pairingId);
      },
      /**
       * The time for an answer ends now: every pending update is not confirmed, and every
       * delivery that waits for an answer is unanswered.
       */
      expireAnswers: () => {
        roy.expire();
        subscription.expire();
      },
      /** The time for a decision ends now for every pairing request that waits for one. */
      expirePairingRequests: () => sessions.expirePairingRequests(),
      /** Every token stops working now. Open sockets stay. */
      expireTokens: () => sessions.reset(),
      /** Sends the subscriber a frame of the caller's making, to test what it tolerates. */
      sendFrame: (frame: unknown) => subscription.sendFrame(frame),
      /** Roy restarts: the subscription ends, and the next session has a new, empty topic. */
      restart: () => {
        subscription.end("The Roy session ended.");
        sessions.reset();
        roy.reset();
        topic.restart();
        emit({ type: "report", report: undefined });
      },
    },

    async close() {
      roy.reset();
      subscription.end("The hub closed.");
      await unlisten();
    },
  };
}
