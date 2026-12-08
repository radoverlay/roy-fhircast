import type { WebSocket } from "ws";
import { buildEvent, type SyncError, syncErrorContext } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import type {
  AnswerFrame,
  ConfirmationFrame,
  DenialFrame,
  EventEnvelope,
} from "../protocol/messages.ts";
import { isSuccess, knownEvent, parseFrame } from "../protocol/parse.ts";
import type { LogEntry } from "../protocol/log.ts";
import { createExpiring } from "./expiring.ts";
import type { HubEvent, SubscriberInfo, WireMessage } from "./types.ts";

/** What a subscribe request asked for. `events` is kept as sent, to echo it. */
type Subscription = {
  info: SubscriberInfo;
  events: string;
  /** The origin that subscribed, which alone may open the socket. */
  origin: string;
  pairingId: string;
};

type Subscriber = Subscription & {
  socket: WebSocket;
  wanted: Set<string>;
  /** Events delivered and not yet answered, by id. One stays here after its time is up. */
  unanswered: Map<string, { name: string; timer?: ReturnType<typeof setTimeout> }>;
};

type Options = {
  answerTimeoutMs: number;
  /** How long a socket address waits for its socket. */
  pendingLifetimeMs: number;
  topicId: () => string;
  log: (entry: LogEntry) => void;
  emit: (event: HubEvent) => void;
  tap: (message: WireMessage) => void;
  /** Roy shares the hub's process and sees each answer directly. */
  onAnswer: (answer: AnswerFrame) => void;
};

/** A reason is a short line for a person, so a longer one is cut. */
const MAX_MESSAGE_LENGTH = 500;

/** Why an update or an event failed: the subscriber's own reason, or else its status. */
export const reasonFor = ({ status, message }: AnswerFrame) =>
  message ?? `The subscriber answered with status ${status}.`;

/** The subscriptions of a topic: their sockets, deliveries and answers. */
export function createSubscribers(options: Options) {
  const { answerTimeoutMs, topicId, log, emit, tap, onAnswer } = options;
  const endpoints = createExpiring<Subscription>(options.pendingLifetimeMs);
  const subscribers = new Set<Subscriber>();
  let dropOnNextEvent = false;

  function write({ socket }: Pick<Subscriber, "socket">, frame: unknown, sent?: () => void) {
    const data = JSON.stringify(frame);
    tap({ kind: "frame", from: "hub", data });
    socket.send(data, sent);
  }

  /** Gives how many subscribers the event was sent to. */
  function send(receivers: Iterable<Subscriber>, envelope: EventEnvelope) {
    const { id } = envelope;
    const name = envelope.event["hub.event"];
    const wanting = [...receivers].filter(({ wanted }) => wanted.has(name.toLowerCase()));
    const drop = dropOnNextEvent && wanting.length > 0;
    if (drop) dropOnNextEvent = false;
    for (const subscriber of wanting) {
      clearTimeout(subscriber.unanswered.get(id)?.timer);
      const timer = setTimeout(() => timeUp(subscriber, id), answerTimeoutMs);
      subscriber.unanswered.set(id, { name, timer });
      log({ what: "sent", name, id });
      write(subscriber, envelope, () => {
        // Cut only once the hub has read what the subscriber had sent. A socket that is destroyed
        // with unread data is reset, and a reset can take the event with it.
        if (drop) setImmediate(() => subscriber.socket.terminate());
      });
    }
    return wanting.length;
  }

  /** The time for an answer to this delivery is up, which is reported once. */
  function timeUp(subscriber: Subscriber, id: string) {
    const delivery = subscriber.unanswered.get(id);
    if (!delivery?.timer) return;
    clearTimeout(delivery.timer);
    delivery.timer = undefined;
    const { name } = delivery;
    log({ what: "unanswered", name, id });
    emit({ type: "unanswered", eventId: id, eventName: name, subscriber: subscriber.info });
    fail(subscriber, { diagnostics: "The subscriber did not answer in time." }, id, name);
  }

  function syncError(failed: Subscriber, error: SyncError) {
    const context = syncErrorContext({ ...error, subscriber: failed.info.name });
    const others = [...subscribers].filter((subscriber) => subscriber !== failed);
    send(others, buildEvent(topicId(), EVENTS.syncError, context));
  }

  // The hub tells the other subscribers about a failed open or close, and not about an update.
  function fail(subscriber: Subscriber, error: SyncError, eventId: string, eventName: string) {
    const known = knownEvent(eventName);
    if (known === EVENTS.open || known === EVENTS.close) {
      syncError(subscriber, { ...error, eventId, eventName });
    }
  }

  function answered(subscriber: Subscriber, { id, status, message: sent }: AnswerFrame) {
    const message = sent?.slice(0, MAX_MESSAGE_LENGTH);
    const delivery = subscriber.unanswered.get(id);
    if (!delivery) return;
    clearTimeout(delivery.timer);
    subscriber.unanswered.delete(id);
    const { name } = delivery;
    log({ what: "answer", name, id, status });
    emit({
      type: "answer",
      eventId: id,
      eventName: name,
      status,
      ...(message !== undefined && { message }),
      subscriber: subscriber.info,
    });
    onAnswer({ id, status, ...(message !== undefined && { message }) });
    if (!isSuccess(status)) {
      fail(subscriber, { diagnostics: reasonFor({ id, status, message }) }, id, name);
    }
  }

  /** False when the subscriber was already gone. */
  function detach(subscriber: Subscriber) {
    if (!subscribers.delete(subscriber)) return false;
    for (const { timer } of subscriber.unanswered.values()) clearTimeout(timer);
    log({ what: "disconnect" });
    emit({ type: "disconnect", subscriber: subscriber.info });
    return true;
  }

  return {
    /** Keeps a subscription until its socket opens, and gives the endpoint's unguessable id. */
    reserve(subscription: Subscription) {
      const id = crypto.randomUUID();
      endpoints.set(id, subscription);
      return id;
    },

    /** The subscription of an endpoint, which accepts one socket. */
    claim(id: string, origin: string) {
      const subscription = endpoints.take(id);
      return subscription?.origin === origin ? subscription : undefined;
    },

    /** Confirms the subscription on its socket, then resends the current open event. */
    attach(socket: WebSocket, subscription: Subscription, open?: EventEnvelope) {
      const wanted = subscription.events.split(",").map((name) => name.trim().toLowerCase());
      const subscriber: Subscriber = {
        ...subscription,
        socket,
        wanted: new Set(wanted),
        unanswered: new Map(),
      };
      subscribers.add(subscriber);
      const confirmation: ConfirmationFrame = {
        "hub.mode": "subscribe",
        "hub.topic": topicId(),
        "hub.events": subscription.events,
        "hub.lease_seconds": 86_400,
      };
      write(subscriber, confirmation);
      log({ what: "connect" });
      emit({ type: "connect", subscriber: subscriber.info });
      if (open) send([subscriber], open);

      socket.on("message", (data: Buffer) => {
        tap({ kind: "frame", from: "subscriber", data: data.toString() });
        const frame = parseFrame(data.toString());
        if (frame?.kind === "answer") answered(subscriber, frame.frame);
      });
      socket.on("error", () => {});
      socket.on("close", () => {
        if (detach(subscriber)) syncError(subscriber, { diagnostics: "The socket was lost." });
      });
    },

    broadcast: (envelope: EventEnvelope) => send(subscribers, envelope),

    list: () => [...subscribers].map(({ info }) => info),

    /**
     * Ends the subscriptions under one pairing, or all of them, with a denial frame, as when
     * the Roy session ends.
     */
    end(reason: string, pairingId?: string) {
      const ending = (subscription: Subscription) =>
        pairingId === undefined || subscription.pairingId === pairingId;
      endpoints.clear(ending);
      for (const subscriber of [...subscribers].filter(ending)) {
        const denial: DenialFrame = {
          "hub.mode": "denied",
          "hub.topic": topicId(),
          "hub.events": subscriber.events,
          "hub.reason": reason,
        };
        detach(subscriber);
        write(subscriber, denial);
        subscriber.socket.close();
      }
    },

    /** Sends every subscriber a frame of the caller's making, such as one of no known kind. */
    sendFrame(frame: unknown) {
      for (const subscriber of subscribers) write(subscriber, frame);
    },

    /** The time for an answer ends now for every delivery that waits for one. */
    expire() {
      for (const subscriber of subscribers) {
        for (const id of subscriber.unanswered.keys()) timeUp(subscriber, id);
      }
    },

    /** Cuts every socket without a word, as a lost connection would. */
    drop() {
      for (const { socket } of subscribers) socket.terminate();
    },

    /** Cuts the sockets that receive the next event, right after it is sent. */
    dropOnNextEvent() {
      dropOnNextEvent = true;
    },
  };
}
