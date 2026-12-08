import { reportText, updatedReport } from "../fhir/events.ts";
import type { Bundle, Resource } from "../fhir/types.ts";
import { EVENTS } from "../protocol/constants.ts";
import type { ContextEntry, CurrentContext, EventEnvelope } from "../protocol/messages.ts";
import { contextEntries, knownEvent } from "../protocol/parse.ts";

export type OpenReport = {
  id: string;
  /** The `id` of the `Patient` resource in the open context. */
  patientId: string;
  versionId: string;
  /** The open event as broadcast, which a subscriber that connects later receives. */
  open: EventEnvelope;
  /** The report as of the latest update. */
  content?: Resource;
  status: string;
  text?: string;
};

/** The answer to a publish request, and the event to broadcast when it is accepted. */
export type Verdict = { status: 202 | 400 | 409; broadcast?: EventEnvelope };

export type Topic = ReturnType<typeof createTopic>;

type Identified = Resource & { id: string };

function hasId(resource: Resource | undefined): resource is Identified {
  return typeof resource?.id === "string";
}

/** The report and the patient of an open or a close, when no required key is missing. */
function caseResources(context: ContextEntry[]) {
  const [report, patient, study] = (
    [
      ["report", "DiagnosticReport"],
      ["patient", "Patient"],
      ["study", "ImagingStudy"],
    ] as const
  ).map(([key, resourceType]) => {
    const resource = contextEntries(context, key)[0]?.resource;
    return resource?.resourceType === resourceType && hasId(resource) ? resource : undefined;
  });
  return report && patient && study ? { report, patient } : undefined;
}

function referencedId(context: ContextEntry[], key: string) {
  const reference = contextEntries(context, key)[0]?.reference?.reference;
  return typeof reference === "string" ? reference.split("/").at(-1) : undefined;
}

function withVersions(envelope: EventEnvelope, versionId: string, priorVersionId?: string) {
  return {
    ...envelope,
    event: {
      ...envelope.event,
      "context.versionId": versionId,
      ...(priorVersionId && { "context.priorVersionId": priorVersionId }),
    },
  };
}

/** The state of one topic: the open report, its version and its shared content. */
export function createTopic() {
  let id: string = crypto.randomUUID();
  let report: OpenReport | undefined;

  function open(envelope: EventEnvelope): Verdict {
    const opened = caseResources(envelope.event.context);
    if (!opened) return { status: 400 };
    const versionId = crypto.randomUUID();
    const broadcast = withVersions(envelope, versionId);
    const kept = report?.id === opened.report.id ? report.content : undefined;
    const shown: Record<string, unknown> = kept ?? opened.report;
    report = {
      id: opened.report.id,
      patientId: opened.patient.id,
      versionId,
      open: broadcast,
      ...(kept && { content: kept }),
      status: typeof shown.status === "string" ? shown.status : "unknown",
      text: reportText(shown),
    };
    return { status: 202, broadcast };
  }

  function close(envelope: EventEnvelope): Verdict {
    const closed = caseResources(envelope.event.context);
    if (!closed) return { status: 400 };
    if (closed.report.id !== report?.id) return { status: 409 };
    report = undefined;
    return { status: 202, broadcast: envelope };
  }

  function update(envelope: EventEnvelope): Verdict {
    const { context } = envelope.event;
    const reportId = referencedId(context, "report");
    const content =
      reportId && updatedReport(contextEntries(context, "updates")[0]?.resource, reportId);
    if (!content || !referencedId(context, "patient")) return { status: 400 };
    if (reportId !== report?.id || envelope.event["context.versionId"] !== report.versionId) {
      return { status: 409 };
    }
    const priorVersionId = report.versionId;
    report = {
      ...report,
      versionId: crypto.randomUUID(),
      content,
      status: typeof content.status === "string" ? content.status : report.status,
      text: reportText(content) ?? report.text,
    };
    return { status: 202, broadcast: withVersions(envelope, report.versionId, priorVersionId) };
  }

  return {
    get id() {
      return id;
    },
    get report() {
      return report;
    },

    /** Judges a published event and, when it is accepted, applies it. */
    accept(envelope: EventEnvelope): Verdict {
      switch (knownEvent(envelope.event["hub.event"])) {
        case EVENTS.open:
          return open(envelope);
        case EVENTS.close:
          return close(envelope);
        case EVENTS.update:
          return update(envelope);
        case EVENTS.syncError:
          return contextEntries(envelope.event.context, "operationoutcome")[0]?.resource
            ? { status: 202, broadcast: envelope }
            : { status: 400 };
        // An event name the hub does not know is accepted and ignored.
        default:
          return { status: 202 };
      }
    },

    current(): CurrentContext {
      if (!report) return { "context.type": "", context: [] };
      const content: Bundle = {
        resourceType: "Bundle",
        type: "collection",
        ...(report.content && { entry: [{ resource: report.content }] }),
      };
      return {
        "context.type": "DiagnosticReport",
        "context.versionId": report.versionId,
        context: [...report.open.event.context, { key: "content", resource: content }],
      };
    },

    /** A new Roy session: a new topic that holds no context. */
    restart() {
      id = crypto.randomUUID();
      report = undefined;
    },
  };
}
