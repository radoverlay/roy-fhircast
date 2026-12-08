import { buildCase, type Case, type CaseResources } from "../fhir/build.ts";
import { closeContext, openContext, parseUpdate } from "../fhir/events.ts";
import { encodeReportText } from "../fhir/text.ts";
import type { Resource } from "../fhir/types.ts";

import { EVENTS, type EventName } from "../protocol/constants.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { ContextEntry, CurrentContext, EventEnvelope } from "../protocol/messages.ts";
import { contextEntries, isSuccess, knownEvent } from "../protocol/parse.ts";
import { ACTION_STATUS } from "../protocol/status.ts";
import { errorName, HubError } from "./session.ts";
import type { ReportStatusHandler, ReportTextHandler } from "./types.ts";

/**
 * Thrown by a handler to refuse an update, which the client answers with 409.
 * Its message goes to Roy and is shown to the user there, so it holds no more patient data than
 * the user needs.
 */
export class Refusal extends Error {}

/**
 * Thrown by a handler when the update failed for a reason that Roy's user should read, which
 * the client answers with 500. Its message goes to Roy, as a `Refusal`'s does.
 * Any other error is answered with 500 too, and its message stays in the page.
 */
export class Failure extends Error {}

/** What Roy is told when a handler throws an error that was not made for it. */
const FAILED = "The subscriber failed.";

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };

function deferred(): Deferred {
  let resolve!: Deferred["resolve"];
  let reject!: Deferred["reject"];
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/**
 * A report the page opened.
 * Its resources hold the status and the text as the subscriber has them stored.
 */
type OpenReport = {
  resources: CaseResources;
  /** The id of the latest open event that this link published for it. */
  openId?: string;
  /** The content version, which the hub assigns when it broadcasts the open. */
  versionId?: string;
  /** The id of the open event that the version was first taken from. */
  versionOf?: string;
  /** Another subscriber's event took its place at the hub. */
  replaced?: true;
  /** The id of the status event that was performed for this report, after which it only closes. */
  changedBy?: string;
  opened: Deferred;
};

/** What the reports need from the connection. */
type Connection = {
  connected: () => boolean;
  topic: () => string | undefined;
  /** Publishes an event under a fresh id, which it passes to `sent`, and gives the hub's status. */
  publish: (
    name: EventName,
    context: ContextEntry[],
    sent: (id: string) => void,
  ) => Promise<number>;
  /** Asks the hub for the current context. */
  current: () => Promise<CurrentContext>;
  /**
   * Keeps the id of the open event that the hub holds for this link, in the tab's own storage,
   * so that the page finds its report again after a reload.
   */
  ownOpen: { get: () => string | undefined; set: (id: string | undefined) => void };
  /** Called when the report this link has open at the hub is another one, or none. */
  changed: () => void;
  log: (entry: LogEntry) => void;
};

/** Answers the event that is being received. */
type Answer = (status: number, message?: string) => void;

const REPORT_ID = /^[A-Za-z0-9\-.]{1,64}$/;
// FHIR's date and dateTime: a time needs seconds and a zone.
const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const DATE_TIME =
  /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01])(T([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?(Z|[+-]((0\d|1[0-3]):[0-5]\d|14:00)))?)?)?$/;

// Enough to recognize a broadcast or a retry, which follows its event within seconds.
const REMEMBERED = 50;

function remember<V>(map: Map<string, V>, id: string, value: V) {
  map.set(id, value);
  if (map.size > REMEMBERED) map.delete(map.keys().next().value ?? id);
}

const idOf = ({ resources }: OpenReport) => resources.report.id;

/** Holds one handler. Setting it replaces any earlier one, and gives a function that removes it. */
function slot<H>() {
  let current: H | undefined;
  return {
    get: () => current,
    set: (handler: H) => {
      current = handler;
      return () => {
        if (current === handler) current = undefined;
      };
    },
  };
}

/**
 * The case of an open event that this tab published before a reload, as the hub sends it back.
 * The hub is trusted to return the resources as they were sent.
 */
function caseOf(context: ContextEntry[]): CaseResources | undefined {
  const of = (key: string) => contextEntries(context, key).map(({ resource }) => resource);
  const found = { report: of("report")[0], patient: of("patient")[0], studies: of("study") };
  return isCase(found) ? found : undefined;
}

function isCase(found: { report?: Resource; patient?: Resource }): found is CaseResources {
  return typeof found.report?.id === "string" && found.patient !== undefined;
}

/** Follows the report that the page has open, and keeps the hub in step with it. */
export function createReports(connection: Connection) {
  const { connected, topic, publish, current, ownOpen, changed, log } = connection;
  /** The report the page wants open, and the one this link has open at the hub. */
  let wanted: OpenReport | undefined;
  let atHub: OpenReport | undefined;
  /** The report whose open event is on its way to the hub. */
  let flying: OpenReport | undefined;
  let reconciling = false;
  /** The calls of `close` that wait until the hub holds no report of this link. */
  const closers: (() => void)[] = [];
  /** The opens and closes this link published, by event id, to know its own broadcasts. */
  const published = new Map<string, OpenReport>();
  /**
   * The open event that the tab had published when this link began, which is before a reload.
   * Read once, since another link of the same tab, as in a frame, writes to the same storage.
   */
  let openBefore = ownOpen.get();

  const handlers = {
    text: slot<ReportTextHandler>(),
    status: slot<ReportStatusHandler>(),
  };
  /** Updates are handled one at a time, in the order they arrived. */
  let queue = Promise.resolve();
  /** Whether the handler succeeded, for each update handled lately, by event id. */
  const handled = new Map<string, boolean>();
  /** The id of the report whose status handler is running. */
  let performing: string | undefined;

  function endCloses() {
    for (const resolve of closers.splice(0)) resolve();
  }

  function closedIfIdle() {
    if (!atHub && !wanted && !flying) endCloses();
  }

  function setAtHub(report: OpenReport | undefined) {
    if (atHub === report) return;
    atHub = report;
    ownOpen.set(report?.openId);
    closedIfIdle();
    changed();
  }

  /** The hub has this report open now. */
  function accepted(report: OpenReport) {
    setAtHub(report);
    report.opened.resolve();
  }

  /** Publishes one event that brings the hub closer to what the page wants. */
  async function step() {
    const before = topic();
    const opening = wanted;
    const report = opening ?? atHub;
    if (!report) return;
    const sent = (id: string) => {
      remember(published, id, report);
      if (opening) report.openId = id;
    };
    const { resources } = report;
    flying = opening;
    try {
      const status = opening
        ? await publish(EVENTS.open, openContext(resources), sent)
        : await publish(
            EVENTS.close,
            closeContext(resources, resources.report.status, report.changedBy),
            sent,
          );
      // After a restart of Roy the hub holds nothing, and the next round publishes again.
      if (topic() !== before) return;
      if (!opening) {
        // Any answer ends the claim: a 409 says that the hub has another report open, or none.
        if (atHub === report) setAtHub(undefined);
      } else if (isSuccess(status)) {
        // Unless an open that this link did not publish has followed its broadcast in the meantime.
        if (report.replaced) report.opened.resolve();
        else accepted(report);
      } else {
        if (wanted === report) wanted = atHub;
        report.opened.reject(new HubError("the open event", status));
      }
    } finally {
      flying = undefined;
      closedIfIdle();
    }
  }

  /** Publishes until the hub has open what the page wants open. One run at a time. */
  async function reconcile(): Promise<void> {
    // A close waits for a status change that is being performed. Sent now, it would tell Roy
    // that the case closed without the change, and a change that then succeeds would be lost.
    const held = !wanted && atHub !== undefined && performing === idOf(atHub);
    if (reconciling || !connected() || wanted === atHub || held) return;
    reconciling = true;
    try {
      await step();
    } catch (error) {
      // The next connection reconciles again.
      log({ what: "publish failed", name: errorName(error) });
      return;
    } finally {
      reconciling = false;
    }
    await reconcile();
  }

  /**
   * Takes the version of a report from the hub's current context.
   * False when the hub has another report open, or none: this link then lets go of its own,
   * rather than take the context back from whoever changed it.
   */
  async function refresh(report: OpenReport): Promise<boolean> {
    const context = await current();
    const open = contextEntries(context.context, "report")[0]?.resource;
    if (open?.id === idOf(report)) {
      report.versionId = context["context.versionId"];
      return true;
    }
    if (wanted === report) wanted = undefined;
    if (atHub === report) setAtHub(undefined);
    return false;
  }

  /** Another subscriber's open or close took the report from the hub, so this link lets go. */
  function release() {
    if (!atHub) return;
    atHub.replaced = true;
    atHub.opened.resolve();
    if (wanted === atHub) wanted = undefined;
    setAtHub(undefined);
  }

  /**
   * After a reload: takes the report back that this tab had open, when the hub resends the
   * very open event that this tab published. Nothing else is ever adopted.
   */
  function adopt(event: EventEnvelope): OpenReport | undefined {
    if (atHub || event.id !== openBefore) return undefined;
    const resources = caseOf(event.event.context);
    if (!resources) return undefined;
    const report = { resources, openId: event.id, opened: deferred() };
    if (!wanted) wanted = report;
    // A page that opens its case on load wants the same report, and its open is on its way.
    // Until the hub has that open, an update finds the report here.
    else if (idOf(wanted) === resources.report.id) setAtHub(report);
    else return undefined;
    remember(published, event.id, report);
    // The resent open carries the version of the open, so the current one is asked for.
    queueMicrotask(() => {
      refresh(report).catch((error: unknown) =>
        log({ what: "recovery failed", name: errorName(error) }),
      );
    });
    return report;
  }

  async function update(event: EventEnvelope, answer: Answer): Promise<void> {
    const parsed = parseUpdate(event);
    if (!parsed) return answer(400, "The update could not be read.");
    const { reportId, action, text, versionId, priorVersionId } = parsed;
    // A retry of an update that was acted on is answered again, and the handler does not run.
    if (handled.get(event.id)) {
      answer(200);
      return void reconcile();
    }
    const report = atHub;
    // Received only: the report is not open here, as in a window that has just taken the link.
    if (!report || idOf(report) !== reportId) return answer(202);
    // A draft or a second status change that was on its way must not land on a report whose
    // status change is done, such as a draft over a signed report.
    if (report.changedBy) return answer(409, "The status of the report has already changed.");
    // The page has let the report go, and its close is on the way to the hub.
    if (!wanted || idOf(wanted) !== reportId) return answer(202);
    // A retry repeats its versions too, so they are compared on the first delivery only.
    if (priorVersionId === report.versionId || handled.has(event.id)) report.versionId = versionId;
    else if (!(await refresh(report))) return answer(202);

    const meta = { eventId: event.id, reportId, versionId, priorVersionId };
    let run;
    if (action === "draft") {
      const handler = handlers.text.get();
      if (text === undefined) return answer(400, "The draft has no text.");
      if (!handler) return answer(202);
      run = () => handler(text, meta);
    } else {
      const handler = handlers.status.get();
      if (!handler) return answer(501, "The subscriber does not handle status changes.");
      run = () => handler(action, { ...meta, ...(text !== undefined && { text }) });
    }
    if (action !== "draft") performing = reportId;
    try {
      await run();
    } catch (error) {
      performing = undefined;
      remember(handled, event.id, false);
      // An error from the page's backend may hold patient data, so only the two errors that
      // were made for Roy carry their message across.
      if (error instanceof Refusal) answer(409, error.message);
      else answer(500, error instanceof Failure ? error.message : FAILED);
      // A close that waited for the status change goes out now, and names no event.
      return void reconcile();
    }
    performing = undefined;
    remember(handled, event.id, true);
    // The subscriber has now stored this much, which a later open or close carries.
    // The page may have opened the same report again while the handler ran.
    for (const open of new Set([report, atHub, wanted])) {
      if (!open || idOf(open) !== reportId) continue;
      open.resources.report.status = ACTION_STATUS[action];
      if (text !== undefined) open.resources.report.presentedForm = [encodeReportText(text)];
      if (action !== "draft") open.changedBy = event.id;
    }
    answer(200);
    // A status change that succeeded ends with a close that carries the stored status.
    // A close that the page asked for meanwhile has waited, and names the event too.
    if (action !== "draft" && (!wanted || idOf(wanted) === reportId)) replaceWanted(undefined);
  }

  /** Lets go of a report that the page replaced before the hub had it. */
  function replaceWanted(next: OpenReport | undefined) {
    if (wanted !== atHub) wanted?.opened.resolve();
    wanted = next;
    void reconcile();
  }

  return {
    /** The report this link has open at the hub. */
    get report() {
      return (
        atHub && {
          id: idOf(atHub),
          status: atHub.resources.report.status,
          versionId: atHub.versionId,
        }
      );
    },

    /** After each connection: takes the hub's version of the open report, then catches up. */
    async resume() {
      try {
        if (atHub) await refresh(atHub);
      } catch (error) {
        log({ what: "recovery failed", name: errorName(error) });
      }
      await reconcile();
    },

    /** Roy restarted: the hub holds no report, so an open one is published again. */
    restarted: () => setAtHub(undefined),

    /**
     * Another window took the link, and the hub's report is no longer this link's.
     * Its earlier opens are forgotten, so that taking the link back publishes the page's
     * report again, whatever the hub then resends.
     */
    replaced() {
      published.clear();
      openBefore = undefined;
      setAtHub(undefined);
    },

    // Async, so that facts of the wrong shape reject too, as a page in plain JavaScript may
    // pass them.
    async open(facts: Case): Promise<void> {
      if (!REPORT_ID.test(facts.report.id)) {
        throw new Error("A report id is 1 to 64 letters, digits, hyphens and dots.");
      }
      if (!facts.studies?.length) throw new Error("A report covers at least one study.");
      const { birthDate } = facts.patient;
      if (birthDate !== undefined && !DATE.test(birthDate)) {
        throw new Error("A birth date is YYYY-MM-DD.");
      }
      if (facts.studies.some(({ started }) => started !== undefined && !DATE_TIME.test(started))) {
        throw new Error(
          "A study's start is a date, or a date and time with its zone, as in 2026-01-15T09:30:00+01:00.",
        );
      }
      const report = { resources: buildCase(facts), opened: deferred() };
      // A close that still waits has been overtaken.
      endCloses();
      replaceWanted(report);
      return report.opened.promise;
    },

    handlers,

    close(): Promise<void> {
      replaceWanted(undefined);
      // An open on its way reaches the hub first, and the close for it follows.
      if (!atHub && !flying) return Promise.resolve();
      return new Promise((resolve) => closers.push(resolve));
    },

    /** Handles an event from the hub, and answers it. */
    receive(event: EventEnvelope, answer: Answer) {
      switch (knownEvent(event.event["hub.event"])) {
        case EVENTS.open: {
          const report = published.get(event.id) ?? adopt(event);
          if (!report) {
            // Another subscriber's open replaces the report that was open before. When it
            // opens the same report, both have it, and the next update brings the version.
            const opened = contextEntries(event.event.context, "report")[0]?.resource;
            if (atHub && opened?.id !== idOf(atHub)) release();
            return answer(202);
          }
          // An open that the hub resends after a reconnect still carries the version of the
          // open, which later updates may have replaced, so each open gives its version once.
          if (report.versionOf !== event.id) {
            report.versionId = event.event["context.versionId"];
            report.versionOf = event.id;
          }
          // The broadcast may overtake the hub's answer to the request, and an update may follow.
          if (report === wanted) accepted(report);
          return answer(200);
        }
        case EVENTS.close: {
          if (published.has(event.id)) return answer(200);
          const closed = contextEntries(event.event.context, "report")[0]?.resource;
          if (atHub && closed?.id === idOf(atHub)) release();
          return answer(202);
        }
        case EVENTS.update:
          // One update that fails here must not hold up the ones behind it.
          queue = queue
            .then(() => update(event, answer))
            .catch((error: unknown) => log({ what: "update failed", name: errorName(error) }));
          return;
        // Nobody but this subscriber has cause to send one, so there is nothing to tell the page.
        case EVENTS.syncError:
          return answer(200);
        // Received only: an event that this client does not know.
        default:
          return answer(202);
      }
    },
  };
}
