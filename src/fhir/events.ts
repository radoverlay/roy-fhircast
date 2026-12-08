import {
  EVENTS,
  type EventName,
  STATUS_EVENT_EXTENSION_URL,
  SYNC_ERROR_SYSTEMS,
} from "../protocol/constants.ts";
import type { ContextEntry, EventEnvelope, SyncErrorEntry } from "../protocol/messages.ts";
import { contextEntries, isObject, knownEvent } from "../protocol/parse.ts";
import { ACTION_STATUS, type Action, actionForStatus } from "../protocol/status.ts";
import { type CaseResources, reportCore } from "./build.ts";
import { decodeReportText, encodeReportText } from "./text.ts";
import type { Attachment, Bundle, DiagnosticReport, ReportStatus, Resource } from "./types.ts";

export function openContext({ report, patient, studies }: CaseResources): ContextEntry[] {
  return [
    { key: "report", resource: report },
    { key: "patient", resource: patient },
    ...studies.map((study) => ({ key: "study", resource: study })),
  ];
}

/**
 * The close carries the status the subscriber has stored, and no text.
 * After a status change it names the status event that it completes.
 */
export function closeContext(
  resources: CaseResources,
  status: ReportStatus,
  statusEventId?: string,
): ContextEntry[] {
  const { presentedForm: _, ...report } = resources.report;
  const extension = [
    ...(report.extension ?? []),
    ...(statusEventId ? [{ url: STATUS_EVENT_EXTENSION_URL, valueString: statusEventId }] : []),
  ];
  return openContext({
    ...resources,
    report: { ...report, status, ...(extension.length && { extension }) },
  });
}

/** The id of the status event that the report of a close names, if it names one. */
export function statusEventOf(report: Record<string, unknown>): string | undefined {
  const extensions: unknown[] = Array.isArray(report.extension) ? report.extension : [];
  const named = extensions.find(
    (extension) => isObject(extension) && extension.url === STATUS_EVENT_EXTENSION_URL,
  );
  return isObject(named) && typeof named.valueString === "string" ? named.valueString : undefined;
}

export type UpdateFacts = {
  reportId: string;
  /** The `id` of the `Patient` resource in the open context. */
  patientId: string;
  action: Action;
  /** Left out only on a discard. */
  text?: string;
};

export function updateContext({ reportId, patientId, action, text }: UpdateFacts): ContextEntry[] {
  const patient = { reference: `Patient/${patientId}` };
  const report: DiagnosticReport = {
    ...reportCore(reportId, ACTION_STATUS[action], patient),
    ...(text !== undefined && { presentedForm: [encodeReportText(text)] }),
  };
  const updates: Bundle<DiagnosticReport> = {
    resourceType: "Bundle",
    type: "transaction",
    entry: [{ request: { method: "PUT", url: `DiagnosticReport/${reportId}` }, resource: report }],
  };
  return [
    { key: "report", reference: { reference: `DiagnosticReport/${reportId}` } },
    { key: "patient", reference: patient },
    { key: "updates", resource: updates },
  ];
}

export type SyncError = {
  /** A short reason for a person, with no patient data. */
  diagnostics?: string;
  /** The event the error is about. */
  eventId?: string;
  eventName?: string;
  /** The `client.name` of the subscriber that failed. */
  subscriber?: string;
};

const SYNC_ERROR_CODINGS = [
  ["eventId", SYNC_ERROR_SYSTEMS.eventId],
  ["eventName", SYNC_ERROR_SYSTEMS.eventName],
  ["subscriber", SYNC_ERROR_SYSTEMS.subscriber],
] as const;

export function syncErrorContext(error: SyncError): [SyncErrorEntry] {
  const coding = SYNC_ERROR_CODINGS.flatMap(([field, system]) => {
    const code = error[field];
    return code ? [{ system, code }] : [];
  });
  return [
    {
      key: "operationoutcome",
      resource: {
        resourceType: "OperationOutcome",
        issue: [
          {
            severity: "warning",
            code: "processing",
            ...(error.diagnostics && { diagnostics: error.diagnostics }),
            ...(coding.length && { details: { coding } }),
          },
        ],
      },
    },
  ];
}

/** Reads a received `syncerror`, or gives undefined when it is not one. */
export function parseSyncError({ event }: EventEnvelope): SyncError | undefined {
  if (knownEvent(event["hub.event"]) !== EVENTS.syncError) return undefined;
  const outcome: unknown = contextEntries(event.context, "operationoutcome")[0]?.resource;
  const issue: unknown =
    isObject(outcome) && Array.isArray(outcome.issue) ? outcome.issue[0] : undefined;
  if (!isObject(issue)) return undefined;
  const codings: unknown[] =
    isObject(issue.details) && Array.isArray(issue.details.coding) ? issue.details.coding : [];
  const error: SyncError = {};
  if (typeof issue.diagnostics === "string") error.diagnostics = issue.diagnostics;
  for (const [field, system] of SYNC_ERROR_CODINGS) {
    const coding = codings.find((candidate) => isObject(candidate) && candidate.system === system);
    if (isObject(coding) && typeof coding.code === "string") error[field] = coding.code;
  }
  return error;
}

type Versions = { versionId?: string; priorVersionId?: string };

export function buildEvent(
  topic: string,
  name: EventName,
  context: ContextEntry[],
  { versionId, priorVersionId }: Versions = {},
): EventEnvelope {
  return {
    timestamp: new Date().toISOString(),
    id: crypto.randomUUID(),
    event: {
      "hub.topic": topic,
      "hub.event": name,
      ...(versionId && { "context.versionId": versionId }),
      ...(priorVersionId && { "context.priorVersionId": priorVersionId }),
      context,
    },
  };
}

export type ReportUpdate = {
  reportId: string;
  action: Action;
  text?: string;
  versionId: string;
  priorVersionId: string;
};

function isAttachments(value: unknown): value is Attachment[] {
  return (
    Array.isArray(value) &&
    value.every(
      (form) =>
        isObject(form) && typeof form.contentType === "string" && typeof form.data === "string",
    )
  );
}

/** The text of a report received over the wire. */
export function reportText(report: Record<string, unknown>): string | undefined {
  return isAttachments(report.presentedForm) ? decodeReportText(report.presentedForm) : undefined;
}

function isReport(value: unknown, id: string): value is Resource & Record<string, unknown> {
  return isObject(value) && value.resourceType === "DiagnosticReport" && value.id === id;
}

/** The report to act on: the Bundle entry that is the report with this `id`. */
export function updatedReport(bundle: unknown, reportId: string) {
  if (!isObject(bundle) || bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    return undefined;
  }
  for (const entry of bundle.entry) {
    const resource: unknown = isObject(entry) ? entry.resource : undefined;
    if (isReport(resource, reportId)) return resource;
  }
  return undefined;
}

/** The id that the reference under a context key names, as in `DiagnosticReport/report-1`. */
export function referencedId(context: ContextEntry[], key: string) {
  const reference = contextEntries(context, key)[0]?.reference?.reference;
  return typeof reference === "string" ? reference.split("/").at(-1) : undefined;
}

/** Reads a received update, or gives undefined when it is not one this link understands. */
export function parseUpdate({ event }: EventEnvelope): ReportUpdate | undefined {
  if (knownEvent(event["hub.event"]) !== EVENTS.update) return undefined;
  const versionId = event["context.versionId"];
  const priorVersionId = event["context.priorVersionId"];
  if (typeof versionId !== "string" || typeof priorVersionId !== "string") return undefined;

  const reportId = referencedId(event.context, "report");
  if (!reportId) return undefined;

  const report = updatedReport(contextEntries(event.context, "updates")[0]?.resource, reportId);
  const action = typeof report?.status === "string" ? actionForStatus(report.status) : undefined;
  if (!report || !action) return undefined;

  const text = reportText(report);
  return { reportId, action, ...(text !== undefined && { text }), versionId, priorVersionId };
}
