import { expect, test } from "vitest";
import { buildCase, type Case } from "../fhir/build.ts";
import { buildEvent, closeContext, openContext } from "../fhir/events.ts";
import { pair, publish, startSession, watch } from "../hub/testing.ts";
import { EVENTS } from "../protocol/constants.ts";
import { HubError } from "./session.ts";
import { CASE, openReport, useHub } from "./testing.ts";
import type { Link } from "./types.ts";

const { start, client } = useHub();

const OTHER: Case = { ...CASE, report: { id: "report-2" } };

test("opening a report announces the case to Roy", async () => {
  const hub = await start();
  const connected = await client();
  const observed = watch(hub);
  await openReport(connected, hub);

  const published = await observed.next("event");
  expect(published.status).toBe(202);
  expect(published.event.event).toMatchObject({
    "hub.topic": hub.topic,
    "hub.event": EVENTS.open,
    context: openContext(buildCase(CASE)),
  });
  // The client answers the broadcast of its own event.
  expect(await observed.next("answer")).toMatchObject({ eventId: published.event.id, status: 200 });
  expect(hub.report).toMatchObject({ id: "report-1", status: "registered" });
  expect(hub.report?.text).toBeUndefined();
  expect(connected.link.report).toEqual({
    id: "report-1",
    status: "registered",
    versionId: hub.report?.versionId,
  });
});

test("an open carries every study, the stored status and the existing text", async () => {
  const hub = await start();
  const connected = await client();
  const observed = watch(hub);
  const facts: Case = {
    report: { id: "report-2", status: "preliminary", text: "Vorbefund\nZeile zwei" },
    patient: CASE.patient,
    studies: [{ accession: "ACC-0001" }, { accession: "ACC-0002", studyInstanceUid: "1.2.3" }],
    facts: [{ label: "Referring physician", value: "Dr. Example" }],
  };
  await openReport(connected, hub, facts);

  const { context } = (await observed.next("event")).event.event;
  expect(context.map(({ key }) => key)).toEqual(["report", "patient", "study", "study"]);
  expect(context).toEqual(openContext(buildCase(facts)));
  expect(hub.report).toMatchObject({
    id: "report-2",
    status: "preliminary",
    text: "Vorbefund\nZeile zwei",
  });
});

test("another open replaces the report, and no close is sent", async () => {
  const hub = await start();
  const connected = await client();
  const observed = watch(hub);
  await openReport(connected, hub);
  await openReport(connected, hub, OTHER);
  expect(hub.report?.id).toBe("report-2");
  expect(connected.link.report?.id).toBe("report-2");
  const names = observed.events.flatMap((event) =>
    event.type === "event" ? [event.event.event["hub.event"]] : [],
  );
  expect(names).toEqual([EVENTS.open, EVENTS.open]);
});

test("closing a report tells Roy, with the stored status and no text", async () => {
  const hub = await start();
  const connected = await client();
  const facts: Case = { ...CASE, report: { id: "report-1", status: "partial", text: "Entwurf" } };
  await openReport(connected, hub, facts);
  const observed = watch(hub);
  await connected.link.closeReport();

  const published = await observed.next("event");
  expect(published.status).toBe(202);
  expect(published.event.event).toMatchObject({
    "hub.event": EVENTS.close,
    context: closeContext(buildCase(facts), "partial"),
  });
  expect(await observed.next("answer")).toMatchObject({ eventId: published.event.id, status: 200 });
  expect(hub.report).toBeUndefined();
  expect(connected.link.report).toBeUndefined();

  // With nothing open there is nothing to tell.
  await connected.link.closeReport();
  expect(observed.events.filter(({ type }) => type === "event")).toEqual([]);
});

test("a close that follows an open at once waits until the hub has let the report go", async () => {
  const hub = await start();
  const { link } = await client();
  const observed = watch(hub);
  const opened = link.openReport(CASE);
  await link.closeReport();
  // The open was on its way, so the hub had the report, and then the close.
  const names = observed.events.flatMap((event) =>
    event.type === "event" ? [event.event.event["hub.event"]] : [],
  );
  expect(names).toEqual([EVENTS.open, EVENTS.close]);
  expect(hub.report).toBeUndefined();
  expect(link.report).toBeUndefined();
  await opened;
});

test("a later open ends the wait of a close that has not reached the hub", async () => {
  const hub = await start();
  const connected = await client();
  const { link } = connected;
  await openReport(connected, hub);
  await hub.fail.offline(true);
  const closed = link.closeReport();
  void link.openReport(OTHER);
  await expect(closed).resolves.toBeUndefined();
  expect(hub.report?.id).toBe("report-1");
});

test("facts that cannot make a report are rejected before anything is sent", async () => {
  await start();
  const { link, browser } = await client();
  browser.requests.length = 0;
  await expect(link.openReport({ ...CASE, report: { id: "report 1" } })).rejects.toThrow(
    "A report id is 1 to 64 letters, digits, hyphens and dots.",
  );
  await expect(link.openReport({ ...CASE, studies: [] })).rejects.toThrow(
    "A report covers at least one study.",
  );
  await expect(
    link.openReport({ ...CASE, patient: { ...CASE.patient, birthDate: "01/02/1970" } }),
  ).rejects.toThrow("A birth date is YYYY-MM-DD.");
  const [study] = CASE.studies;
  // A time without a zone is the likely mistake, and FHIR does not allow it.
  await Promise.all(
    ["2026-01-15T09:30:00", "2026-01-15 09:30", "15.01.2026"].map((started) =>
      expect(link.openReport({ ...CASE, studies: [{ ...study, started }] })).rejects.toThrow(
        "A study's start is a date",
      ),
    ),
  );
  // A page in plain JavaScript may leave a part out, which rejects too and does not throw.
  const partial: Case = Object({ report: CASE.report, patient: CASE.patient });
  await expect(link.openReport(partial)).rejects.toThrow("A report covers at least one study.");
  await expect(link.openReport(Object({ studies: CASE.studies }))).rejects.toThrow(TypeError);
  expect(browser.requests).toEqual([]);
});

test("an open the hub refuses rejects, and the earlier report stays open", async () => {
  const hub = await start();
  const connected = await client();
  await openReport(connected, hub);
  connected.browser.intercept = (line) =>
    line === "POST /hub" ? new Response(null, { status: 400 }) : undefined;
  const refused = connected.link.openReport(OTHER);
  await expect(refused).rejects.toThrow(HubError);
  await expect(refused).rejects.toMatchObject({ status: 400 });
  expect(connected.link.report?.id).toBe("report-1");
  expect(hub.report?.id).toBe("report-1");
});

test("a report opened while disconnected is published once connected", async () => {
  const hub = await start();
  await hub.fail.offline(true);
  const connected = await client();
  const observed = watch(hub);
  const replaced = connected.link.openReport(CASE);
  const latest = connected.link.openReport(OTHER);
  // The first open was replaced before the hub could have it.
  await replaced;
  expect(hub.report).toBeUndefined();

  await hub.fail.offline(false);
  await connected.link.connect();
  await latest;
  expect(hub.report?.id).toBe("report-2");
  expect(observed.events.filter(({ type }) => type === "event")).toHaveLength(1);
});

test("a report closed while disconnected is closed once connected", async () => {
  const hub = await start();
  const connected = await client();
  await openReport(connected, hub);
  await hub.fail.offline(true);
  await connected.state("reconnecting");
  const closed = connected.link.closeReport();
  await hub.fail.offline(false);
  await closed;
  expect(hub.report).toBeUndefined();
});

test("an expired token is replaced by a new session, and the event is sent again", async () => {
  const hub = await start();
  const { link, browser, statuses } = await client();
  hub.fail.expireTokens();
  browser.requests.length = 0;
  await link.openReport(CASE);
  expect(browser.requests).toEqual([
    "POST /hub",
    "POST /session",
    "POST /session/confirm",
    "POST /hub",
  ]);
  expect(hub.report?.id).toBe("report-1");
  // The socket outlives the token.
  expect(statuses().at(-1)).toBe("connected");
  expect(statuses()).not.toContain("reconnecting");
});

test("the report is let go when an open or a close that the link did not publish replaces it", async () => {
  const hub = await start();
  const reports: Link["report"][] = [];
  const mine = await client({ onReport: (report) => void reports.push(report) });
  const other = { session: await startSession(hub, await pair(hub)) };
  const elsewhere = (name: typeof EVENTS.open | typeof EVENTS.close, reportId: string) => {
    const resources = buildCase({ ...CASE, report: { id: reportId } });
    const context =
      name === EVENTS.open ? openContext(resources) : closeContext(resources, "registered");
    return publish(hub, other.session, buildEvent(hub.topic, name, context));
  };

  await openReport(mine, hub);
  await elsewhere(EVENTS.open, "report-2");
  await expect.poll(() => mine.link.report).toBeUndefined();
  // The page closes what it no longer has, and the other report stays open.
  await mine.link.closeReport();
  expect(hub.report?.id).toBe("report-2");

  await openReport(mine, hub);
  await elsewhere(EVENTS.close, "report-1");
  await expect.poll(() => mine.link.report).toBeUndefined();
  expect(reports.map((report) => report?.id)).toEqual([
    "report-1",
    undefined,
    "report-1",
    undefined,
  ]);
});
