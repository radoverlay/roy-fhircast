import type { WebSocket } from "ws";
import type {
  AnswerFrame,
  ConfirmationFrame,
  DenialFrame,
  EventEnvelope,
} from "../protocol/messages.ts";
import { parseFrame } from "../protocol/parse.ts";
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
  /** The `roy.window` of the request, which lets a later request of that window replace this one. */
  window?: string;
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

const REPLACED = "Another subscription replaced this one.";

/** Why an update or an event failed: the subscriber's own reason, or else its status. */
export const reasonFor = ({ status, message }: AnswerFrame) =>
  message ?? `The subscriber answered with status ${status}.`;

/** The one subscription of a topic: its socket, deliveries and answers. */
export function createSubscription(options: Options) {
  const { answerTimeoutMs, topicId, log, emit, tap, onAnswer } = options;
  // Holds the subscription from the answer to its request until its socket opens. A newer one
  // takes its place, so the address of the one before stops working.
  const reserved = createExpiring<Subscription>(options.pendingLifetimeMs, 1);
  let endpoint = "";
  let subscriber: Subscriber | undefined;
  let dropOnNextEvent = false;

  function write({ socket }: Subscriber, frame: unknown, sent?: () => void) {
    const data = JSON.stringify(frame);
    tap({ kind: "frame", from: "hub", data });
    socket.send(data, sent);
  }

  /** Gives whether the event was sent, which it is to a subscriber that asked for its name. */
  function send(envelope: EventEnvelope) {
    const receiver = subscriber;
    const { id } = envelope;
    const name = envelope.event["hub.event"];
    if (!receiver?.wanted.has(name.toLowerCase())) return false;
    const drop = dropOnNextEvent;
    dropOnNextEvent = false;
    clearTimeout(receiver.unanswered.get(id)?.timer);
    const timer = setTimeout(() => timeUp(receiver, id), answerTimeoutMs);
    receiver.unanswered.set(id, { name, timer });
    log({ what: "sent", name, id });
    write(receiver, envelope, () => {
      // Cut only once the hub has read what the subscriber had sent. A socket that is destroyed
      // with unread data is reset, and a reset can take the event with it.
      if (drop) setImmediate(() => receiver.socket.terminate());
    });
    return true;
  }

  /** The time for an answer to this delivery is up, which is reported once. */
  function timeUp({ unanswered, info }: Subscriber, id: string) {
    const delivery = unanswered.get(id);
    if (!delivery?.timer) return;
    clearTimeout(delivery.timer);
    delivery.timer = undefined;
    const { name } = delivery;
    log({ what: "unanswered", name, id });
    emit({ type: "unanswered", eventId: id, eventName: name, subscriber: info });
  }

  function answered({ unanswered, info }: Subscriber, { id, status, message: sent }: AnswerFrame) {
    const message = sent?.slice(0, MAX_MESSAGE_LENGTH);
    const delivery = unanswered.get(id);
    if (!delivery) return;
    clearTimeout(delivery.timer);
    unanswered.delete(id);
    const { name } = delivery;
    log({ what: "answer", name, id, status });
    emit({
      type: "answer",
      eventId: id,
      eventName: name,
      status,
      ...(message !== undefined && { message }),
      subscriber: info,
    });
    onAnswer({ id, status, ...(message !== undefined && { message }) });
  }

  function detach(gone: Subscriber) {
    if (subscriber !== gone) return;
    subscriber = undefined;
    for (const { timer } of gone.unanswered.values()) clearTimeout(timer);
    log({ what: "disconnect" });
    emit({ type: "disconnect", subscriber: gone.info });
  }

  /** Ends the subscription with a denial frame, and frees the topic for another. */
  function deny(denied: Subscriber, reason: string, code?: "replaced") {
    const denial: DenialFrame = {
      "hub.mode": "denied",
      "hub.topic": topicId(),
      "hub.events": denied.events,
      "hub.reason": reason,
      ...(code && { "roy.reason": code }),
    };
    detach(denied);
    write(denied, denial);
    denied.socket.close();
  }

  return {
    /**
     * Takes the topic for a subscription, and gives the unguessable id of its endpoint.
     * Undefined while another subscription holds the topic, unless this one takes it over or
     * comes from the window that holds it.
     */
    reserve(subscription: Subscription, takeOver: boolean) {
      const holder = subscriber ?? reserved.get(endpoint);
      const own = holder?.window !== undefined && holder.window === subscription.window;
      if (holder && !takeOver && !own) return undefined;
      if (subscriber) deny(subscriber, REPLACED, "replaced");
      endpoint = crypto.randomUUID();
      reserved.set(endpoint, subscription);
      return endpoint;
    },

    /** The subscription of an endpoint, which accepts one socket. */
    claim(id: string, origin: string) {
      const subscription = reserved.take(id);
      return subscription?.origin === origin ? subscription : undefined;
    },

    /** Confirms the subscription on its socket, then resends the current open event. */
    attach(socket: WebSocket, subscription: Subscription, open?: EventEnvelope) {
      const wanted = subscription.events.split(",").map((name) => name.trim().toLowerCase());
      const attached: Subscriber = {
        ...subscription,
        socket,
        wanted: new Set(wanted),
        unanswered: new Map(),
      };
      // A request that got its address in the moment between another's claim and its socket.
      if (subscriber) deny(subscriber, REPLACED, "replaced");
      subscriber = attached;
      const confirmation: ConfirmationFrame = {
        "hub.mode": "subscribe",
        "hub.topic": topicId(),
        "hub.events": subscription.events,
        "hub.lease_seconds": 86_400,
      };
      write(attached, confirmation);
      log({ what: "connect" });
      emit({ type: "connect", subscriber: attached.info });
      if (open) send(open);

      socket.on("message", (data: Buffer) => {
        tap({ kind: "frame", from: "subscriber", data: data.toString() });
        const frame = parseFrame(data.toString());
        if (frame?.kind === "answer") answered(attached, frame.frame);
      });
      socket.on("error", () => {});
      socket.on("close", () => detach(attached));
    },

    broadcast: send,

    /** The subscriber whose socket is open. */
    current: () => subscriber?.info,

    /**
     * Ends the subscription with a denial frame, as when the Roy session ends. With a pairing,
     * only a subscription that was made under it ends.
     */
    end(reason: string, pairingId?: string) {
      const ending = (subscription: Subscription) =>
        pairingId === undefined || subscription.pairingId === pairingId;
      reserved.clear(ending);
      if (subscriber && ending(subscriber)) deny(subscriber, reason);
    },

    /** Sends the subscriber a frame of the caller's making, such as one of no known kind. */
    sendFrame(frame: unknown) {
      if (subscriber) write(subscriber, frame);
    },

    /** The time for an answer ends now for every delivery that waits for one. */
    expire() {
      if (!subscriber) return;
      for (const id of subscriber.unanswered.keys()) timeUp(subscriber, id);
    },

    /** Cuts the socket without a word, as a lost connection would. */
    drop() {
      subscriber?.socket.terminate();
    },

    /** Cuts the socket that receives the next event, right after it is sent. */
    dropOnNextEvent() {
      dropOnNextEvent = true;
    },
  };
}
