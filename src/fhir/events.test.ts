import { expect, test } from "vitest";
import { EVENTS } from "../protocol/constants.ts";
import type { EventEnvelope } from "../protocol/messages.ts";
import { parseFrame } from "../protocol/parse.ts";
import { buildCase } from "./build.ts";
import {
  buildEvent,
  closeContext,
  statusEventOf,
  openContext,
  parseSyncError,
  parseUpdate,
  syncErrorContext,
  updateContext,
} from "./events.ts";

const resources = buildCase({
  report: { id: "report-1", status: "partial", text: "Entwurf" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }, { accession: "ACC-0002" }],
});
const versions = { versionId: "version-2", priorVersionId: "version-1" };

function update(facts: Partial<Parameters<typeof updateContext>[0]> = {}) {
  const context = updateContext({
    reportId: "report-1",
    patientId: "patient-1",
    action: "draft",
    text: "Befund: unauffällig.",
    ...facts,
  });
  return buildEvent("topic-1", EVENTS.update, context, versions);
}

test("an open context holds the report, the patient and each study", () => {
  const context = openContext(resources);
  expect(context.map((entry) => entry.key)).toEqual(["report", "patient", "study", "study"]);
  expect(context[0]?.resource).toBe(resources.report);
});

test("a close context carries the stored status and no text", () => {
  const [report, ...rest] = closeContext(resources, "final");
  expect(report?.resource).toEqual({
    ...resources.report,
    status: "final",
    presentedForm: undefined,
  });
  expect(Object.keys(report?.resource ?? {})).not.toContain("presentedForm");
  expect(rest).toEqual(openContext(resources).slice(1));
});

test("a close after a status change names the status event, beside any case facts", () => {
  const [plain] = closeContext(resources, "final");
  expect(statusEventOf(Object(plain?.resource))).toBeUndefined();

  const facts = [{ label: "Referring physician", value: "Dr. Example" }];
  const withFacts = buildCase({
    report: { id: "report-1" },
    patient: { id: "TEST-0001" },
    studies: [{ accession: "ACC-0001" }],
    facts,
  });
  const [report] = closeContext(withFacts, "final", "event-1");
  expect(report?.resource).toMatchObject({
    extension: [
      withFacts.report.extension?.[0],
      {
        url: "https://radoverlay.com/fhir/StructureDefinition/status-event",
        valueString: "event-1",
      },
    ],
  });
  expect(statusEventOf(Object(report?.resource))).toBe("event-1");
  expect(withFacts.report.extension).toHaveLength(1);
});

test("an update context matches the spec's shape", () => {
  const context = updateContext({
    reportId: "report-1",
    patientId: "patient-1",
    action: "discard",
  });
  expect(context).toEqual([
    { key: "report", reference: { reference: "DiagnosticReport/report-1" } },
    { key: "patient", reference: { reference: "Patient/patient-1" } },
    {
      key: "updates",
      resource: {
        resourceType: "Bundle",
        type: "transaction",
        entry: [
          {
            request: { method: "PUT", url: "DiagnosticReport/report-1" },
            resource: {
              resourceType: "DiagnosticReport",
              id: "report-1",
              status: "cancelled",
              code: { coding: [{ system: "http://loinc.org", code: "19005-8" }] },
              subject: { reference: "Patient/patient-1" },
            },
          },
        ],
      },
    },
  ]);
});

test("an event envelope carries the topic, the name and the versions", () => {
  const open = buildEvent("topic-1", EVENTS.open, openContext(resources));
  expect(open.event).toEqual({
    "hub.topic": "topic-1",
    "hub.event": "DiagnosticReport-open",
    context: openContext(resources),
  });
  expect(new Date(open.timestamp).toISOString()).toBe(open.timestamp);
  expect(open.id).not.toBe(buildEvent("topic-1", EVENTS.open, []).id);
  expect(update().event).toMatchObject({
    "context.versionId": "version-2",
    "context.priorVersionId": "version-1",
  });
});

test("an update parses after a trip over the wire", () => {
  const frame = parseFrame(JSON.stringify(update({ action: "sign" })));
  expect(frame?.kind === "event" && parseUpdate(frame.frame)).toEqual({
    reportId: "report-1",
    action: "sign",
    text: "Befund: unauffällig.",
    versionId: "version-2",
    priorVersionId: "version-1",
  });
});

test("a discard parses without text", () => {
  const parsed = parseUpdate(update({ action: "discard", text: undefined }));
  expect(parsed?.action).toBe("discard");
  expect(Object.keys(parsed ?? {})).not.toContain("text");
});

function withReport(change: Record<string, unknown>): EventEnvelope {
  const envelope = update();
  const report = { resourceType: "DiagnosticReport", id: "report-1", ...change };
  const updates = { resourceType: "Bundle", entry: [{ resource: report }] };
  return {
    ...envelope,
    event: {
      ...envelope.event,
      context: [...envelope.event.context.slice(0, 2), { key: "updates", resource: updates }],
    },
  };
}

test("appended parses as an addendum", () => {
  expect(parseUpdate(withReport({ status: "appended" }))?.action).toBe("addendum");
});

test("an update that is not understood gives undefined", () => {
  const { event } = update();
  const cases: EventEnvelope[] = [
    buildEvent("topic-1", EVENTS.open, openContext(resources), versions),
    buildEvent("topic-1", EVENTS.update, event.context),
    buildEvent("topic-1", EVENTS.update, event.context, { versionId: "version-2" }),
    buildEvent("topic-1", EVENTS.update, event.context.slice(1), versions),
    buildEvent("topic-1", EVENTS.update, event.context.slice(0, 2), versions),
    withReport({ status: "corrected" }),
    withReport({ id: "report-2", status: "final" }),
    withReport({}),
  ];
  for (const envelope of cases) expect(parseUpdate(envelope)).toBeUndefined();
});

test("a syncerror names the event and the subscriber, and reads back", () => {
  const error = {
    diagnostics: "The subscriber did not answer in time.",
    eventId: "event-1",
    eventName: EVENTS.open,
    subscriber: "Example Worklist",
  };
  const event = buildEvent("topic-1", EVENTS.syncError, syncErrorContext(error));
  expect(event.event.context[0]?.resource).toMatchObject({
    resourceType: "OperationOutcome",
    issue: [{ severity: "warning", code: "processing", diagnostics: error.diagnostics }],
  });
  expect(parseSyncError(event)).toEqual(error);
});

test("a syncerror leaves out the codings it has nothing to name", () => {
  const event = buildEvent("topic-1", EVENTS.syncError, syncErrorContext({ subscriber: "A" }));
  expect(JSON.stringify(event)).not.toContain("eventid");
  expect(parseSyncError(event)).toEqual({ subscriber: "A" });
  expect(parseSyncError(buildEvent("topic-1", EVENTS.open, []))).toBeUndefined();
  expect(parseSyncError(buildEvent("topic-1", EVENTS.syncError, []))).toBeUndefined();
});

test("the event name compares without regard to case", () => {
  const envelope = update();
  envelope.event["hub.event"] = "diagnosticreport-UPDATE";
  expect(parseUpdate(envelope)?.reportId).toBe("report-1");
});
