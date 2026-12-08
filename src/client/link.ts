import { EVENTS, HUB_ORIGIN, PATHS } from "../protocol/constants.ts";
import type { Configuration, SubscribeRequest, SubscribeResponse } from "../protocol/messages.ts";
import { parseFrame } from "../protocol/parse.ts";
import { indexedDbKeyStore, type StoredPairing } from "./keys.ts";
import { loopbackFetch, loopbackPermission, Unreachable } from "./loopback.ts";
import { HubError, pair, type Session, startSession } from "./session.ts";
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
  const request = loopbackFetch(options.fetch ?? ((url, init) => fetch(url, init)));
  const target = { request, hub };
  const SocketImpl: new (url: string) => Socket = options.WebSocket ?? WebSocket;
  const { initialMs = 500, maxMs = 30_000 } = options.reconnect ?? {};

  let state: LinkState = { status: "stopped", reason: "disconnected" };
  let socket: Socket | undefined;
  /** Counts the attempts to connect, so that one can tell when it has been replaced. */
  let epoch = 0;
  let attempting: Promise<LinkState> | undefined;
  /** Set once connected. From then on a failed attempt is tried again. */
  let resuming = false;
  let delay = initialMs;
  let timer: ReturnType<typeof setTimeout> | undefined;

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

  async function newPairing(interactive: boolean, live: () => void): Promise<StoredPairing> {
    if (!interactive) throw new Halt({ status: "pairing-needed" });
    setState({ status: "pairing" });
    const pairing = await pair(target, app);
    if (typeof pairing !== "string") await keyStore.set(hub, pairing);
    live();
    if (typeof pairing === "string") throw stopped(pairing);
    showProgress();
    return pairing;
  }

  async function openSession(interactive: boolean, live: () => void): Promise<Session> {
    const stored = await keyStore.get(hub);
    live();
    let result = await startSession(
      target,
      stored ?? (await newPairing(interactive, live)),
      user,
      origin,
    );
    live();
    if (result === "unknown-pairing" && stored) {
      // The hub forgot the pairing, so the client pairs again.
      await keyStore.delete(hub);
      result = await startSession(target, await newPairing(interactive, live), user, origin);
      live();
    }
    if (typeof result !== "string") return result;
    throw stopped(result === "unknown-pairing" ? "hub-error" : result);
  }

  async function subscribe({ url, topic, token }: Session, events: string[]): Promise<string> {
    const form: SubscribeRequest = {
      "hub.channel.type": "websocket",
      "hub.mode": "subscribe",
      "hub.topic": topic,
      "hub.events": events.join(","),
    };
    const response = await request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });
    if (!response.ok) throw new HubError("the subscription", response.status);
    const body: SubscribeResponse = await response.json();
    return body["hub.channel.endpoint"];
  }

  function received(from: Socket, data: unknown) {
    if (from !== socket || typeof data !== "string") return;
    const frame = parseFrame(data);
    // The hub ended the subscription, as when the Roy session ends.
    if (frame?.kind === "denial") lost(from);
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
        // Set here, since the hub may send an event right behind the confirmation.
        socket = opened;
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

  async function establish(interactive: boolean, mine: number) {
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
    const endpoint = await subscribe(next, events);
    live();
    await openSocket(endpoint, mine);
    resuming = true;
    delay = initialMs;
    setState({
      status: "connected",
      user: next.user,
      app: next.app,
      protocolVersion: next.protocolVersion,
    });
  }

  /** Why the hub did not answer, as far as the browser's permission tells. */
  async function unreachable(): Promise<LinkState> {
    const granted = await permission();
    return granted === "denied"
      ? { status: "permission-denied" }
      : { status: "unreachable", permission: granted };
  }

  async function run(interactive: boolean, mine: number): Promise<LinkState> {
    try {
      await establish(interactive, mine);
    } catch (error) {
      if (mine !== epoch) return state;
      if (error instanceof Halt) {
        resuming = false;
        setState(error.state);
      } else if (resuming) {
        log({ what: "retry", name: error instanceof Error ? error.name : undefined });
        timer = setTimeout(() => void attempt(false), delay);
        delay = Math.min(delay * 2, maxMs);
      } else if (error instanceof Unreachable) {
        const next = await unreachable();
        if (mine === epoch) setState(next);
      } else {
        log({
          what: "error",
          name: error instanceof Error ? error.name : undefined,
          status: error instanceof HubError ? error.status : undefined,
        });
        setState({ status: "stopped", reason: "hub-error" });
      }
    }
    return state;
  }

  function attempt(interactive: boolean): Promise<LinkState> {
    const mine = ++epoch;
    clearTimeout(timer);
    dropSocket();
    showProgress();
    attempting = run(interactive, mine);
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
    connect({ interactive = true } = {}) {
      if (state.status === "connected") return Promise.resolve(state);
      const underway = state.status === "connecting" || state.status === "pairing";
      return (underway && attempting) || attempt(interactive);
    },
    disconnect: () => halt({ status: "stopped", reason: "disconnected" }),
    async forgetPairing() {
      halt({ status: "pairing-needed" });
      await keyStore.delete(hub);
    },
  };

  await attempt(options.interactive ?? true);
  return link;
}
