import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import {
  buildEvent,
  closeContext,
  openContext,
  parseUpdate,
  syncErrorContext,
} from "../fhir/events.ts";
import type { ReportStatus } from "../fhir/types.ts";
import { EVENTS } from "../protocol/constants.ts";
import { type Hub, type HubOptions, startHub } from "./hub.ts";
import {
  connect,
  currentContext,
  publish,
  subscribe,
  type TestSubscriber,
  watch,
} from "./testing.ts";

let hub: Hub;
let subscriber: TestSubscriber;
let opened: string | undefined;

/** Starts a hub with one subscriber that has a report open. */
async function start(options: HubOptions = {}) {
  hub = await startHub({ port: 0, answerTimeoutMs: 2000, ...options });
  subscriber = await connect(hub);
  const observed = watch(hub);
  await publish(
    hub,
    subscriber.session,
    buildEvent(hub.topic, EVENTS.open, openContext(resources)),
  );
  const open = await subscriber.event();
  subscriber.answer(open.id);
  await observed.next("answer");
  observed.stop();
  opened = open.event["context.versionId"];
}

afterEach(() => hub.close());

const CASE_FACTS = {
  report: { id: "report-1", text: "Vorbefund" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }],
};

const resources = buildCase(CASE_FACTS);

async function close(status: ReportStatus, statusEventId?: string) {
  const context = closeContext(resources, status, statusEventId);
  const event = buildEvent(hub.topic, EVENTS.close, context);
  expect((await publish(hub, subscriber.session, event)).status).toBe(202);
}

test("Roy cannot publish while no report is open", async () => {
  hub = await startHub({ port: 0 });
  await expect(hub.sendText("Befund")).rejects.toThrow("No report is open.");
  await expect(hub.setStatus("sign")).rejects.toThrow("No report is open.");
  await expect(hub.retry()).rejects.toThrow("There is no status change to retry.");
});

test("a draft reaches the subscriber with its text and the next version", async () => {
  await start();
  const outcome = hub.sendText("Befund: unauffällig.");
  const event = await subscriber.event();
  expect(event.event).toMatchObject({ "hub.topic": hub.topic, "hub.event": EVENTS.update });
  expect(parseUpdate(event)).toEqual({
    reportId: "report-1",
    action: "draft",
    text: "Befund: unauffällig.",
    versionId: hub.report?.versionId,
    priorVersionId: opened,
  });
  subscriber.answer(event.id);
  expect(await outcome).toEqual({
    eventId: event.id,
    result: "confirmed",
    by: "answer",
    status: 200,
  });
  expect(hub.report).toEqual({
    id: "report-1",
    versionId: event.event["context.versionId"],
    status: "partial",
    text: "Befund: unauffällig.",
  });
  const current = await currentContext(hub, subscriber.session);
  expect(current["context.versionId"]).toBe(event.event["context.versionId"]);
  expect(current.context.at(-1)?.resource).toMatchObject({
    entry: [{ resource: { status: "partial", presentedForm: [{}] } }],
  });
});

test("a draft is confirmed by a 202, failed by an error and unconfirmed in silence", async () => {
  await start();
  const received = hub.sendText("Eins");
  subscriber.answer((await subscriber.event()).id, 202);
  expect(await received).toMatchObject({ result: "confirmed", by: "answer", status: 202 });

  const failed = hub.sendText("Zwei");
  const second = await subscriber.event();
  subscriber.answer(second.id, 500, "The report could not be stored.");
  expect(await failed).toEqual({
    eventId: second.id,
    result: "failed",
    reason: "The report could not be stored.",
    status: 500,
  });

  const refused = hub.sendText("Drei");
  subscriber.answer((await subscriber.event()).id, "409");
  expect(await refused).toMatchObject({
    result: "failed",
    reason: "The subscriber answered with status 409.",
  });

  const silent = hub.sendText("Vier");
  const fourth = await subscriber.event();
  hub.fail.expireAnswers();
  expect(await silent).toEqual({ eventId: fourth.id, result: "unconfirmed" });
  expect(hub.report?.statusChange).toBeUndefined();
});

test("a 200 to a sign confirms it", async () => {
  await start();
  const observed = watch(hub);
  const outcome = hub.setStatus("sign", "Befund");
  const event = await subscriber.event();
  expect(parseUpdate(event)).toMatchObject({ action: "sign", text: "Befund" });
  expect((await observed.next("report")).report).toMatchObject({
    status: "final",
    text: "Befund",
    statusChange: { eventId: event.id, action: "sign", result: "pending" },
  });
  subscriber.answer(event.id);
  expect(await outcome).toEqual({
    eventId: event.id,
    result: "confirmed",
    by: "answer",
    status: 200,
  });
  expect((await observed.next("report")).report?.statusChange).toEqual({
    eventId: event.id,
    action: "sign",
    result: "confirmed",
  });
  await close("final");
  expect((await observed.next("report")).report).toBeUndefined();
});

test("after a confirmed change Roy publishes nothing more for the report", async () => {
  await start();
  const sign = hub.setStatus("sign", "Befund");
  subscriber.answer((await subscriber.event()).id);
  await sign;
  const NOTHING = "Roy publishes nothing more";
  await expect(hub.sendText("neu")).rejects.toThrow(NOTHING);
  await expect(hub.setStatus("addendum", "neu")).rejects.toThrow(NOTHING);

  // The page reloads before its close, and opens the report again with what it has stored.
  const signed = buildCase({ ...CASE_FACTS, report: { id: "report-1", status: "final" } });
  const open = () =>
    publish(hub, subscriber.session, buildEvent(hub.topic, EVENTS.open, openContext(signed)));
  await open();
  subscriber.answer((await subscriber.event()).id);
  await expect(hub.sendText("neu")).rejects.toThrow(NOTHING);
  expect(subscriber.frames).toEqual([]);

  // Once the report was closed, a new open starts afresh, as for an addendum.
  await close("final");
  await subscriber.event();
  await open();
  subscriber.answer((await subscriber.event()).id);
  const addendum = hub.setStatus("addendum", "Nachtrag");
  subscriber.answer((await subscriber.event()).id);
  expect(await addendum).toMatchObject({ result: "confirmed" });
});

test("a status change carries the current text, and a discard carries none", async () => {
  await start();
  const preliminary = hub.setStatus("preliminary");
  const first = await subscriber.event();
  expect(parseUpdate(first)).toMatchObject({ action: "preliminary", text: "Vorbefund" });
  subscriber.answer(first.id, 500);
  await preliminary;
  void hub.setStatus("discard");
  const discard = parseUpdate(await subscriber.event());
  expect(discard?.action).toBe("discard");
  expect(discard).not.toHaveProperty("text");
});

test("a close that names the status event confirms it when the answer was lost", async () => {
  await start();
  const outcome = hub.setStatus("addendum", "Nachtrag");
  const event = await subscriber.event();
  await close("appended", event.id);
  expect(await outcome).toEqual({ eventId: event.id, result: "confirmed", by: "close" });
  expect(hub.report).toBeUndefined();
});

test("a close that does not name the status event leaves it not confirmed", async () => {
  await start();
  // The report already has the status that Roy asks for, as on a second preliminary.
  const outcome = hub.setStatus("preliminary", "Befund zwei");
  const event = await subscriber.event();
  await close("preliminary");
  expect(await outcome).toEqual({ eventId: event.id, result: "unconfirmed", closed: true });
  expect(hub.report).toBeUndefined();
  await expect(hub.retry()).rejects.toThrow("There is no status change to retry.");

  // A close that names another event proves nothing either.
  await publish(
    hub,
    subscriber.session,
    buildEvent(hub.topic, EVENTS.open, openContext(resources)),
  );
  subscriber.answer((await subscriber.event()).id);
  const sign = hub.setStatus("sign");
  await subscriber.event();
  await close("final", event.id);
  expect(await sign).toMatchObject({ result: "unconfirmed", closed: true });
});

test("a status change that failed is not confirmed by a close that follows", async () => {
  await start();
  const observed = watch(hub);
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  subscriber.answer(event.id, 500);
  expect((await outcome).result).toBe("failed");
  await close("final");
  expect(hub.report).toBeUndefined();
  const results = observed.events.flatMap((seen) =>
    seen.type === "report" ? [seen.report?.statusChange?.result] : [],
  );
  expect(results).not.toContain("confirmed");
});

test("an open of another report leaves a pending status change not confirmed", async () => {
  await start();
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  const other = buildCase({ ...CASE_FACTS, report: { id: "report-2" } });
  await publish(hub, subscriber.session, buildEvent(hub.topic, EVENTS.open, openContext(other)));
  expect(await outcome).toEqual({ eventId: event.id, result: "unconfirmed", closed: true });
});

const NOBODY = "No subscriber has the report open.";

test("a 202 never confirms a status change, and fails it once nobody else can answer", async () => {
  await start();
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  subscriber.answer(event.id, 202);
  expect(await outcome).toEqual({ eventId: event.id, result: "failed", reason: NOBODY });
  expect(hub.report?.statusChange).toMatchObject({ result: "failed", reason: NOBODY });
});

test("with two subscribers a 200 from either confirms, whatever the idle one says", async () => {
  await start();
  const idle = await subscribe(hub, subscriber.session);
  await idle.event();

  const sign = hub.setStatus("sign");
  const event = await subscriber.event();
  idle.answer((await idle.event()).id, 202);
  subscriber.answer(event.id);
  expect(await sign).toMatchObject({ result: "confirmed", by: "answer", status: 200 });
});

test("with two subscribers an error from the one with the report fails the update", async () => {
  await start();
  const idle = await subscribe(hub, subscriber.session);
  await idle.event();

  const draft = hub.sendText("Befund");
  idle.answer((await idle.event()).id, 202);
  subscriber.answer((await subscriber.event()).id, 500, "The report could not be stored.");
  expect(await draft).toMatchObject({
    result: "failed",
    reason: "The report could not be stored.",
  });
});

test("when every subscriber only received the event, Roy does not wait for the timeout", async () => {
  await start();
  const idle = await subscribe(hub, subscriber.session);
  await idle.event();
  const observed = watch(hub);

  // A draft that arrived and was stored nowhere is known to be received, and no more.
  const draft = hub.sendText("Befund");
  let settled = false;
  void draft.then(() => {
    settled = true;
  });
  idle.answer((await idle.event()).id, 202);
  await observed.next("answer");
  await Promise.resolve();
  expect(settled).toBe(false);
  subscriber.answer((await subscriber.event()).id, 202);
  expect(await draft).toMatchObject({ result: "confirmed", status: 202 });

  const sign = hub.setStatus("sign");
  idle.answer((await idle.event()).id, 202);
  subscriber.answer((await subscriber.event()).id, 202);
  expect(await sign).toMatchObject({ result: "failed", reason: NOBODY });
});

test("with no subscriber connected an update fails at once", async () => {
  await start();
  await subscriber.close();
  await expect.poll(() => hub.subscribers).toEqual([]);
  expect(await hub.sendText("Befund")).toMatchObject({ result: "failed", reason: NOBODY });
  expect(await hub.setStatus("sign")).toMatchObject({ result: "failed", reason: NOBODY });
});

test("an error status fails the change with its reason, and the case stays open", async () => {
  await start();
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  subscriber.answer(event.id, 500, "The report could not be signed.");
  expect(await outcome).toEqual({
    eventId: event.id,
    result: "failed",
    reason: "The report could not be signed.",
    status: 500,
  });
  expect(hub.report).toMatchObject({
    id: "report-1",
    statusChange: { action: "sign", result: "failed", reason: "The report could not be signed." },
  });
});

test("a syncerror from the subscriber fails the change with its reason", async () => {
  await start();
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  const error = { diagnostics: "The signature was refused.", eventId: event.id };
  await publish(
    hub,
    subscriber.session,
    buildEvent(hub.topic, EVENTS.syncError, syncErrorContext(error)),
  );
  expect(await outcome).toEqual({
    eventId: event.id,
    result: "failed",
    reason: "The signature was refused.",
  });
});

test("a syncerror that names a draft changes nothing for Roy", async () => {
  await start();
  const draft = hub.sendText("Befund");
  const event = await subscriber.event();
  const context = syncErrorContext({ diagnostics: "Something else failed.", eventId: event.id });
  await publish(hub, subscriber.session, buildEvent(hub.topic, EVENTS.syncError, context));
  await subscriber.event();
  subscriber.answer(event.id);
  expect(await draft).toMatchObject({ result: "confirmed", status: 200 });
});

test("an unconfirmed change is retried as the same event, and then confirmed", async () => {
  await start();
  const first = hub.setStatus("sign", "Befund");
  const event = await subscriber.event();
  await expect(hub.retry()).rejects.toThrow("There is no status change to retry.");
  hub.fail.expireAnswers();
  expect(await first).toEqual({ eventId: event.id, result: "unconfirmed" });
  expect(hub.report?.statusChange?.result).toBe("unconfirmed");

  const second = hub.retry();
  expect(hub.report?.statusChange?.result).toBe("pending");
  expect(await subscriber.event()).toEqual(event);
  subscriber.answer(event.id);
  expect(await second).toMatchObject({ eventId: event.id, result: "confirmed", by: "answer" });
  await expect(hub.retry()).rejects.toThrow("There is no status change to retry.");
});

test("while a status change is pending Roy publishes nothing else", async () => {
  await start();
  const sign = hub.setStatus("sign");
  const event = await subscriber.event();
  await expect(hub.setStatus("sign")).rejects.toThrow("A status change is pending.");
  await expect(hub.sendText("Befund")).rejects.toThrow("A status change is pending.");
  expect(subscriber.frames).toEqual([]);
  expect(hub.report?.versionId).toBe(event.event["context.versionId"]);

  subscriber.answer(event.id, 500);
  await sign;
  const draft = hub.sendText("Befund");
  subscriber.answer((await subscriber.event()).id);
  expect(await draft).toMatchObject({ result: "confirmed" });
});

const ONLY_RETRY = "Roy can only retry it";

test("after a change that was not confirmed in time Roy can only retry it", async () => {
  await start();
  const sign = hub.setStatus("sign", "alt");
  const event = await subscriber.event();
  hub.fail.expireAnswers();
  await sign;
  expect(hub.report?.statusChange).toMatchObject({ result: "unconfirmed", unresolved: true });
  // The subscriber may have signed, so neither a draft nor a second sign may follow.
  await expect(hub.sendText("neu")).rejects.toThrow(ONLY_RETRY);
  await expect(hub.setStatus("sign", "neu")).rejects.toThrow(ONLY_RETRY);
  expect(subscriber.frames).toEqual([]);

  // A retry that finds nobody with the report open says nothing about the first attempt.
  const received = hub.retry();
  subscriber.answer((await subscriber.event()).id, 202);
  expect(await received).toMatchObject({ result: "failed", reason: NOBODY });
  expect(hub.report?.statusChange).toMatchObject({ result: "failed", unresolved: true });
  await expect(hub.sendText("neu")).rejects.toThrow(ONLY_RETRY);

  // An error answer says for certain that the change was not performed.
  const refused = hub.retry();
  subscriber.answer((await subscriber.event()).id, 409);
  expect((await refused).result).toBe("failed");
  expect(hub.report?.statusChange).not.toHaveProperty("unresolved");
  const again = hub.setStatus("sign", "neu");
  const second = await subscriber.event();
  expect(second.id).not.toBe(event.id);
  subscriber.answer(second.id);
  expect(await again).toMatchObject({ result: "confirmed" });
});

test("only a syncerror that names the change resolves one that was not confirmed", async () => {
  await start();
  const sign = hub.setStatus("sign");
  const event = await subscriber.event();
  hub.fail.expireAnswers();
  await sign;
  const fail = async (eventId?: string) => {
    const context = syncErrorContext({ diagnostics: "The signature was refused.", eventId });
    await publish(hub, subscriber.session, buildEvent(hub.topic, EVENTS.syncError, context));
    await subscriber.event();
  };
  await fail();
  expect(hub.report?.statusChange).toMatchObject({ result: "failed", unresolved: true });
  await fail(event.id);
  expect(hub.report?.statusChange).toEqual({
    eventId: event.id,
    action: "sign",
    result: "failed",
    reason: "The signature was refused.",
  });
  const draft = hub.sendText("neu");
  subscriber.answer((await subscriber.event()).id);
  expect(await draft).toMatchObject({ result: "confirmed" });
});

test("a retry is refused once a newer update followed the status change", async () => {
  await start();
  const sign = hub.setStatus("sign", "alt");
  const event = await subscriber.event();
  subscriber.answer(event.id, 500);
  await sign;
  const draft = hub.sendText("neu");
  subscriber.answer((await subscriber.event()).id);
  await draft;

  // The same event again would sign the old text.
  await expect(hub.retry()).rejects.toThrow("A newer update followed the status change");
  const again = hub.setStatus("sign");
  const second = await subscriber.event();
  expect(second.id).not.toBe(event.id);
  expect(parseUpdate(second)).toMatchObject({ action: "sign", text: "neu" });
  subscriber.answer(second.id);
  expect(await again).toMatchObject({ result: "confirmed" });
});

test("an open of the same report leaves the retry allowed", async () => {
  await start();
  const sign = hub.setStatus("sign", "Befund");
  const event = await subscriber.event();
  hub.fail.expireAnswers();
  await sign;
  // A page that was reloaded publishes its open again, which is no update.
  await publish(
    hub,
    subscriber.session,
    buildEvent(hub.topic, EVENTS.open, openContext(resources)),
  );
  subscriber.answer((await subscriber.event()).id);
  expect(hub.report).toMatchObject({ status: "final", text: "Befund" });

  const again = hub.retry();
  expect(await subscriber.event()).toEqual(event);
  subscriber.answer(event.id);
  expect(await again).toMatchObject({ eventId: event.id, result: "confirmed" });
});

test("a late 200 still confirms a change that was not confirmed in time", async () => {
  await start();
  const observed = watch(hub);
  const outcome = hub.setStatus("sign");
  const event = await subscriber.event();
  hub.fail.expireAnswers();
  expect((await outcome).result).toBe("unconfirmed");
  subscriber.answer(event.id);
  await observed.next("answer");
  expect(hub.report?.statusChange).toEqual({
    eventId: event.id,
    action: "sign",
    result: "confirmed",
  });
});

/** A sign that one subscriber refused, and a second sign that Roy then published. */
async function signedTwice() {
  await start();
  const slow = await subscribe(hub, subscriber.session);
  await slow.event();
  const first = hub.setStatus("sign", "alt");
  const event = await subscriber.event();
  subscriber.answer(event.id, 409);
  expect((await first).result).toBe("failed");
  const second = hub.setStatus("sign", "neu");
  expect((await slow.event()).id).toBe(event.id);
  return { slow, event, second, next: await subscriber.event() };
}

test("a late 200 confirms an earlier status change, after which nothing more is published", async () => {
  const { slow, event, second, next } = await signedTwice();
  const observed = watch(hub);
  // The other subscriber had the report open too, and its backend was slow.
  slow.answer(event.id);
  expect((await observed.next("outcome")).outcome).toMatchObject({
    eventId: event.id,
    result: "confirmed",
  });
  subscriber.answer(next.id, 409);
  expect((await second).result).toBe("failed");
  expect(hub.report?.statusChange).toEqual({
    eventId: event.id,
    action: "sign",
    result: "confirmed",
  });
  await expect(hub.sendText("neu")).rejects.toThrow("Roy publishes nothing more");
});

test("a close that names an earlier status change confirms that one", async () => {
  const { event, second, next } = await signedTwice();
  const observed = watch(hub);
  await close("final", event.id);
  expect((await observed.next("outcome")).outcome).toEqual({
    eventId: event.id,
    result: "confirmed",
    by: "close",
  });
  expect(await second).toEqual({ eventId: next.id, result: "unconfirmed", closed: true });
});
