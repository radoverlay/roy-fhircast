import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import {
  buildEvent,
  closeContext,
  openContext,
  syncErrorContext,
  updateContext,
} from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import type { Action } from "../protocol/status.ts";
import { createTopic, type Topic } from "./topic.ts";

function resources(reportId = "report-1", text?: string) {
  return buildCase({
    report: { id: reportId, text },
    patient: { id: "TEST-0001" },
    studies: [{ accession: "ACC-0001" }],
  });
}

const open = (topic: Topic, reportId?: string, text?: string) =>
  topic.accept(buildEvent(topic.id, EVENTS.open, openContext(resources(reportId, text))));

const close = (topic: Topic, reportId?: string) =>
  topic.accept(buildEvent(topic.id, EVENTS.close, closeContext(resources(reportId), "partial")));

function update(topic: Topic, action: Action, text?: string, versionId = topic.report?.versionId) {
  const context = updateContext({ reportId: "report-1", patientId: "patient-1", action, text });
  return topic.accept(buildEvent(topic.id, EVENTS.update, context, { versionId }));
}

test("an open is broadcast with a new version", () => {
  const topic = createTopic();
  const { status, broadcast } = open(topic, "report-1", "Vorbefund");
  expect(status).toBe(202);
  expect(broadcast?.event["context.versionId"]).toBe(topic.report?.versionId);
  expect(topic.report).toMatchObject({
    id: "report-1",
    patientId: "patient-1",
    status: "registered",
    text: "Vorbefund",
    open: broadcast,
  });
});

test("an open or a close that lacks a context key is refused", () => {
  const topic = createTopic();
  const context = openContext(resources());
  for (const key of ["report", "patient", "study"]) {
    const partial = context.filter((entry) => entry.key !== key);
    expect(topic.accept(buildEvent(topic.id, EVENTS.open, partial))).toEqual({ status: 400 });
    expect(topic.accept(buildEvent(topic.id, EVENTS.close, partial))).toEqual({ status: 400 });
  }
  expect(topic.report).toBeUndefined();
});

test("an update moves the version and becomes the shared content", () => {
  const topic = createTopic();
  open(topic);
  const opened = topic.report?.versionId;
  const { status, broadcast } = update(topic, "draft", "Befund");
  expect(status).toBe(202);
  expect(broadcast?.event["context.priorVersionId"]).toBe(opened);
  expect(broadcast?.event["context.versionId"]).toBe(topic.report?.versionId);
  expect(topic.report?.versionId).not.toBe(opened);
  expect(topic.report).toMatchObject({ status: "partial", text: "Befund" });
});

test("a discard keeps the text and changes the status", () => {
  const topic = createTopic();
  open(topic);
  update(topic, "draft", "Befund");
  update(topic, "discard");
  expect(topic.report).toMatchObject({ status: "cancelled", text: "Befund" });
});

test("a stale update or one for another report is refused", () => {
  const topic = createTopic();
  expect(update(topic, "draft", "Befund", "version-0")).toEqual({ status: 409 });
  open(topic);
  const opened = topic.report?.versionId;
  update(topic, "draft", "Befund");
  expect(update(topic, "draft", "Befund 2", opened)).toEqual({ status: 409 });
  expect(update(topic, "draft", "Befund 2", "")).toEqual({ status: 409 });
  open(topic, "report-2");
  expect(update(topic, "draft", "Befund 2")).toEqual({ status: 409 });
});

test("an update that lacks a context key is refused", () => {
  const topic = createTopic();
  open(topic);
  const context = updateContext({ reportId: "report-1", patientId: "patient-1", action: "draft" });
  const versions = { versionId: topic.report?.versionId };
  for (const key of ["report", "patient", "updates"]) {
    const partial = context.filter((entry) => entry.key !== key);
    expect(topic.accept(buildEvent(topic.id, EVENTS.update, partial, versions))).toEqual({
      status: 400,
    });
  }
});

test("a second open keeps the content of the same report only", () => {
  const topic = createTopic();
  open(topic);
  update(topic, "draft", "Befund");
  const before = topic.report?.versionId;
  open(topic);
  expect(topic.report?.versionId).not.toBe(before);
  expect(topic.report?.text).toBe("Befund");
  expect(topic.current().context.at(-1)?.resource).toHaveProperty("entry");
  open(topic, "report-2");
  expect(topic.report?.text).toBeUndefined();
  expect(topic.current().context.at(-1)?.resource).not.toHaveProperty("entry");
});

test("a close must name the open report, and clears it", () => {
  const topic = createTopic();
  expect(close(topic)).toEqual({ status: 409 });
  open(topic);
  expect(close(topic, "report-2")).toEqual({ status: 409 });
  const closed = close(topic);
  expect(closed.status).toBe(202);
  expect(closed.broadcast?.event).not.toHaveProperty("context.versionId");
  expect(topic.report).toBeUndefined();
  expect(topic.current()).toEqual({ "context.type": "", context: [] });
});

test("the current context holds the open resources and the latest content", () => {
  const topic = createTopic();
  const { broadcast } = open(topic);
  update(topic, "sign", "Befund");
  const current = topic.current();
  expect(current["context.type"]).toBe("DiagnosticReport");
  expect(current["context.versionId"]).toBe(topic.report?.versionId);
  expect(current.context.slice(0, -1)).toEqual(broadcast?.event.context);
  expect(current.context.at(-1)).toMatchObject({
    key: "content",
    resource: {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "DiagnosticReport", id: "report-1", status: "final" } }],
    },
  });
  expect(JSON.stringify(current.context.at(-1))).not.toContain("request");
});

test("a syncerror needs its outcome, and an unknown event is ignored", () => {
  const topic = createTopic();
  const error = buildEvent(topic.id, EVENTS.syncError, syncErrorContext({ diagnostics: "Oops" }));
  expect(topic.accept(error)).toEqual({ status: 202, broadcast: error });
  expect(topic.accept(buildEvent(topic.id, EVENTS.syncError, []))).toEqual({ status: 400 });
  const unknown = buildEvent(topic.id, EVENTS.open, []);
  unknown.event["hub.event"] = "Example-unknown";
  expect(topic.accept(unknown)).toEqual({ status: 202 });
});

test("a restart gives a new topic that holds no context", () => {
  const topic = createTopic();
  const before = topic.id;
  open(topic);
  topic.restart();
  expect(topic.id).not.toBe(before);
  expect(topic.report).toBeUndefined();
});
