import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { EVENTS, PATHS } from "../protocol/constants.ts";
import type { App, Configuration, User } from "../protocol/messages.ts";
import { originAllowed, parseJson, type Reply, send } from "./http.ts";
import { createPairingStore } from "./pairings.ts";
import { createSessions, type PairingPolicy } from "./sessions.ts";
import { createTopic } from "./topic.ts";
import type { LogEntry } from "./types.ts";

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
  /** Defaults to one hour. */
  tokenLifetimeSeconds?: number;
  /** Receives event names, ids and statuses, never message contents. */
  log?: (entry: LogEntry) => void;
};

export type Hub = Awaited<ReturnType<typeof startHub>>;

const DEFAULT_PORT = 44769;
const HUB_PATH = "/hub";

const CONFIGURATION: Configuration = {
  eventsSupported: Object.values(EVENTS),
  websocketSupport: true,
  fhircastVersion: "3.0.0",
  fhirVersion: "R4",
  getCurrentSupport: true,
  capabilities: { supportsGetCurrentContext: true },
};

/** Starts a stand-in for Roy Desktop: the hub, and the controls of the report editor. */
export async function startHub(options: HubOptions = {}) {
  const {
    allowedOrigins = [],
    user = { name: "Robin Example", email: "robin@example.org" },
    app = { name: "Roy stand-in hub", version: "0.0.0" },
    log = () => {},
  } = options;
  let port = options.port ?? DEFAULT_PORT;
  const origin = () => `http://127.0.0.1:${port}`;

  const topic = createTopic();
  const sessions = createSessions({
    pairings: createPairingStore(options.pairingsFile),
    policy: options.pairing ?? "approve",
    pairingTimeoutMs: options.pairingTimeoutMs ?? 60_000,
    tokenLifetimeSeconds: options.tokenLifetimeSeconds ?? 3600,
    describe: () => ({ "hub.url": origin() + HUB_PATH, "hub.topic": topic.id, user, app }),
  });

  async function route(request: IncomingMessage, path: string, from: string): Promise<Reply> {
    const json = async () => parseJson(await text(request));
    switch (`${request.method} ${path}`) {
      case `GET ${PATHS.configuration}`:
        return { status: 200, body: CONFIGURATION };
      case `POST ${PATHS.pair}`:
        return sessions.pair(from, await json());
      case `POST ${PATHS.session}`:
        return sessions.start(from, await json());
      case `POST ${PATHS.sessionConfirm}`:
        return sessions.confirm(from, await json());
      default:
        return { status: 404 };
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const { pathname } = new URL(request.url ?? "/", origin());
    const finish = (reply: Reply) => {
      log({ what: "request", name: `${request.method} ${pathname}`, status: reply.status });
      send(response, reply);
      reply.after?.();
    };
    // The Host check stops DNS rebinding, and the Origin check stops other websites.
    const from = request.headers.origin;
    if (request.headers.host !== `127.0.0.1:${port}` || !originAllowed(from, allowedOrigins)) {
      return finish({ status: 403 });
    }
    response.setHeader("Access-Control-Allow-Origin", from);
    response.setHeader("Vary", "Origin");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET, POST");
      response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      return finish({ status: 204 });
    }
    return finish(await route(request, pathname, from));
  }

  const server = createServer((request, response) => void handle(request, response));
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address && typeof address !== "string") ({ port } = address);

  return {
    port,
    /** `http://127.0.0.1` with the bound port. */
    origin: origin(),
    /** The `hub.url` that sessions are given. */
    url: origin() + HUB_PATH,
    get topic() {
      return topic.id;
    },

    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
