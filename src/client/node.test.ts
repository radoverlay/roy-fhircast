import { afterEach, expect, test } from "vitest";
import { type Hub, startHub } from "../hub/hub.ts";
import { connect, type Link } from "./index.ts";
import { nodePage } from "./node.ts";

const app = { name: "Example Worklist", version: "1.0.0" };
const user = { name: "Kim Example", email: "kim@example.org" };
const facts = {
  report: { id: "report-1" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }],
};

let hub: Hub;
const links: Link[] = [];

afterEach(async () => {
  for (const link of links.splice(0)) link.disconnect();
  await hub.close();
});

// As docs/client.md shows it, with nothing from the helpers of this repository's own tests.
test("the client runs in Node against the stand-in hub", async () => {
  hub = await startHub({ port: 0 });
  const page = nodePage("http://localhost:5173");
  const drafts: string[] = [];
  const link = await connect({ app, user, hub: hub.origin, ...page });
  links.push(link);
  expect(link.state.status).toBe("connected");
  link.onReportText((text) => void drafts.push(text));
  await link.openReport(facts);

  expect(await hub.sendText("Synthetic text")).toMatchObject({ result: "confirmed", status: 200 });
  expect(drafts).toEqual(["Synthetic text"]);

  // The same options again are the same tab after a reload: no new pairing, and the report is back.
  link.disconnect();
  const reports: Link["report"][] = [];
  let returned = false;
  const early: Link["report"][] = [];
  const reloaded = await connect({
    app,
    user,
    hub: hub.origin,
    ...page,
    interactive: false,
    onReport: (report) => void (returned ? reports : early).push(report),
  });
  returned = true;
  links.push(reloaded);
  // As in a browser, no event reaches the page before `connect` has given it the link.
  expect(early).toEqual([]);
  expect(reloaded.state.status).toBe("connected");
  await expect.poll(() => reports.map((report) => report?.id)).toEqual(["report-1"]);
});

test("an origin that the hub does not allow ends in hub-error", async () => {
  hub = await startHub({ port: 0 });
  const link = await connect({ app, user, hub: hub.origin, ...nodePage("https://example.org") });
  links.push(link);
  expect(link.state).toEqual({ status: "stopped", reason: "hub-error" });
});
