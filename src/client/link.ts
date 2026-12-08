import { buildEvent } from "../fhir/events.ts";
import { EVENTS, type EventName, HUB_ORIGIN, PATHS } from "../protocol/constants.ts";
import type {
  AnswerFrame,
  Configuration,
  ContextEntry,
  CurrentContext,
  EventEnvelope,
  SubscribeRefusal,
  SubscribeRequest,
  SubscribeResponse,
} from "../protocol/messages.ts";
import { isApp, isUser, parseCurrentContext, parseFrame } from "../protocol/parse.ts";
import { indexedDbKeyStore, type StoredPairing } from "./keys.ts";
import { loopbackFetch, loopbackPermission, Unreachable } from "./loopback.ts";
import { createReports } from "./reports.ts";
import { errorName, HubError, pair, type Session, startSession } from "./session.ts";
import type { ConnectOptions, Link, LinkState, Socket, StopReason } from "./types.ts";

/** Ends an attempt to connect in a state that waits for the page. */
class Halt extends Error {
  state: LinkState;

  constructor(state: LinkState) {
    super(state.status);
    this.state = state;
  }
}

const stopped = (reason: StopReason) => new Halt({ status: "stopped", reason });

/** Thrown inside an attempt that a later attempt, or a disconnect, has replaced. */
class Replaced extends Error {}

/** A page in a sandboxed frame has no storage, and then finds no report again after a reload. */
function tabStorage(): ConnectOptions["storage"] {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Connects the page to Roy: it pairs if need be, starts a session, subscribes and opens the
 * socket, and from then on reconnects on its own.
 *
 * The promise resolves once the first attempt has ended, however it ended, so that the page can
 * register its handlers on the link either way.
 * It does not reject for anything a user can cause.
 * How the attempt ended is in `link.state`, and every later change arrives through `onState`,
 * which is all a status indicator needs.
 * Show a "Connect to Roy" button, which calls `link.connect()`, in every state except
 * `connecting`, `pairing`, `connected` and `reconnecting`.
 */
export async function connect(options: ConnectOptions): Promise<Link> {
  const {
    app,
    user,
    hub = HUB_ORIGIN,
    origin = location.origin,
    keyStore = indexedDbKeyStore(),
    permission = loopbackPermission,
    log = () => {},
  } = options;
  // Otherwise the hub would refuse the pairing or the session with a 400, which says less.
  if (!isApp(app) || !isUser(user)) {
    throw new TypeError(
      "connect needs `app` with a name and a version, and `user` with a name and an email.",
    );
  }
  const { storage = tabStorage() } = options;
  const openKey = `roy-fhircast.open:${hub}`;
  const request = loopbackFetch(options.fetch ?? ((url, init) => fetch(url, init)));
  const target = { request, hub };
  const SocketImpl: new (url: string) => Socket = options.WebSocket ?? WebSocket;
  const { initialMs = 500, maxMs = 30_000, takenMs = 500 } = options.reconnect ?? {};

  let state: LinkState = { status: "stopped", reason: "disconnected" };
  /** The latest session. It is kept after a disconnect, to tell whether Roy restarted since. */
  let session: Session | undefined;
  let renewing: Promise<void> | undefined;
  let socket: Socket | undefined;
  /** Counts the attempts to connect, so that one can tell when it has been replaced. */
  let epoch = 0;
  let attempting: Promise<LinkState> | undefined;
  /** Set once connected. From then on a failed attempt is tried again. */
  let resuming = false;
  let delay = initialMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The id of the stored pairing that the hub answered it does not know, once reported. */
  let unrecognized: string | undefined;

  function setState(next: LinkState) {
    state = next;
    log({ what: "state", name: next.status });
    options.onState?.(next);
  }

  /** Shows that an attempt is under way, once for a run of attempts. */
  function showProgress() {
    const status = resuming ? "reconnecting" : "connecting";
    if (state.status !== status) setState({ status });
  }

  async function newPairing(
    interactive: boolean,
    live: () => void,
    reason: "not-paired" | "not-recognized",
  ): Promise<StoredPairing> {
    if (!interactive) throw new Halt({ status: "pairing-needed", reason });
    setState({ status: "pairing" });
    const pairing = await pair(target, app);
    live();
    if (typeof pairing === "string") throw stopped(pairing);
    // An earlier key is replaced only now that Roy's user has approved a new one.
    await keyStore.set(hub, pairing);
    live();
    unrecognized = undefined;
    showProgress();
    return pairing;
  }

  async function openSession(interactive: boolean, live: () => void): Promise<Session> {
    const stored = await keyStore.get(hub);
    live();
    let result = await startSession(
      target,
      stored ?? (await newPairing(interactive, live, "not-paired")),
      user,
      origin,
    );
    live();
    if (result === "unknown-pairing" && stored) {
      // A 401 proves nothing about who answered, so the key is kept and the page is told.
      // Only a request from the user that follows pairs again.
      const told = unrecognized === stored.pairingId;
      unrecognized = stored.pairingId;
      const pairing = await newPairing(interactive && told, live, "not-recognized");
      result = await startSession(target, pairing, user, origin);
      live();
    } else if (typeof result !== "string") {
      // Roy knows the pairing after all, so a later 401 is told to the page first again.
      unrecognized = undefined;
    }
    if (typeof result !== "string") return result;
    throw stopped(result === "unknown-pairing" ? "hub-error" : result);
  }

  /** Gives the address of the socket, or undefined while another subscription holds the topic. */
  async function subscribe(
    { url, topic, token }: Session,
    events: string[],
    takeOver: boolean,
  ): Promise<string | undefined> {
    const form: SubscribeRequest = {
      "hub.channel.type": "websocket",
      "hub.mode": "subscribe",
      "hub.topic": topic,
      "hub.events": events.join(","),
      ...(takeOver && { "roy.takeover": "true" }),
    };
    const response = await request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });
    if (response.status === 409) {
      const refusal: Partial<SubscribeRefusal> = await response.json();
      if (refusal["roy.reason"] === "taken") return undefined;
    }
    if (!response.ok) throw new HubError("the subscription", response.status);
    const body: SubscribeResponse = await response.json();
    return body["hub.channel.endpoint"];
  }

  /** Starts a new session under the stored pairing, after the hub refused the token. */
  async function renewSession() {
    const mine = epoch;
    const live = () => {
      if (mine !== epoch) throw new Replaced();
    };
    try {
      const next = await openSession(false, live);
      if (next.topic !== session?.topic) {
        // Roy restarted, and the socket belongs to a topic that is gone.
        void attempt(false);
        throw new Replaced();
      }
      session = next;
    } catch (error) {
      if (mine === epoch && error instanceof Halt) halt(error.state);
      throw error;
    } finally {
      renewing = undefined;
    }
  }

  /** Requests that find the token refused at the same time share one new session. */
  function renew() {
    renewing ??= renewSession();
    return renewing;
  }

  /** Sends a request that carries the token, once more under a new session after a 401. */
  async function authorized(send: (current: Session) => Promise<Response>): Promise<Response> {
    const used = session;
    if (!used) throw new Error("The link has no session.");
    const response = await send(used);
    if (response.status !== 401) return response;
    if (session === used) await renew();
    const current = session;
    if (current?.topic !== used.topic) throw new Replaced();
    return send(current);
  }

  async function publish(name: EventName, context: ContextEntry[], sent: (id: string) => void) {
    let id = "";
    const response = await authorized(({ url, topic, token }) => {
      const event = buildEvent(topic, name, context);
      ({ id } = event);
      sent(id);
      return request(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(event),
      });
    });
    log({ what: "published", name, id, status: response.status });
    return response.status;
  }

  async function currentContext(): Promise<CurrentContext> {
    const response = await authorized(({ url, topic, token }) =>
      request(`${url}/${topic}`, { headers: { Authorization: `Bearer ${token}` } }),
    );
    if (!response.ok) throw new HubError("the current context request", response.status);
    return parseCurrentContext(await response.json()) ?? { "context.type": "", context: [] };
  }

  const reports = createReports({
    connected: () => state.status === "connected",
    topic: () => session?.topic,
    publish,
    current: currentContext,
    ownOpen: {
      get: () => storage?.getItem(openKey) ?? undefined,
      set: (id) => (id ? storage?.setItem(openKey, id) : storage?.removeItem(openKey)),
    },
    changed: () => options.onReport?.(reports.report),
    log,
  });

  /** An event that arrived on a socket since lost stays unanswered. */
  function answer(to: Socket, event: EventEnvelope, status: number, message?: string) {
    if (to !== socket) return;
    const frame: AnswerFrame = { id: event.id, status, ...(message && { message }) };
    to.send(JSON.stringify(frame));
    log({ what: "answer", name: event.event["hub.event"], id: event.id, status });
  }

  function received(from: Socket, data: unknown) {
    if (from !== socket || typeof data !== "string") return;
    const frame = parseFrame(data);
    if (frame?.kind === "denial") {
      // The hub ended the subscription, as when the Roy session ends.
      if (frame.frame["roy.reason"] !== "replaced") return lost(from);
      // Another window took the link. Connecting again would take it back, and the two windows
      // would go on taking it from each other, so this one waits for its page.
      halt({ status: "stopped", reason: "replaced" });
      return reports.replaced();
    }
    if (frame?.kind !== "event") return;
    const event = frame.frame;
    log({ what: "event", name: event.event["hub.event"], id: event.id });
    reports.receive(event, (status, message) => answer(from, event, status, message));
  }

  /** Opens the socket, and resolves once the hub has confirmed the subscription on it. */
  function openSocket(endpoint: string, mine: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const opened = new SocketImpl(endpoint);
      let confirmed = false;
      opened.addEventListener("message", ({ data }) => {
        if (confirmed) return received(opened, data);
        if (mine !== epoch) return opened.close();
        if (typeof data !== "string" || parseFrame(data)?.kind !== "confirmation") return;
        confirmed = true;
        // Set here, since the hub may send an event right behind the confirmation, or end the
        // subscription, which is then a lost connection like any later one.
        socket = opened;
        resuming = true;
        resolve();
      });
      opened.addEventListener("close", () => {
        if (confirmed) lost(opened);
        else reject(new Unreachable("The socket closed before the subscription was confirmed."));
      });
    });
  }

  function dropSocket() {
    const dropped = socket;
    socket = undefined;
    dropped?.close();
  }

  function lost(from: Socket) {
    if (from !== socket) return;
    log({ what: "socket lost" });
    void attempt(false);
  }

  async function establish(interactive: boolean, takeOver: boolean, mine: number) {
    const live = () => {
      if (mine !== epoch) throw new Replaced();
    };
    if (!interactive && !resuming && (await permission()) !== "granted") {
      live();
      throw new Halt({ status: "permission-needed" });
    }
    const response = await request(hub + PATHS.configuration);
    live();
    if (!response.ok) throw new HubError("the configuration request", response.status);
    const configuration: Configuration = await response.json();
    if (!configuration.websocketSupport) throw stopped("hub-error");
    const supported = new Set(configuration.eventsSupported.map((name) => name.toLowerCase()));
    const events = Object.values(EVENTS).filter((name) => supported.has(name.toLowerCase()));

    const next = await openSession(interactive, live);
    if (next.topic !== session?.topic) reports.restarted();
    session = next;
    let endpoint = await subscribe(next, events, takeOver);
    live();
    if (!endpoint) {
      // The subscription in the way may be this page's own, from before a reload or a lost
      // socket, which the hub has not seen end yet. So the client asks once more, a moment on.
      await new Promise((resolve) => setTimeout(resolve, takenMs));
      live();
      endpoint = await subscribe(next, events, takeOver);
      live();
    }
    if (!endpoint) {
      // Whatever this link had open is not its own any more.
      reports.replaced();
      throw new Halt({ status: "linked-elsewhere" });
    }
    await openSocket(endpoint, mine);
    live();
    delay = initialMs;
    setState({
      status: "connected",
      user: next.user,
      app: next.app,
      protocolVersion: next.protocolVersion,
    });
    void reports.resume();
  }

  /** Why the hub did not answer, as far as the browser's permission tells. */
  async function unreachable(): Promise<LinkState> {
    const granted = await permission();
    return granted === "denied"
      ? { status: "permission-denied" }
      : { status: "unreachable", permission: granted };
  }

  async function run(interactive: boolean, takeOver: boolean, mine: number): Promise<LinkState> {
    try {
      await establish(interactive, takeOver, mine);
    } catch (error) {
      if (mine !== epoch) return state;
      if (error instanceof Halt) {
        resuming = false;
        setState(error.state);
      } else if (resuming) {
        log({ what: "retry", name: errorName(error) });
        timer = setTimeout(() => void attempt(false), delay);
        delay = Math.min(delay * 2, maxMs);
      } else if (error instanceof Unreachable) {
        const next = await unreachable();
        if (mine === epoch) setState(next);
      } else {
        log({
          what: "error",
          name: errorName(error),
          status: error instanceof HubError ? error.status : undefined,
        });
        setState({ status: "stopped", reason: "hub-error" });
      }
    }
    return state;
  }

  /** Only an attempt that the page asked for takes the link over. One of the client's own never does. */
  function attempt(interactive: boolean, takeOver = false): Promise<LinkState> {
    const mine = ++epoch;
    clearTimeout(timer);
    dropSocket();
    showProgress();
    attempting = run(interactive, takeOver, mine);
    return attempting;
  }

  function halt(next: LinkState) {
    epoch++;
    clearTimeout(timer);
    dropSocket();
    resuming = false;
    setState(next);
  }

  const link: Link = {
    get state() {
      return state;
    },
    connect({ interactive = true, takeOver = false } = {}) {
      if (state.status === "connected") return Promise.resolve(state);
      const underway = state.status === "connecting" || state.status === "pairing";
      return (underway && attempting) || attempt(interactive, takeOver);
    },
    disconnect: () => halt({ status: "stopped", reason: "disconnected" }),
    get report() {
      return reports.report;
    },
    openReport: (facts) => reports.open(facts),
    closeReport: () => reports.close(),
    onReportText: reports.handlers.text.set,
    onReportStatus: reports.handlers.status.set,

    async forgetPairing() {
      halt({ status: "pairing-needed", reason: "not-paired" });
      unrecognized = undefined;
      await keyStore.delete(hub);
    },
  };

  await attempt(options.interactive ?? true, options.takeOver);
  return link;
}
