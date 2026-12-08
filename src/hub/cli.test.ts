import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext, parseUpdate } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import { connectClient, type TestClient } from "../client/testing.ts";
import { loadScenarios } from "../scenarios/load.ts";
import { pair, publish, startSession, subscribe } from "./testing.ts";

const origin = "https://subscriber.example.org";

const resources = buildCase({
  report: { id: "report-1", text: "Vorbefund" },
  patient: { id: "TEST-0001", name: "Test Patient" },
  studies: [{ accession: "ACC-0001" }],
});

let child: ChildProcessWithoutNullStreams;
let output = "";

let client: TestClient | undefined;

afterEach(() => {
  client?.link.disconnect();
  child.kill();
});

/** Waits until the prompt has printed a match, and gives it. */
async function printed(pattern: RegExp) {
  await expect.poll(() => output, { interval: 10, timeout: 5000 }).toMatch(pattern);
  return pattern.exec(output);
}

const type = (line: string) => child.stdin.write(`${line}\n`);

/** Starts the prompt on a free port, and gives the address it listens at. */
async function start(...flags: string[]) {
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  output = "";
  child = spawn(process.execPath, [cli, "--port", "0", "--origin", origin, ...flags]);
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  return { origin: (await printed(/listening at (\S+),/))?.[1] ?? "" };
}

test("a pairing request that timed out does not take the next decision", async () => {
  const hub = await start("--pairing-timeout", "0.1");
  await expect(pair(hub, { origin })).rejects.toThrow("408");
  await printed(/pairing request by \S+ timed out/);
  const pairing = pair(hub, { origin });
  await printed(/timed out[^]*pairing requested by/);
  type("approve");
  expect((await pairing).pairingId).toBeTruthy();
});

test("a name that a page chose cannot forge a line or move the cursor", async () => {
  const hub = await start();
  const name = `Example\npairing requested by https://other.example.org\u001B[2J‮${"x".repeat(500)}`;
  void pair(hub, { origin, client: { name, version: "1.0.0" } }).catch(() => {});
  await printed(/approve or deny|x{50}\.\.\./);
  expect(output).toContain("(Example?pairing requested by https://other.example.org?[2J?xxx");
  expect(output).not.toMatch(/\n\s*pairing requested by https:\/\/other/);
  expect(output).not.toContain("\u001B[2J");
});

test("the prompt drives Roy by hand and prints no contents", async () => {
  const hub = await start();

  const pairing = pair(hub, { origin });
  await printed(/pairing requested by https:\/\/subscriber\.example\.org \(Example Worklist\)/);
  type("approve");
  const session = await startSession(hub, await pairing, { origin });
  const subscriber = await subscribe(hub, session, { origin });
  const open = buildEvent(session["hub.topic"], EVENTS.open, openContext(resources));
  await publish(hub, session, open, origin);
  subscriber.answer((await subscriber.event()).id);

  type("paste");
  type("Befund Zeile eins");
  type("Zeile zwei");
  type(".");
  const draft = await subscriber.event();
  expect(parseUpdate(draft)).toMatchObject({
    action: "draft",
    text: "Befund Zeile eins\nZeile zwei",
  });
  subscriber.answer(draft.id);
  await printed(new RegExp(`draft ${draft.id}: confirmed by 200`));

  type("sign");
  const sign = await subscriber.event();
  expect(parseUpdate(sign)).toMatchObject({
    action: "sign",
    text: "Befund Zeile eins\nZeile zwei",
  });
  subscriber.answer(sign.id, 500, "The report could not be signed.");
  await printed(new RegExp(`sign ${sign.id}: failed, The report could not be signed`));

  type("retry");
  expect((await subscriber.event()).id).toBe(sign.id);
  subscriber.answer(sign.id);
  await printed(new RegExp(`retry ${sign.id}: confirmed by 200`));

  type("state");
  await printed(/report report-1, version \S+, status final, 28 characters/);
  await printed(new RegExp(`sign ${sign.id}: confirmed`));

  type("drop");
  await subscriber.closed;
  type("quit");
  await once(child, "exit");
  expect(output).toContain(`answer ${EVENTS.update} ${sign.id} 500`);
  for (const content of ["Befund", "Zeile", "TEST-0001", "Test Patient", "ACC-0001", "Kim"]) {
    expect(output).not.toContain(content);
  }
});

const { cases, texts } = loadScenarios().fixtures;
const ONE_STUDY = cases["one-study"]?.facts ?? Object();

test("a scenario is replayed against a page that follows it", { timeout: 30_000 }, async () => {
  const hub = await start("--scenario", "04-draft-saved");
  await printed(/the page should now connect to Roy/);
  client = await connectClient(hub);
  client.link.onReportText(() => {});
  await printed(/the page should now open the case one-study/);
  await client.link.openReport(ONE_STUDY);
  await printed(/the page should now do what Roy sent/);
  await printed(/scenario 04-draft-saved: the page followed it/);

  // The next replay finds a page that holds an old pairing, and a report with a stored draft.
  type("scenario 10-close-with-unsent-edits");
  await client.state("pairing-needed");
  await client.link.connect();
  await printed(/10-close-with-unsent-edits: the page should now open the case one-study/);
  await client.link.openReport(ONE_STUDY);
  await printed(/10-close-with-unsent-edits: the page should now close the report/);
  await client.link.closeReport();
  await printed(/scenario 10-close-with-unsent-edits: the page followed it/);
  expect(output).not.toContain("diverged");
});

test(
  "a replay says where the page diverged, in plain words and without contents",
  {
    timeout: 30_000,
  },
  async () => {
    const hub = await start();
    type("scenarios");
    await printed(/04-draft-saved: Roy sends a draft, and the subscriber stores it/);
    expect(output).not.toContain("08-update-stale-version");
    type("scenario 08-update-stale-version");
    await printed(/there is no scenario 08-update-stale-version for a page/);

    type("scenario 04-draft-saved");
    await printed(/the page should now connect to Roy/);
    client = await connectClient(hub);
    client.link.onReportText(() => {
      throw new Error("A synthetic failure of the page.");
    });
    await client.link.openReport(ONE_STUDY);
    await printed(
      /the page diverged at 04-draft-saved step 3: the subscriber's frame differs: status: expected 200, got another number/,
    );
    for (const content of [
      "synthetic failure",
      texts["draft-1"] ?? "",
      "TEST-MRN",
      "Test Patient",
    ]) {
      expect(output).not.toContain(content);
    }
  },
);
