import type { Case } from "../fhir/build.ts";
import type { SyncError } from "../fhir/events.ts";
import type { ReportStatus } from "../fhir/types.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { App, User } from "../protocol/messages.ts";
import type { StatusAction } from "../protocol/status.ts";
import type { KeyStore } from "./keys.ts";
import type { Fetch, LoopbackPermission } from "./loopback.ts";

/** Why the link stopped. It stays stopped until `link.connect()` is called. */
export type StopReason =
  /** `link.disconnect()` was called. */
  | "disconnected"
  /** Another window took the link over. Only `link.connect({ takeOver: true })` takes it back. */
  | "replaced"
  /** Something other than Roy is listening at the hub address. */
  | "wrong-hub-proof"
  /** The user declined the pairing at Roy's prompt. */
  | "pairing-denied"
  /** Nobody answered Roy's pairing prompt in time. */
  | "pairing-timed-out"
  /** Roy and this client share no protocol version, so one of them needs an update. */
  | "no-shared-version"
  /** The hub gave an answer that this client has no rule for. */
  | "hub-error";

/**
 * Where the link stands.
 * Only `connecting`, `pairing` and `reconnecting` change on their own.
 * Every other state but `connected` waits for `link.connect()`, best called from a click.
 * After `linked-elsewhere`, and after `stopped` with `replaced`, only
 * `link.connect({ takeOver: true })` takes the link from the window that holds it.
 */
export type LinkState =
  | { status: "connecting" }
  /** Roy shows a prompt that names this website, and waits for the user to approve it. */
  | { status: "pairing" }
  /**
   * Roy accepts no pairing of this browser, and making one needs a click.
   * With `not-paired` the browser holds none.
   * With `not-recognized` it holds one that the hub answered it does not know: Roy no longer
   * recognizes this browser, or something other than Roy answered.
   * The stored pairing is kept, and only `link.connect()` from a click pairs again.
   */
  | { status: "pairing-needed"; reason: "not-paired" | "not-recognized" }
  /** The browser may ask for permission to reach Roy, which needs a click. */
  | { status: "permission-needed" }
  /** The browser, or a policy, blocks this page from reaching Roy. */
  | { status: "permission-denied" }
  /**
   * The hub did not answer.
   * With the permission `granted`, Roy is not running.
   * With `prompt` the browser may also have blocked the call, and cannot say which.
   */
  | { status: "unreachable"; permission: "granted" | "prompt" }
  /** `user` is who is signed in to Roy, and `app` is Roy. */
  | { status: "connected"; user: User; app: App; protocolVersion: number }
  /** The connection was lost, and the client tries again, waiting longer each time. */
  | { status: "reconnecting" }
  /**
   * Roy is linked in another window, which may belong to another website.
   * `link.connect()` asks again, and succeeds once that window is gone.
   */
  | { status: "linked-elsewhere" }
  | { status: "stopped"; reason: StopReason };

export type UpdateMeta = {
  /**
   * The id of the event. A retry from Roy repeats it, so the subscriber's backend must treat a
   * second request under the same id as a duplicate.
   */
  eventId: string;
  reportId: string;
  versionId: string;
  priorVersionId: string;
};

/** `text` is the full report text, left out only on a discard. */
export type StatusMeta = UpdateMeta & { text?: string };

/**
 * Stores a draft of the report text.
 * The client answers Roy 200 when the handler resolves, and an error status when it throws.
 */
export type ReportTextHandler = (text: string, meta: UpdateMeta) => void | Promise<void>;

/**
 * Performs a sign, preliminary sign, addendum or discard under the subscriber's own session.
 * Resolve only once the report is stored and queued for delivery: the client then answers Roy
 * 200 and closes the report.
 * Throw to tell Roy that the action failed, with a message that a person can read and that
 * holds no patient data.
 */
export type ReportStatusHandler = (action: StatusAction, meta: StatusMeta) => void | Promise<void>;

/** The part of the standard `WebSocket` that the client uses. */
export type Socket = {
  send(data: string): void;
  close(): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
};

export type ConnectOptions = {
  /** The subscriber application. Roy names it in the pairing prompt. */
  app: App;
  /** Who is signed in to the subscriber. Roy shows it beside its own user. */
  user: User;
  /** Called with each new state, starting with `connecting`. */
  onState?: (state: LinkState) => void;
  /**
   * Whether the call comes from a click, which is the default.
   * Pass false to connect on page load: the client then stops at `permission-needed` or
   * `pairing-needed` rather than cause a prompt that the user did not ask for.
   */
  interactive?: boolean;
  /**
   * Whether this first attempt takes the link from another window that holds it.
   * Without it the link then stops at `linked-elsewhere`, which is the default.
   * It says nothing about prompts, which `interactive` governs.
   */
  takeOver?: boolean;
  /**
   * Called when `link.report` becomes another report, or none.
   * Besides the page's own open and close, this happens when a status change ends with a close,
   * when another window takes the link, and when a reload finds the report that this tab had
   * open before.
   */
  onReport?: (report: Link["report"]) => void;
  /** Receives event names, ids and statuses, never message contents. */
  log?: (entry: LogEntry) => void;

  // The rest is for tests and unusual setups.

  /** The hub's address. Defaults to `http://127.0.0.1:44769`. */
  hub?: string;
  /** The page's origin, as the browser sends it in the `Origin` header. */
  origin?: string;
  /** Defaults to IndexedDB. */
  keyStore?: KeyStore;
  /**
   * Remembers across a reload which window this is to the hub, and which open event it
   * published. It holds a random identifier and an event id, and nothing else.
   * Defaults to `sessionStorage`, which each tab has for itself.
   */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  fetch?: Fetch;
  WebSocket?: new (url: string) => Socket;
  /** Reads the browser's permission to reach loopback. */
  permission?: () => Promise<LoopbackPermission>;
  /** The wait before the second attempt to reconnect, and the longest wait. */
  reconnect?: { initialMs?: number; maxMs?: number };
};

export type Link = {
  readonly state: LinkState;
  /**
   * Connects again after the link stopped or could not connect, and resolves like `connect`.
   * While the link is connected, connecting or pairing, it changes nothing.
   * While the link is reconnecting, it tries again at once.
   * With `takeOver`, the attempt takes the link from another window that holds it, and that
   * window stops with the reason `replaced`.
   */
  connect(options?: { interactive?: boolean; takeOver?: boolean }): Promise<LinkState>;
  /** Closes the connection and stops reconnecting. Roy keeps the report it has open. */
  disconnect(): void;
  /** Disconnects and deletes the stored pairing, so that the next `connect()` pairs again. */
  forgetPairing(): Promise<void>;

  /**
   * The report this link has open at the hub, with the status the subscriber has stored and the
   * content version that the hub last gave.
   */
  readonly report: { id: string; status: ReportStatus; versionId?: string } | undefined;
  /**
   * Tells Roy which case is on screen, and replaces any report that was open before.
   * While the link is not connected the case is remembered, and published once it is.
   * Resolves when the hub has accepted the open, or when a later `openReport` or `closeReport`
   * replaced this call first. So while the link is not connected, the promise stays pending.
   * Rejects when the facts are not valid or the hub refuses the open.
   */
  openReport(facts: Case): Promise<void>;
  /**
   * Tells Roy that the case left the screen.
   * Resolves when the hub no longer holds a report of this link: at once if it holds none and no
   * open is on its way, and otherwise once the close is answered or a later `openReport` has
   * replaced it. While the link is not connected, that too waits for the connection.
   */
  closeReport(): Promise<void>;

  /**
   * Sets the handler for drafts, replacing any earlier one, and gives a function that removes it.
   * Updates are handled one at a time, in the order Roy sent them.
   * Without a handler the client answers a draft 202, received only.
   */
  onReportText(handler: ReportTextHandler): () => void;
  /**
   * Sets the handler for status changes, replacing any earlier one, and gives a function that
   * removes it.
   * Without a handler the client answers a status change with an error.
   */
  onReportStatus(handler: ReportStatusHandler): () => void;
  /**
   * Sets the handler for a `syncerror`, which says that another participant on the topic
   * refused or failed, or lost its connection, and gives a function that removes it.
   * It carries a short reason for a person, and names the event and the subscriber if known.
   */
  onSyncError(handler: (error: SyncError) => void): () => void;
};
