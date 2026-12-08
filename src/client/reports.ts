import { buildCase, type Case } from "../fhir/build.ts";
import { closeContext, openContext } from "../fhir/events.ts";
import type { ReportStatus } from "../fhir/types.ts";
import { EVENTS, type EventName } from "../protocol/constants.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { ContextEntry, EventEnvelope } from "../protocol/messages.ts";
import { isSuccess, knownEvent } from "../protocol/parse.ts";
import { HubError } from "./session.ts";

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

/** A report the page opened. Its facts hold the status as the subscriber has it stored. */
type OpenReport = {
  facts: Case;
  /** The content version, which the hub assigns when it broadcasts the open. */
  versionId?: string;
  opened: Deferred;
  closed: Deferred;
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
  log: (entry: LogEntry) => void;
};

/** Answers the event that is being received. */
type Answer = (status: number, message?: string) => void;

const REPORT_ID = /^[A-Za-z0-9\-.]{1,64}$/;

// Enough to recognize a broadcast or a retry, which follows its event within seconds.
const REMEMBERED = 50;

function remember<V>(map: Map<string, V>, id: string, value: V) {
  map.set(id, value);
  if (map.size > REMEMBERED) map.delete(map.keys().next().value ?? id);
}

const storedStatus = ({ facts }: OpenReport): ReportStatus => facts.report.status ?? "registered";

/** Follows the report that the page has open, and keeps the hub in step with it. */
export function createReports({ connected, topic, publish, log }: Connection) {
  /** The report the page wants open, and the one this link has open at the hub. */
  let wanted: OpenReport | undefined;
  let atHub: OpenReport | undefined;
  let reconciling = false;
  /** The opens and closes this link published, by event id, to know its own broadcasts. */
  const published = new Map<string, OpenReport>();

  function setAtHub(report: OpenReport | undefined) {
    if (atHub !== report) atHub?.closed.resolve();
    atHub = report;
  }

  /** Publishes one event that brings the hub closer to what the page wants. */
  async function step() {
    const before = topic();
    const opening = wanted;
    const report = opening ?? atHub;
    if (!report) return;
    const sent = (id: string) => remember(published, id, report);
    const resources = buildCase(report.facts);
    const status = opening
      ? await publish(EVENTS.open, openContext(resources), sent)
      : await publish(EVENTS.close, closeContext(resources, storedStatus(report)), sent);
    // After a restart of Roy the hub holds nothing, and the next round publishes again.
    if (topic() !== before) return;
    if (!opening) {
      // Any answer ends the claim: a 409 says that the hub has another report open, or none.
      if (atHub === report) setAtHub(undefined);
    } else if (isSuccess(status)) {
      setAtHub(report);
      report.opened.resolve();
    } else {
      if (wanted === report) wanted = atHub;
      report.opened.reject(new HubError("the open event", status));
    }
  }

  /** Publishes until the hub has open what the page wants open. One run at a time. */
  async function reconcile(): Promise<void> {
    if (reconciling || !connected() || wanted === atHub) return;
    reconciling = true;
    try {
      await step();
    } catch (error) {
      // The next connection reconciles again.
      log({ what: "publish failed", name: error instanceof Error ? error.name : undefined });
      return;
    } finally {
      reconciling = false;
    }
    await reconcile();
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
          id: atHub.facts.report.id,
          status: storedStatus(atHub),
          versionId: atHub.versionId,
        }
      );
    },

    reconcile,

    /** Roy restarted: the hub holds no report, so an open one is published again. */
    restarted: () => setAtHub(undefined),

    open(facts: Case): Promise<void> {
      if (!REPORT_ID.test(facts.report.id)) {
        return Promise.reject(
          new Error("A report id is 1 to 64 letters, digits, hyphens and dots."),
        );
      }
      if (facts.studies.length === 0) {
        return Promise.reject(new Error("A report covers at least one study."));
      }
      const report = {
        facts: { ...facts, report: { ...facts.report } },
        opened: deferred(),
        closed: deferred(),
      };
      replaceWanted(report);
      return report.opened.promise;
    },

    close(): Promise<void> {
      const closing = atHub;
      replaceWanted(undefined);
      return closing ? closing.closed.promise : Promise.resolve();
    },

    /** Handles an event from the hub, and answers it. */
    receive(event: EventEnvelope, answer: Answer) {
      switch (knownEvent(event.event["hub.event"])) {
        case EVENTS.open: {
          const report = published.get(event.id);
          if (report) report.versionId = event.event["context.versionId"];
          return answer(report ? 200 : 202);
        }
        case EVENTS.close:
          return answer(published.has(event.id) ? 200 : 202);
        case EVENTS.syncError:
          return answer(200);
        // Received only: an event from another subscriber, or one this client does not know.
        default:
          return answer(202);
      }
    },
  };
}
