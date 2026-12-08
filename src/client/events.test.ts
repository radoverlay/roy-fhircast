import { expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import {
  buildEvent,
  openContext,
  type SyncError,
  syncErrorContext,
  updateContext,
} from "../fhir/events.ts";
import { connect as connectRaw, pair, publish, startSession, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import type { LogEntry } from "../protocol/log.ts";
import type { ContextEntry } from "../protocol/messages.ts";
import { CASE, openReport, useHub } from "./testing.ts";

const { start, client, opened } = useHub();

const OTHER_CLIENT = { name: "Other Viewer", version: "1.0.0" };

function event(name: string, context: ContextEntry[] = []) {
  const made = buildEvent("topic-1", EVENTS.open, context, {
    versionId: "v2",
    priorVersionId: "v1",
  });
  return { ...made, event: { ...made.event, "hub.event": name } };
}

test("a syncerror reaches the page, and is answered", async () => {
  const hub = await start();
  const { link } = await client();
  const errors: SyncError[] = [];
  link.onSyncError((error) => void errors.push(error));
  const observed = watch(hub);

  const session = await startSession(hub, await pair(hub));
  const context = syncErrorContext({ diagnostics: "The report could not be stored." });
  await publish(hub, session, buildEvent(hub.topic, EVENTS.syncError, context));
  expect(await observed.next("answer")).toMatchObject({ eventName: EVENTS.syncError, status: 200 });
  expect(errors).toEqual([{ diagnostics: "The report could not be stored." }]);
});

test("an open or a close from another subscriber is only received", async () => {
  const hub = await start();
  await client();
  const other = await connectRaw(hub, { client: OTHER_CLIENT });
  const observed = watch(hub);
  const resources = buildCase(CASE);
  for (const name of [EVENTS.open, EVENTS.close]) {
    // oxlint-disable-next-line no-await-in-loop -- the close must follow the open
    await publish(hub, other.session, buildEvent(hub.topic, name, openContext(resources)));
  }
  const answers = [await observed.next("answer"), await observed.next("answer")];
  expect(answers).toMatchObject([
    { eventName: EVENTS.open, status: 202, subscriber: { name: "Example Worklist" } },
    { eventName: EVENTS.close, status: 202, subscriber: { name: "Example Worklist" } },
  ]);
  await other.close();
});

test("frames the client does not know are ignored", async () => {
  await start();
  const { link, socket, statuses } = await client();
  for (const frame of [
    "not JSON",
    [1, 2],
    { "hub.mode": "heartbeat" },
    { id: "answer-1", status: 200 },
  ]) {
    socket.deliver(frame);
  }
  socket.deliver({ ...event(EVENTS.open), surprise: true });
  expect(socket.sent).toEqual([{ id: expect.any(String), status: 202 }]);
  expect(link.state.status).toBe("connected");
  expect(statuses()).not.toContain("reconnecting");
});

test("an event with a name the client does not know is answered as received", async () => {
  await start();
  const { socket } = await client();
  const unknown = event("Patient-open");
  socket.deliver(unknown);
  expect(socket.sent).toEqual([{ id: unknown.id, status: 202 }]);
});

test("event names compare without regard to case", async () => {
  await start();
  const { link, socket } = await client();
  const errors: SyncError[] = [];
  link.onSyncError((error) => void errors.push(error));
  const shouted = event("SYNCERROR", syncErrorContext({ diagnostics: "Example." }));
  socket.deliver(shouted);
  expect(socket.sent).toEqual([{ id: shouted.id, status: 200 }]);
  expect(errors).toEqual([{ diagnostics: "Example." }]);
});

test("an update the client cannot read is answered with an error", async () => {
  const { socket } = await opened();
  socket.sent.length = 0;
  const facts = { reportId: "report-1", patientId: "patient-1" };
  const noReport = event(EVENTS.update, [{ key: "updates" }]);
  const noText = event(EVENTS.update, updateContext({ ...facts, action: "draft" }));
  socket.deliver(noReport);
  socket.deliver(noText);
  await expect
    .poll(() => socket.sent)
    .toEqual([
      { id: noReport.id, status: 400, message: "The update could not be read." },
      { id: noText.id, status: 400, message: "The draft has no text." },
    ]);
});

test("the log names events, ids and statuses, and holds no contents", async () => {
  const hub = await start();
  const entries: LogEntry[] = [];
  const connected = await client({ log: (entry) => entries.push(entry) });
  const { link } = connected;
  link.onReportText(() => {});
  link.onReportStatus(() => {
    throw new Error("Signing failed for Test Patient.");
  });
  await openReport(connected, hub, {
    ...CASE,
    report: { id: "report-1", text: "Vorbefund" },
    facts: [{ label: "Referring physician", value: "Dr. Example" }],
  });
  const draft = await hub.sendText("Befund");
  const sign = await hub.setStatus("sign");

  expect(entries).toEqual(
    expect.arrayContaining([
      { what: "state", name: "connected" },
      { what: "published", name: EVENTS.open, id: expect.any(String), status: 202 },
      { what: "event", name: EVENTS.update, id: draft.eventId },
      { what: "answer", name: EVENTS.update, id: draft.eventId, status: 200 },
      { what: "answer", name: EVENTS.update, id: sign.eventId, status: 500 },
    ]),
  );
  const logged = JSON.stringify(entries);
  for (const content of ["Befund", "TEST-0001", "Test Patient", "ACC-0001", "Example", "kim@"]) {
    expect(logged).not.toContain(content);
  }
});
