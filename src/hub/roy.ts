import { buildEvent, parseSyncError, statusEventOf, updateContext } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import type { AnswerFrame, EventEnvelope } from "../protocol/messages.ts";
import { contextEntries, isSuccess, knownEvent } from "../protocol/parse.ts";
import type { Action, StatusAction } from "../protocol/status.ts";
import { reasonFor } from "./subscribers.ts";
import type { Topic } from "./topic.ts";
import type { HubEvent, Outcome, ReportState } from "./types.ts";

/** An update that Roy published, kept while its outcome can still change. */
type Update<A extends Action = Action> = {
  event: EventEnvelope;
  reportId: string;
  action: A;
  result: "pending" | Outcome["result"];
  reason?: string;
  /** Roy published a draft after this status change, which the same event again would undo. */
  followed?: true;
  /**
   * No answer came in time, so a subscriber may have performed the change, or may yet.
   * Until an error answer or a `syncerror` says otherwise, Roy can only retry it.
   */
  unresolved?: boolean;
  /** How many subscribers were sent the event, and how many of them have yet to answer. */
  sent: number;
  awaited: number;
  resolve?: (outcome: Outcome) => void;
  timer?: ReturnType<typeof setTimeout>;
};

const isStatusChange = (update: Update): update is Update<StatusAction> =>
  update.action !== "draft";

type Options = {
  topic: Topic;
  /** Sends the event to the subscriber, and gives whether there was one to send it to. */
  broadcast: (envelope: EventEnvelope) => boolean;
  answerTimeoutMs: number;
  emit: (event: HubEvent) => void;
};

/** The report editor's side: it publishes updates and learns how each one ended. */
export function createRoy({ topic, broadcast, answerTimeoutMs, emit }: Options) {
  // Holds each draft that is pending, and every status change of the open report. An earlier
  // status change stays, since a late 200 or a close that names it still confirms it.
  const updates = new Map<string, Update>();
  let statusChange: Update<StatusAction> | undefined;

  function report(): ReportState | undefined {
    const open = topic.report;
    if (!open) return undefined;
    const change = statusChange?.reportId === open.id ? statusChange : undefined;
    return {
      id: open.id,
      versionId: open.versionId,
      status: open.status,
      ...(open.text !== undefined && { text: open.text }),
      ...(change && {
        statusChange: {
          eventId: change.event.id,
          action: change.action,
          result: change.result,
          ...(change.reason && { reason: change.reason }),
          ...(change.unresolved && { unresolved: true as const }),
        },
      }),
    };
  }

  const emitReport = () => emit({ type: "report", report: report() });

  function settle(update: Update, outcome: Outcome) {
    if (update.result === "confirmed") return;
    clearTimeout(update.timer);
    update.result = outcome.result;
    update.reason = outcome.result === "failed" ? outcome.reason : undefined;
    if (outcome.result !== "failed") update.unresolved = outcome.result === "unconfirmed";
    update.resolve?.(outcome);
    emit({ type: "outcome", outcome });
    if (!isStatusChange(update)) {
      updates.delete(update.event.id);
      return;
    }
    // The change that was performed is the one that counts, also when Roy published another
    // one after it had failed.
    if (outcome.result === "confirmed" && update.reportId === topic.report?.id) {
      statusChange = update;
    }
    if (update === statusChange && topic.report) emitReport();
  }

  /** Lets go of every status change, and gives them for a last word on how each ended. */
  function forget() {
    statusChange = undefined;
    const changes = [...updates.values()].filter(isStatusChange);
    for (const { event } of changes) updates.delete(event.id);
    return changes;
  }

  function prepare<A extends Action>(action: A, text?: string): Update<A> {
    const open = topic.report;
    if (!open) throw new Error("No report is open.");
    // One status change at a time: a second one would be performed as well, and a draft
    // behind it could land on a report that is already signed.
    const change = statusChange?.reportId === open.id ? statusChange : undefined;
    if (change?.result === "pending") throw new Error("A status change is pending.");
    // Nothing follows a change that was performed, also when the close has yet to arrive: a
    // page that reloads in between has forgotten the change, and would store a draft over it.
    if (change?.result === "confirmed") {
      throw new Error("The status of the report has changed, so Roy publishes nothing more.");
    }
    // It may have been performed, or may yet be, and nothing must land on top of it.
    if (change?.unresolved) {
      throw new Error("The status change is not confirmed, so Roy can only retry it.");
    }
    const context = updateContext({ reportId: open.id, patientId: open.patientId, action, text });
    const versions = { versionId: open.versionId };
    const { broadcast: event } = topic.accept(
      buildEvent(topic.id, EVENTS.update, context, versions),
    );
    if (!event) throw new Error("The topic refused the update.");
    if (change) change.followed = true;
    return { event, reportId: open.id, action, result: "pending", sent: 0, awaited: 0 };
  }

  /** Every subscriber that was sent the event has answered, and none acted on it or failed. */
  function onlyReceived(update: Update) {
    if (update.result !== "pending") return;
    const eventId = update.event.id;
    // A 202 says that a draft arrived. It never says that a status change was performed.
    if (update.action === "draft" && update.sent > 0) {
      settle(update, { eventId, result: "confirmed", by: "answer", status: 202 });
    } else {
      settle(update, { eventId, result: "failed", reason: "No subscriber has the report open." });
    }
  }

  function publish(update: Update): Promise<Outcome> {
    const eventId = update.event.id;
    updates.set(eventId, update);
    update.result = "pending";
    update.reason = undefined;
    update.timer = setTimeout(
      () => settle(update, { eventId, result: "unconfirmed" }),
      answerTimeoutMs,
    );
    const outcome = new Promise<Outcome>((resolve) => {
      update.resolve = resolve;
    });
    update.sent = Number(broadcast(update.event));
    update.awaited = update.sent;
    emitReport();
    if (update.sent === 0) onlyReceived(update);
    return outcome;
  }

  return {
    report,

    /** Publishes a draft. A 200 or a 202 confirms it. */
    sendText: async (text: string): Promise<Outcome> => publish(prepare("draft", text)),

    /** Publishes a status change, with the given text or else the current one. */
    setStatus: async (action: StatusAction, text = topic.report?.text): Promise<Outcome> => {
      const update = prepare(action, action === "discard" ? undefined : text);
      statusChange = update;
      return publish(update);
    },

    /** Publishes the failed or unconfirmed status change again, as the same event. */
    retry: async (): Promise<Outcome> => {
      if (
        !statusChange ||
        statusChange.reportId !== topic.report?.id ||
        statusChange.result === "pending" ||
        statusChange.result === "confirmed"
      ) {
        throw new Error("There is no status change to retry.");
      }
      // The same event again would bring back the text and the status of before. An open of
      // the same report is no update, and leaves the retry allowed.
      if (statusChange.followed) {
        throw new Error("A newer update followed the status change, so it cannot be retried.");
      }
      return publish(statusChange);
    },

    answered(answer: AnswerFrame) {
      const { id, status } = answer;
      const update = updates.get(id);
      if (!update) return;
      update.awaited--;
      if (!isSuccess(status)) {
        // A subscriber without the report answers 202, so an error comes from one that has it,
        // and says for certain that the update was not performed.
        update.unresolved = false;
        settle(update, { eventId: id, result: "failed", reason: reasonFor(answer), status });
      } else if (status !== 202) {
        settle(update, { eventId: id, result: "confirmed", by: "answer", status });
      } else if (update.awaited <= 0) {
        onlyReceived(update);
      }
    },

    /** Roy follows each event the hub accepted from a subscriber. */
    received(envelope: EventEnvelope) {
      const name = knownEvent(envelope.event["hub.event"]);
      if (name === EVENTS.syncError) {
        const error = parseSyncError(envelope);
        const update = error?.eventId ? updates.get(error.eventId) : statusChange;
        // Only a status change fails this way. A draft has the answers of its subscribers.
        if (!error || !update || update.action === "draft") return;
        const reason = error.diagnostics ?? "The subscriber reported an error.";
        if (error.eventId) update.unresolved = false;
        settle(update, { eventId: update.event.id, result: "failed", reason });
        return;
      }
      const closed: Record<string, unknown> | undefined =
        name === EVENTS.close
          ? contextEntries(envelope.event.context, "report")[0]?.resource
          : undefined;
      if (statusChange && statusChange.reportId !== topic.report?.id) {
        // The report closed, or an open replaced it by another.
        const named = closed?.id === statusChange.reportId ? statusEventOf(closed) : undefined;
        for (const change of forget()) {
          const eventId = change.event.id;
          // Only a close that names the status event proves the change. The stored status
          // alone does not, since the report may have had that status before.
          if (eventId === named) settle(change, { eventId, result: "confirmed", by: "close" });
          else if (change.result === "pending") {
            settle(change, { eventId, result: "unconfirmed", closed: true });
          }
        }
      }
      emitReport();
    },

    /** The time for an answer ends now for every pending update. */
    expire() {
      for (const update of updates.values()) {
        if (update.result !== "pending") continue;
        settle(update, { eventId: update.event.id, result: "unconfirmed" });
      }
    },

    /** Forgets the status change, and settles what is pending as not confirmed. */
    reset() {
      for (const update of [...forget(), ...updates.values()]) {
        if (update.result !== "pending") continue;
        settle(update, { eventId: update.event.id, result: "unconfirmed" });
      }
    },
  };
}
