import { expect, test } from "vitest";
import {
  contextEntries,
  isSuccess,
  knownEvent,
  parseCurrentContext,
  parseFrame,
  parseStatus,
} from "./parse.ts";

const context = [
  { key: "report", resource: { resourceType: "DiagnosticReport", id: "report-1" } },
  { key: "study", resource: { resourceType: "ImagingStudy", id: "study-1" } },
  { key: "study", resource: { resourceType: "ImagingStudy", id: "study-2" } },
];

test("a confirmation frame is recognized", () => {
  const frame = {
    "hub.mode": "subscribe",
    "hub.topic": "topic-1",
    "hub.events": "DiagnosticReport-open,syncerror",
    "hub.lease_seconds": 86400,
  };
  expect(parseFrame(JSON.stringify(frame))).toEqual({ kind: "confirmation", frame });
});

test("a denial frame is recognized", () => {
  const frame = { "hub.mode": "denied", "hub.topic": "topic-1", "hub.events": "syncerror" };
  expect(parseFrame(JSON.stringify(frame))).toEqual({ kind: "denial", frame });
});

test("an event keeps fields the parser does not know", () => {
  const frame = {
    timestamp: "2026-01-15T14:02:11.000Z",
    id: "event-1",
    event: { "hub.topic": "topic-1", "hub.event": "DiagnosticReport-open", context, extra: 1 },
    extra: true,
  };
  expect(parseFrame(JSON.stringify(frame))).toEqual({ kind: "event", frame });
});

test("an answer status may be a number or a string", () => {
  expect(parseFrame('{"id":"event-1","status":200}')).toEqual({
    kind: "answer",
    frame: { id: "event-1", status: 200 },
  });
  expect(parseFrame('{"id":"event-1","status":"500","message":"Not stored.","extra":1}')).toEqual({
    kind: "answer",
    frame: { id: "event-1", status: 500, message: "Not stored." },
  });
});

test("unknown frames are ignored", () => {
  for (const data of [
    "not json",
    "null",
    "[]",
    '"text"',
    "{}",
    '{"id":"event-1"}',
    '{"id":"event-1","status":"ok"}',
    '{"id":"event-1","event":{"hub.event":"DiagnosticReport-open"}}',
    '{"hub.mode":"other"}',
  ]) {
    expect(parseFrame(data)).toBeUndefined();
  }
});

test("statuses parse from numbers and digit strings only", () => {
  expect(parseStatus(202)).toBe(202);
  expect(parseStatus("409")).toBe(409);
  expect(parseStatus("")).toBeUndefined();
  expect(parseStatus("2e2")).toBeUndefined();
  expect(parseStatus(200.5)).toBeUndefined();
  expect(parseStatus(null)).toBeUndefined();
  expect(isSuccess(202)).toBe(true);
  expect(isSuccess(409)).toBe(false);
});

test("event names compare without regard to case", () => {
  expect(knownEvent("diagnosticreport-OPEN")).toBe("DiagnosticReport-open");
  expect(knownEvent("SyncError")).toBe("syncerror");
  expect(knownEvent("Patient-open")).toBeUndefined();
});

test("a current context parses with and without an open report", () => {
  expect(
    parseCurrentContext({
      "context.type": "DiagnosticReport",
      "context.versionId": "version-1",
      context,
      extra: 1,
    }),
  ).toEqual({ "context.type": "DiagnosticReport", "context.versionId": "version-1", context });
  expect(parseCurrentContext({ "context.type": "", context: [] })).toEqual({
    "context.type": "",
    context: [],
  });
  expect(parseCurrentContext({ context: "none" })).toBeUndefined();
});

test("context entries are found by key", () => {
  expect(contextEntries(context, "study")).toHaveLength(2);
  expect(contextEntries(context, "patient")).toEqual([]);
});
